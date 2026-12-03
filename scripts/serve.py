"""Serve the review workspace and run local inference on uploaded video bytes."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from traffic_queue.consensus import combine
from live_camera import CameraCapacityError, CameraReleasedError, LiveCameraPool
from phone_pair import start_phone_ingress

MAX_BYTES = 150 * 1024 * 1024


class Workspace(SimpleHTTPRequestHandler):
    def __init__(self, *args, weights, live_camera, **kwargs):
        self.live_camera = live_camera
        self.weights = weights
        super().__init__(*args, directory=str(ROOT / "web"), **kwargs)

    def do_POST(self):
        if self.path not in {"/analyze", "/live-frame", "/live-stop", "/pair-start", "/pair-latest", "/pair-stop"}:
            self.send_error(404)
            return
        if self.headers.get("Origin") != f"http://127.0.0.1:{self.server.server_port}":
            self.send_error(403)
            return
        if self.path.startswith("/pair-"):
            self.handle_pairing()
            return
        if self.path == "/live-stop":
            try:
                self.live_camera.release(self.headers.get("X-Camera-Client"))
            except ValueError:
                self.send_error(400, "Invalid camera client")
                return
            self.send_response(204)
            self.end_headers()
            return
        if self.path == "/live-frame":
            self.handle_live_frame()
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            camera = json.loads(unquote(self.headers.get("X-Camera-Config", "")))
            if not 0 < size <= MAX_BYTES or not isinstance(camera, dict):
                raise ValueError
        except ValueError:
            self.send_error(400, "Supply a camera configuration and a video up to 150 MiB")
            return
        with TemporaryDirectory() as directory:
            work = Path(directory)
            video, config, output = (work / name for name in ("recording", "camera.json", "output.json"))
            with video.open("wb") as stream:
                remaining = size
                while remaining:
                    chunk = self.rfile.read(min(remaining, 1024 * 1024))
                    if not chunk:
                        self.send_error(400, "Incomplete upload")
                        return
                    stream.write(chunk)
                    remaining -= len(chunk)
            if "image_anchors" in camera:
                try:
                    from calibrate import calibrate
                    evidence = {key: camera[key] for key in ("phase_events", "reviewed_empty") if key in camera}
                    camera = {**calibrate(camera), **evidence}
                except (KeyError, TypeError, ValueError, ImportError):
                    self.send_error(400, "Invalid camera layout")
                    return
            config.write_text(json.dumps(camera))
            def infer(index, checkpoint):
                destination = output.with_name(f"output-{index}.json")
                subprocess.run([sys.executable, str(ROOT / "scripts/infer.py"), str(video), str(config),
                                str(destination), "--weights", str(checkpoint), "--recording", "local-upload"],
                               check=True, capture_output=True, timeout=600)
                return json.loads(destination.read_text())

            try:
                if len(self.weights) == 1:
                    rows = infer(0, self.weights[0])
                else:
                    with ThreadPoolExecutor(max_workers=len(self.weights)) as pool:
                        runs = list(pool.map(infer, range(len(self.weights)), self.weights))
                    rows = combine(runs)
                body = json.dumps(rows, allow_nan=False).encode()
            except (ValueError, OSError, subprocess.SubprocessError):
                self.send_error(422, "Analysis failed. Check the video, camera configuration and model setup.")
                return
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


    def handle_pairing(self):
        pairing = self.server.pairing
        if not pairing:
            self.send_error(503, "Private HTTPS phone ingress is disabled")
            return
        headers = {}
        media_type = "application/json"
        if self.path == "/pair-start":
            try:
                body = json.dumps(pairing.start()).encode()
            except ImportError:
                self.send_error(503, "Install the phone pairing dependencies")
                return
            except RuntimeError:
                self.send_error(503, "All phone slots are in use")
                return
        elif self.path == "/pair-stop":
            pairing.stop(self.headers.get("X-Pairing-Slot"))
            body = b"{}"
        else:
            status, sequence, frame, device = pairing.latest(self.headers.get("X-Pairing-Slot"))
            headers = {"X-Pairing-Status": status, "X-Frame-Sequence": str(sequence), "X-Phone-Device": device}
            body = frame if frame and self.headers.get("X-Last-Frame-Sequence") != str(sequence) else b""
            media_type = "image/jpeg" if body else "application/octet-stream"
        self.send_response(200)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", media_type)
        self.send_header("Content-Length", str(len(body)))
        for key, value in headers.items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)


    def handle_live_frame(self):
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 500_000:
                raise ValueError("Camera frame exceeds the upload limit")
            data = json.loads(unquote(self.headers["X-Live-Layout"]))
            frame = self.rfile.read(size)
            camera = self.live_camera.get(data.get("camera", "legacy"))
            state = camera.analyze(data["session"], data.get("points"), data.get("width"), data.get("depth"),
                                             frame, lanes=data.get("lanes"))
            body = json.dumps(state, allow_nan=False).encode()
        except (ValueError, TypeError, KeyError, AttributeError):
            self.send_error(400, "Invalid camera frame or lane layout")
            return
        except CameraCapacityError:
            self.send_error(429, "All four camera slots are in use")
            return
        except CameraReleasedError:
            self.send_error(409, "Camera already stopped")
            return
        except (OSError, RuntimeError, ImportError):
            self.send_error(503, "The local model is unavailable")
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--weights", type=Path, required=True)
    parser.add_argument("--compare-weights", type=Path, action="append", default=[],
                        help="Run up to two additional independent checkpoints concurrently")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--phone-origin", help="Trusted HTTPS URL of the private phone listener")
    parser.add_argument("--phone-bind", help="Private interface address to bind")
    parser.add_argument("--phone-cert", type=Path)
    parser.add_argument("--phone-key", type=Path)
    args = parser.parse_args()
    phone = (args.phone_origin, args.phone_bind, args.phone_cert, args.phone_key)
    if any(phone) and not all(phone):
        parser.error("Supply all four --phone options to enable pairing")
    pairing = start_phone_ingress(*phone) if all(phone) else None
    checkpoints = [path.resolve() for path in [args.weights, *args.compare_weights]]
    if len(checkpoints) > 3 or len({path.name for path in checkpoints}) != len(checkpoints):
        parser.error("Use at most three distinctly named checkpoints")
    if not all(path.is_file() for path in checkpoints):
        parser.error("Checkpoint file does not exist")
    with ThreadingHTTPServer(("127.0.0.1", args.port),
                             partial(Workspace, weights=checkpoints, live_camera=LiveCameraPool(checkpoints[0]))) as server:
        server.pairing = pairing
        print(f"http://127.0.0.1:{server.server_port}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
