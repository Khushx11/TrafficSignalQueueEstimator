"""Run a bounded, single-camera live session using the replay queue estimator."""

from collections import deque
from math import isfinite
from threading import Lock
from time import monotonic

from traffic_queue.estimator import Observation, QueueEstimator
from traffic_queue.geometry import contains, project
from calibrate import calibrate
from infer import VEHICLE_CLASSES


class LiveCamera:
    def __init__(self, weights):
        self.weights = weights
        self.lock = Lock()
        self.key = None
        self.last = None

    def analyze(self, session, points, width, depth, jpeg):
        import cv2
        import numpy as np
        from ultralytics import YOLO

        now = monotonic()
        if not isinstance(session, str) or not 1 <= len(session) <= 64:
            raise ValueError("Invalid camera session")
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
        if jpeg[:2] != b"\xff\xd8":
            raise ValueError("Expected a JPEG frame")
        frame = cv2.imdecode(np.frombuffer(jpeg, dtype=np.uint8), cv2.IMREAD_COLOR)
        if frame is None or max(frame.shape[:2]) > 960:
            raise ValueError("Expected a camera frame no larger than 960 pixels per side")
        h, w = frame.shape[:2]
        key = (session, tuple(map(tuple, points)), width, depth, w, h)
        with self.lock:
            if key != self.key or self.last is None or now - self.last > 4:
                corners = [(x * w, y * h) for x, y in points]
                stop = ((corners[0][0] + corners[1][0]) / 2, (corners[0][1] + corners[1][1]) / 2)
                end = ((corners[2][0] + corners[3][0]) / 2, (corners[2][1] + corners[3][1]) / 2)
                layout = calibrate({"image_anchors": corners,
                                    "ground_anchors": [[0, 0], [width, 0], [width, depth], [0, depth]],
                                    "lanes": [{"id": "lane", "polygon": corners, "stop": stop, "visible_end": end}],
                                    "provenance": "operator live calibration"})
                self.matrix = layout["image_to_ground"]
                self.corners = corners
                self.estimator = QueueEstimator({"lane": depth}, recovery=0)
                self.history = {}
                self.model = YOLO(str(self.weights))
                self.key = key
            now = monotonic()
            result = self.model.track(frame, persist=True, tracker="bytetrack.yaml", device="cpu", verbose=False)[0]
            boxes = result.obb if self.model.task == "obb" else result.boxes
            observations, overlays, current = [], [], {}
            if boxes is not None and boxes.id is not None:
                for box, identity, category in zip(boxes.xyxy.tolist(), boxes.id.int().tolist(), boxes.cls.int().tolist()):
                    label = result.names[category]
                    x1, y1, x2, y2 = box
                    point = ((x1 + x2) / 2, y2)
                    if label not in VEHICLE_CLASSES or not contains(self.corners, point):
                        continue
                    _, distance = project(point, self.matrix)
                    history = self.history.get(identity, deque())
                    history.append((now, distance))
                    while now - history[0][0] > 1.5:
                        history.popleft()
                    elapsed = now - history[0][0]
                    speed = abs(distance - history[0][1]) / elapsed if elapsed >= 0.4 else float("inf")
                    current[identity] = history
                    length = 12 if label in {"bus", "truck", "large vehicle"} else 4.5
                    observations.append(Observation(identity, "lane", distance, speed, length))
                    overlays.append({"id": identity, "box": [x1 / w, y1 / h, x2 / w, y2 / h]})
            self.history = current
            self.last = now
            state = self.estimator.update(now, observations)["lane"]
            return {**state, "tracks": overlays}
