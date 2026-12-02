# Live intersection monitor

Run the workspace from the project root with the Python environment and a local YOLO checkpoint.

```bash
.venv/bin/python scripts/serve.py --weights data/local/yolo11n.pt
```

Open [the local monitor](http://127.0.0.1:8000/live.html). For an iPhone feed, enable [Continuity Camera](https://support.apple.com/en-au/102546), keep the phone locked and nearby or connect it over USB, then choose it under **Source**. The selector also lists USB webcams and other browser-visible video inputs. Continuity handles the connection between the iPhone and the Mac. The inference server listens on loopback.

## Interaction specification

- **Status and controls.** The video covers the viewport. The top row keeps camera identity, health, model processing delay and result age visible. The feed click collapses controls. The desktop rail is on the left, touch landscape moves it to the right, and portrait places it above the bottom dock. Escape closes drawers. Space starts or stops monitoring, F opens fullscreen, C opens calibration and O opens display settings. Interactive controls keep their standard keyboard behaviour.
- **Calibration.** Open **Calibrate** and mark the stop-line ends, then the two upstream corners in perimeter order. Calibration fits the entire source frame to expose every corner. Use the canvas with touch, a pointer or arrow keys and Enter. Enter measured dimensions, a lane name, a threshold and an optional approach. Undo and redo work on the current lane's points. Save up to eight lanes per camera in this browser. Changing sources restores that camera's saved layout if available. Frames and exports use normalized geometry.
- **Inspection.** Tap a lane label to see the count state, calibration dimensions, evidence track IDs, the threshold and recent history. The tail band follows the last visible queued track. The count remains uncertain when evidence cannot support an estimate. The inspector explains lower bounds, insufficient evidence and thresholds. The estimate score is a heuristic.
- **Intersection.** Configured approaches aggregate their lanes. Unmapped compass approaches show no camera coverage. A simulated priority request requires fresh estimates for each configured lane of an approach and at least one lane meeting its threshold for 1.5 seconds. Preview a cycle with optional manually requested pedestrian walk and clearance, followed by one vehicle approach per phase. The durations are illustrative.
- **Review.** The browser retains up to 180 sampled evidence images in memory during the page session, at approximately one per second while results arrive. The scrubber and event list select an evidence image. CSV and JSON export count evidence with camera and lane IDs, timestamps, count state, threshold and checkpoint name. The server does not persist the uploaded live frames.

## Verification and scope

Run `npm test -- live.spec.js priority.spec.js` for the browser workflows and `python3 -m unittest discover -s tests` for the estimator tests. Browser tests use simulated inputs. Pairing through Continuity Camera requires actual Apple hardware. The app implements a simulated cycle preview and requires real intersection data to establish field counting accuracy.
