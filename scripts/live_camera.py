"""Run a bounded, single-camera live session using the replay queue estimator."""

from collections import deque
from math import hypot, isfinite
from threading import Lock
from time import monotonic

from traffic_queue.estimator import Observation, QueueEstimator
from traffic_queue.geometry import contains, project
from calibrate import calibrate
from infer import VEHICLE_CLASSES


def lane_geometry(points, width, depth, w, h):
    if len(points) != 4 or any(len(point) != 2 or any(
            not isinstance(v, (int, float)) or not 0 <= v <= 1 for v in point) for point in points):
        raise ValueError("Mark four image corners")
    if not all(isinstance(v, (int, float)) and isfinite(v) for v in (width, depth)) or not (
            1 <= width <= 15 and 5 <= depth <= 150):
        raise ValueError("Enter measured lane width and visible depth")
    turns = []
    for i, a in enumerate(points):
        b, c = points[(i + 1) % 4], points[(i + 2) % 4]
        turns.append((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]))
    if not (all(v > 1e-5 for v in turns) or all(v < -1e-5 for v in turns)):
        raise ValueError("Mark a convex lane polygon in order")
    corners = [(x * w, y * h) for x, y in points]
    stop = tuple((a + b) / 2 for a, b in zip(*corners[:2]))
    end = tuple((a + b) / 2 for a, b in zip(*corners[2:]))
    layout = calibrate({"image_anchors": corners,
                        "ground_anchors": [[0, 0], [width, 0], [width, depth], [0, depth]],
                        "lanes": [{"id": "lane", "polygon": corners, "stop": stop, "visible_end": end}],
                        "provenance": "operator live calibration"})
    return corners, layout["image_to_ground"]


class CameraCapacityError(RuntimeError):
    pass


class CameraReleasedError(RuntimeError):
    pass


class LiveCameraPool:
    """Give concurrent camera clients independent trackers and calibration state."""

    def __init__(self, weights, capacity=4):
        self.weights = weights
        self.capacity = capacity
        self.lock = Lock()
        self.clients = {}
        self.released = {}

    def get(self, camera):
        if not isinstance(camera, str) or not 1 <= len(camera) <= 64:
            raise ValueError("Invalid camera client")
        now = monotonic()
        with self.lock:
            self.clients = {key: value for key, value in self.clients.items() if now - value[0] < 30}
            self.released = {key: time for key, time in self.released.items() if now - time < 30}
            if camera in self.released:
                raise CameraReleasedError("Camera already stopped")
            if camera in self.clients:
                engine = self.clients[camera][1]
            elif len(self.clients) < self.capacity:
                engine = LiveCamera(self.weights)
            else:
                raise CameraCapacityError("All live camera slots are in use")
            self.clients[camera] = (now, engine)
            return engine

    def release(self, camera):
        if not isinstance(camera, str) or not 1 <= len(camera) <= 64 or camera == "legacy":
            raise ValueError("Invalid camera client")
        now = monotonic()
        with self.lock:
            self.clients.pop(camera, None)
            self.released = {key: time for key, time in self.released.items() if now - time < 30}
            self.released[camera] = now


class WaitingPedestrians:
    def __init__(self):
        self.tracks = {}

    def update(self, now, observations):
        current = {}
        waiting = {}
        for zone, identity, point in observations:
            key = (zone, identity)
            started, last, anchor = self.tracks.get(key, (now, now, point))
            if now - last > 1 or hypot(point[0] - anchor[0], point[1] - anchor[1]) > 1:
                started, anchor = now, point
            current[key] = (started, now, anchor)
            if now - started >= 2:
                waiting.setdefault(zone, []).append(identity)
        self.tracks = current
        return waiting


