"""Exercise the real live endpoint with recorded traffic and synthetic lens covers."""

import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
from time import monotonic, sleep
from urllib.parse import quote
from urllib.request import Request, urlopen
from uuid import uuid4

import cv2
import numpy as np


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("recording", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--port", type=int, default=8021)
    parser.add_argument("--seconds", type=float, default=20)
    args = parser.parse_args()
    if not 10 <= args.seconds <= 3600:
        parser.error("Use a test duration from 10 to 3600 seconds.")
    root = f"http://127.0.0.1:{args.port}"
    clip = cv2.VideoCapture(str(args.recording))
    fps = clip.get(cv2.CAP_PROP_FPS)
    frame_count = int(clip.get(cv2.CAP_PROP_FRAME_COUNT))
    if not fps or not frame_count:
        parser.error("OpenCV could not decode the recording.")
    lane = {"id": "smoke-region", "points": [[.10, .90], [.90, .90], [.90, .10], [.10, .10]],
            "width": 4, "depth": 35}
    session = uuid4().hex
    def submit(frame, camera_session):
        h, w = frame.shape[:2]
        if max(w, h) > 640:
            scale = 640 / max(w, h)
            frame = cv2.resize(frame, (round(w * scale), round(h * scale)))
        ok, jpeg = cv2.imencode(".jpg", frame)
        if not ok:
            raise RuntimeError("Could not encode sampled frame")
        layout = quote(json.dumps({"session": camera_session, "lanes": [lane]}))
        request = Request(root + "/live-frame", data=jpeg.tobytes(),
                          headers={"Origin": root, "X-Live-Layout": layout})
        started = monotonic()
        with urlopen(request, timeout=10) as response:
            data = json.load(response)
        return data, (monotonic() - started) * 1000

    elapsed_start = monotonic()
    interval = .35
    results = []
    missed = 0
    tick = 0
    while tick * interval < args.seconds:
        due = elapsed_start + tick * interval
        sleep(max(0, due - monotonic()))
        elapsed = monotonic() - elapsed_start
        overdue = int(elapsed / interval) - tick
        if overdue > 0:
            missed += overdue
            tick += overdue
        if elapsed >= args.seconds:
            break
        mode = "black" if 3 <= elapsed < 5 else "uniform" if 5 <= elapsed < 7 else "recording"
        clip.set(cv2.CAP_PROP_POS_FRAMES, int(elapsed * fps) % frame_count)
        ok, frame = clip.read()
        if not ok:
            raise RuntimeError("Could not decode requested frame")
        if mode != "recording":
            frame = np.full_like(frame, 0 if mode == "black" else 170)
        data, latency = submit(frame, session)
        result = data["lanes"][lane["id"]]
        if mode != "recording":
            assert (result["state"], result["count"], result.get("reason"), data["tracks"]) == (
                "uncertain", None, "view_unusable", [])
        results.append({"time_s": round(elapsed, 3), "input": mode, "http_ms": round(latency, 1),
                        "inference_ms": data["inference_ms"], "state": result["state"],
                        "count": result["count"], "reason": result.get("reason"), "tracks": len(data["tracks"])})
        tick += 1

    real = [row for row in results if row["input"] == "recording"]
    assert real and any(row["tracks"] for row in real), "No vehicle tracks observed in recording"
    assert not any(row["reason"] == "camera_moved" for row in real), "Unexpected shift in fixed-view footage"
    assert all(any(row["input"] == mode for row in results) for mode in ("black", "uniform"))
    latencies = np.percentile([row["http_ms"] for row in real], [50, 95]).round(1).tolist()
    clip.set(cv2.CAP_PROP_POS_FRAMES, 0)
    ok, reference = clip.read()
    assert ok
    h, w = reference.shape[:2]
    shifted = cv2.warpAffine(reference, np.float32([[1, 0, w * .10], [0, 1, 0]]), (w, h),
                             borderMode=cv2.BORDER_REFLECT)
    movement = {}
    movement_session = uuid4().hex
    for name, frame, current_session in (
        ("reference", reference, movement_session),
        ("shifted", shifted, movement_session),
        ("shift_latched", reference, movement_session),
        ("recalibrated", shifted, uuid4().hex),
    ):
        response, _ = submit(frame, current_session)
        row = response["lanes"][lane["id"]]
        movement[name] = {"state": row["state"], "reason": row.get("reason"), "count": row["count"]}
        if name in {"shifted", "shift_latched"}:
            assert (row["state"], row["count"], row.get("reason")) == ("uncertain", None, "camera_moved")
        else:
            assert row.get("reason") != "camera_moved"

    summary = {"recording": args.recording.name, "recording_sha256": sha256(args.recording.read_bytes()).hexdigest(),
               "duration_s": args.seconds, "interval_s": interval, "missed_scheduled_samples": missed,
               "recording_http_ms": dict(zip(("median", "p95"), latencies)),
               "states": dict(Counter(row["state"] for row in results)),
               "injected_inputs": dict(Counter(row["input"] for row in results)),
               "checkpoint": data["model"], "movement_check": movement, "samples": results}
    args.output.write_text(json.dumps(summary, indent=2) + "\n")
    clip.release()


if __name__ == "__main__":
    main()