class LiveCamera:
    def __init__(self, weights):
        self.weights = weights
        self.lock = Lock()
        self.key = None
        self.last = None
        self.reference_key = None
        self.reference = None
        self.moved = False

    def analyze(self, session, points, width, depth, jpeg, lanes=None):
        import cv2
        import numpy as np
        from ultralytics import YOLO

        now = monotonic()
        if not isinstance(session, str) or not 1 <= len(session) <= 64:
            raise ValueError("Invalid camera session")
        if jpeg[:2] != b"\xff\xd8":
            raise ValueError("Expected a JPEG frame")
        frame = cv2.imdecode(np.frombuffer(jpeg, dtype=np.uint8), cv2.IMREAD_COLOR)
        if frame is None or max(frame.shape[:2]) > 960:
            raise ValueError("Expected a camera frame no larger than 960 pixels per side")
        h, w = frame.shape[:2]
        legacy = lanes is None
        if legacy:
            lanes = [{"id": "lane", "points": points, "width": width, "depth": depth}]
        if not isinstance(lanes, list) or not 1 <= len(lanes) <= 8:
            raise ValueError("Configure one to eight lanes")
        ids = [lane["id"] for lane in lanes]
        if not all(isinstance(value, str) and 1 <= len(value) <= 32 for value in ids) or len(set(ids)) != len(ids):
            raise ValueError("Lane IDs must be unique")
        zones = {lane["id"] for lane in lanes if lane.get("kind") == "pedestrian"}
        vehicle_ids = [lane for lane in ids if lane not in zones]
        key = (session, lanes, w, h)
        grey = cv2.cvtColor(cv2.resize(frame, (96, 64), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
        # Screen only near-black and near-uniform frames. Low light alone is not an occlusion label.
        blocked_view = float(np.percentile(grey, 98)) <= 12 or float(grey.std()) <= 2
        with self.lock:
            if key != self.reference_key:
                self.reference_key = key
                self.reference = None
                self.moved = False
            reason = None
            if blocked_view:
                reason = "view_unusable"
            elif self.moved:
                reason = "camera_moved"
            else:
                current_view = grey.astype(np.float32)
                if self.reference is None:
                    self.reference = current_view
                else:
                    window = cv2.createHanningWindow((96, 64), cv2.CV_32F)
                    # phaseCorrelate may modify its inputs when given a window.
                    (dx, dy), response = cv2.phaseCorrelate(self.reference.copy(), current_view, window)
                    if response >= .45 and (abs(dx) >= 6 or abs(dy) >= 4):
                        self.moved = True
                        reason = "camera_moved"
            if reason:
                self.key = None
                state = {"state": "uncertain", "count": None, "visible_ids": [], "recovered_ids": [],
                         "tail_distance": None, "confidence": 0.0, "reason": reason}
                return {"inference_ms": None, "model": self.weights.name, "tracks": [],
                        **(state if legacy else {"lanes": {lane: state for lane in vehicle_ids},
                                               "pedestrians": {zone: {"state": "uncertain", "ids": []} for zone in zones}})}
            if key != self.key or self.last is None or now - self.last > 4:
                self.geometry = {lane["id"]: lane_geometry(lane["points"], lane["width"], lane["depth"], w, h)
                                 for lane in lanes}
                self.estimator = QueueEstimator({lane["id"]: lane["depth"] for lane in lanes if lane["id"] not in zones}, recovery=0)
                self.waiting = WaitingPedestrians()
                self.history = {}
                self.model = YOLO(str(self.weights))
                self.key = key
            now = monotonic()
            result = self.model.track(frame, persist=True, tracker="bytetrack.yaml", device="cpu", verbose=False)[0]
            boxes = result.obb if self.model.task == "obb" else result.boxes
            observations, overlays, current, people = [], [], {}, []
            if boxes is not None and boxes.id is not None:
                for box, identity, category in zip(boxes.xyxy.tolist(), boxes.id.int().tolist(), boxes.cls.int().tolist()):
                    label = result.names[category]
                    x1, y1, x2, y2 = box
                    point = ((x1 + x2) / 2, y2)
                    person = label == "person" and bool(zones)
                    if not person and label not in VEHICLE_CLASSES:
                        continue
                    matches = [lane for lane, (corners, _) in self.geometry.items() if (lane in zones) == person and contains(corners, point)]
                    if len(matches) != 1:
                        continue
                    lane = matches[0]
                    ground = project(point, self.geometry[lane][1])
                    box_at = [x1 / w, y1 / h, x2 / w, y2 / h]
                    if person:
                        people.append((lane, identity, ground))
                        overlays.append({"id": identity, "lane": lane, "box": box_at, "kind": "pedestrian"})
                        continue
                    _, distance = ground
                    history = self.history.get((identity, lane), deque())
                    history.append((now, distance))
                    while now - history[0][0] > 1.5:
                        history.popleft()
                    elapsed = now - history[0][0]
                    speed = abs(distance - history[0][1]) / elapsed if elapsed >= 0.4 else float("inf")
                    current[identity, lane] = history
                    length = 12 if label in {"bus", "truck", "large vehicle"} else 4.5
                    observations.append(Observation(identity, lane, distance, speed, length))
                    overlays.append({"id": identity, "lane": lane, "box": box_at})
            self.history = current
            self.last = now
            states = self.estimator.update(now, observations)
            calls = self.waiting.update(now, people)
            supports_people = "person" in result.names.values()
            pedestrians = {zone: {"state": "waiting" if calls.get(zone) else
                                  "no_call" if supports_people else "unsupported",
                                  "ids": calls.get(zone, [])} for zone in zones}
            return {"inference_ms": round((monotonic() - now) * 1000), "model": self.weights.name,
                    **(states["lane"] if legacy else {"lanes": states, "pedestrians": pedestrians}), "tracks": overlays}
