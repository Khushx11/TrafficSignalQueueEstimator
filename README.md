# Traffic Signal Queue Estimator

<!-- hosted-project-site -->
[Open the hosted app](https://khushx11-traffic-queue.vercel.app/) · Browser vehicle detection and replay
<!-- /hosted-project-site -->

Select a real fixed-camera video or start the camera. Optionally load a camera layout, then select **Run detector**. The hosted edition runs TensorFlow.js COCO SSD Lite MobileNet v2 on the device. It samples up to 60 observations, matches nearby detections and counts vehicles moving less than the pixel tolerance across three observations. Optional lane polygons filter ground contact points. Stop the camera to release it and keep completed observations in the tab. Review the timeline and export JSON or CSV before changing sources. The synthetic animation demonstrates replay only.

The browser estimate is experimental. It does not use the Python tracker's perspective calibration or occlusion recovery and has no independent accuracy claim. Camera motion, small vehicles, low light and occlusion can distort counts. Use the local research workflow below for benchmark reproduction. Run `node browser-tests/detector-check.cjs` to test tracking and lane geometry. See [model provenance](public/detector/NOTICE.txt).

Portfolio by [Khush Bhavin Maru](https://github.com/Khushx11) · Adelaide University (Australia) MAAIM.

A local research prototype for estimating per-lane queues from fixed-camera
recordings of signalised intersections. The research question is whether lane
geometry and temporal tracking improve counts under occlusion at unseen
intersections.

## Evidence at a glance

- **Roadside video.** The [U.S. DOT roadside pilot](docs/roadside-camera-data.md)
  includes verified daytime and night recordings from a fixed signalised
  intersection. Inference can retain the publisher capture clock for
  reference joins and the playback clock for browser seeking. The [controller
  audit](results/roadside-spat-audit.json) decoded 1,455 phase messages across
  three runs and found movement-state changes in one run.
- **Detector benchmarks.** [TrafficCAM fine-tuning](docs/detector-robustness.md)
  improved frame counts on TrafficCAM and worsened them on MIO-TCD. The
  [aerial spot check](results/peachtree-visible-spot-check.json) measures
  matches to manually marked vehicles on two frames.
- **Queue accuracy.** A held-out real-video benchmark still needs complete
  cycles, verified phase-to-lane mappings and independent full queue counts.
  The supplied [synthetic fixture](fixtures/occlusion.json) exercises queue
  state transitions. Australian external validation is pending.

## Live Monitor

The [live-camera-monitor branch](https://github.com/Khushx11/TrafficSignalQueueEstimator/tree/live-camera-monitor#live-monitor) adds phone and local camera input, simultaneous views, lane calibration, and automatic pedestrian waiting calls for the signal simulator. The project owner tested iPhone and Android connectivity individually. Two simulated phones were tested in parallel. A [Peachtree policy comparison](https://github.com/Khushx11/TrafficSignalQueueEstimator/blob/live-camera-monitor/results/peachtree-policy-benchmark.json) calibrates vehicle demand from observed entries. Field queue accuracy and full site calibration remain open. [Project audit](https://github.com/Khushx11/TrafficSignalQueueEstimator/blob/live-camera-monitor/docs/project-audit.md)

## Choose a workspace

| Workspace | Start here | What you can inspect |
| --- | --- | --- |
| Recording review | [Guided replay](#guided-replay) | Recorded video, lane counts and synchronised evidence. |
| Live Monitor | [Live demo and setup](https://github.com/Khushx11/TrafficSignalQueueEstimator/tree/live-camera-monitor#live-monitor) | Camera pairing, lane calibration, up to four views and queue evidence. Try the synthetic demo without camera permission. |
| Signal policy simulation | [Peachtree benchmark](https://github.com/Khushx11/TrafficSignalQueueEstimator/blob/live-camera-monitor/results/peachtree-policy-benchmark.json) | Policy comparisons with observed vehicle demand and synthetic pedestrian calls. |

Phase recommendations are simulated. Physical multi-camera endurance, field
queue accuracy and pedestrian-call accuracy remain unmeasured.

## Guided replay

Scrub the bundled synthetic intersection replay and run the four-approach signal simulation.

[Watch the 26-second captioned walkthrough](https://raw.githubusercontent.com/Khushx11/TrafficSignalQueueEstimator/main/docs/demo/walkthrough.mp4)

[![Traffic Signal Queue Estimator showing the camera frame, red phase and two queued vehicles](docs/demo/preview.png)](https://raw.githubusercontent.com/Khushx11/TrafficSignalQueueEstimator/main/docs/demo/walkthrough.mp4)

The workspace opens with a clearly labelled synthetic cycle. Choose **Open queue replay**, select a lane, and scrub the playback position to inspect the count, signal phase and matching video frame. The chart has separate markers for estimates and reference counts. A plus sign marks a lower bound. Missing evidence remains uncertain.

The **Camera** section accepts local footage with existing prediction JSON or a camera configuration for inference. **Signal simulation** previews an illustrative service sequence from the current queues. Custom lane assignments and pedestrian crossings are under **Custom approaches and crossings**.

## Run the local workspace

Use Python 3.9 or later. The video dependency file records the versions used on
an Apple Silicon Mac. The browser viewer also works without the model through
a static server.

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements-video-pilot.txt
mkdir -p data/local runs
curl -fL https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11n.pt \
  -o data/local/yolo11n.pt
.venv/bin/python scripts/serve.py --weights data/local/yolo11n.pt
```

Open `http://127.0.0.1:8000`. Review the synthetic sample, or select a
browser-playable local recording and its matching camera JSON, then choose
**Run local inference**. The loopback server accepts the original camera
layout or the compiled configuration. Videos stay on the local machine.
The review workspace also accepts existing prediction JSON and exports CSV/JSON.
Use **Mark camera geometry** to mark a single lane on a paused frame and
download a layout JSON. Enter measured ground width and depth. For multiple
lanes or a non-rectangular anchor layout, configure the JSON directly. See [the Peachtree example](configs/peachtree-camera1-pilot.json).
The example applies to the original 640 × 480 camera view and uses approximate
ground dimensions.

For viewer-only use, run
`python3 -m http.server --bind 127.0.0.1 --directory web 8000`.
If a raw FHWA AVI cannot play in the browser, transcode it locally to MP4
without changing the camera geometry or frame cadence.

## Reproduce the FHWA pilot

```sh
python3 scripts/download_raw.py data/local/peachtree-cam1.avi
.venv/bin/python scripts/calibrate.py configs/peachtree-camera1-pilot.json runs/camera.json
.venv/bin/python scripts/infer.py data/local/peachtree-cam1.avi runs/camera.json \
  runs/peachtree.json --recording peachtree-cam1-pm \
  --weights data/local/yolo11n.pt --max-frames 120
```

The raw downloader retrieves the exact Peachtree archive member and checks ZIP
integrity and SHA-256. A full decode of the verified camera 1 member yielded
1,714 frames and a corrupt-frame warning. Camera 4 yielded 2,534 frames and
also reported frame corruption. These are usable pilot excerpts where pixels
decode. Their annotation clocks and cycle coverage remain unverified. See [source and licence notes](docs/data-pilot.md) and
[the asset ledger](data/verified-assets.json). The original archive inventory
tool is intended for processed/reference assets. Processed footage contains
baked-in vehicle annotations and belongs outside detector input.

Use `--approach-crop` for the diagnostic crop. Pass `--phase-events` only
after verifying alignment. A phase file maps each lane to an object with a
`source` and an ordered `events` list. Each event has recording-relative
`time` in seconds and `phase` set to red, amber, green or null. No phase is
shown before the first event.

An optional `reviewed_empty` map in a camera layout records manually reviewed
empty-lane intervals. Each lane has a `source` and a sorted `intervals` list of
`[start, end]` seconds with exclusive ends. Conflicting track observations
cancel the supplied empty evidence. Confirmed zeros export their provenance.
Run held-out benchmarks without this evidence. The evaluator rejects assisted
zeros by default and reports them separately only with `--allow-reviewed-empty`.

## Peachtree diagnostic

![Full-frame and cropped modes tracked vehicles in 143 and 176 of 240 lane-timestamps. Both abstained at every timestamp.](docs/readme-benchmark.svg)

The original Peachtree pilot emitted 1,758 unsupported zeros. The revised
baseline abstained on all 240 lane-timestamps in a 120-frame follow-up.
Cropping recovered tracks at 33 additional lane-timestamps. See the
[smoke-test report](docs/smoke-test.md).

## Detector robustness experiment

[Reproduce the TrafficCAM fine-tuning and MIO-TCD evaluation](docs/detector-robustness.md).
TrafficCAM fine-tuning cut in-domain frame-count MAE from **17.24 to 9.91**,
but raised external MIO-TCD MAE from **1.30 to 2.20**. The general default
remains the pretrained checkpoint. These metrics measure vehicles in frames.
Signal-cycle queue accuracy still needs an independently aligned reference.

The experiment adds a supervised fixed-camera detector candidate and tests
separate camera footage, small vehicles, and controlled blur, darkness,
resolution loss and occlusion. The [sampled image IDs](results/detector-split-manifest.json)
and [archive hashes](data/detection-benchmark-assets.json) record the data used.

## Evaluation and tests

```sh
python3 -m unittest discover -s tests -v
python3 scripts/run_fixture.py fixtures/occlusion.json
npm ci
npx playwright install chromium
npm test
```

Follow the [reference protocol](docs/annotation.md) when preparing benchmark
data. Cycle peak scoring requires verifying the cycle bounds and providing
every expected timestamp. No audited real-data reference file is bundled.
Once you supply independent labels, run
`python3 scripts/evaluate.py audited-reference.json runs/peachtree.json --split test`.
For an aligned publisher capture clock use `--join-clock capture`.

The [synthetic recovery results](results/synthetic-recovery.json) exercise
queue state transitions in isolation. The browser tests exercise the
synthetic sample, import, seeking, exports and the upload request flow.

GitHub CI runs the real model on the bundled synthetic clip. Run the same
browser integration test locally with the installed model dependencies and checkpoint.

```sh
QUEUE_REAL_INFERENCE=1 QUEUE_VIDEO_PYTHON=.venv/bin/python   QUEUE_VIDEO_WEIGHTS=data/local/yolo11n.pt npm test -- --workers=1
```

## Aerial-camera option

A manually reviewed Peachtree camera 4 diagnostic found 12 of 14 marked
vehicle appearances with the aerial checkpoint on full frames, and 13 of
14 with a crop. The labels cover seven selected vehicles on each of two
frames. See the [scope and raw results](docs/data-pilot.md#camera-4-manual-detection-check).

To try it on an elevated view, download the [official YOLO11n-OBB checkpoint](https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11n-obb.pt)
and pass its local path to `scripts/infer.py --weights` or
`scripts/serve.py --weights`. The tested checkpoint SHA-256 is
`b62898ebf38940ca4df323863e45ee9d84a1a46d5d11ebdde529fb33aa9f3a32`.
ByteTrack uses the oriented detections and the app displays their enclosing
rectangles. The broader-view checkpoint remains the general default.

## Source terms

Downloaded data and checkpoint files are kept outside the repository.
See the [roadside source guide](docs/roadside-camera-data.md), [FHWA data
notes](docs/data-pilot.md) and [detector sources](docs/detector-robustness.md)
for publisher terms. This repository currently has no project-level licence.

## Intersection priority replay

The workspace can compare any configured number of approaches. Try the
four-approach example, or load predictions, clear **Four-approach example**,
assign each lane to its approach, and choose **Compare and plan** at the
desired playback position. Known counts and lower bounds contribute to
reported demand. Missing, stale or uncertain lanes keep the approach total
marked incomplete. Unmapped lane IDs are treated as separate approaches.

The simulation schedules each configured approach once. Approaches meeting
the configurable vehicle threshold move ahead in descending reported demand
and receive a longer, capped green. Other approaches retain their input
order. Enter pending pedestrian crossings and their lengths to simulate
exclusive walk and clearance before vehicle movement. Amber, all-red,
walk and clearance durations are illustrative. This is a snapshot-based
priority comparison. It does not forecast arrivals, optimise successive
cycles, or connect to a traffic controller.

## Concurrent model comparison

[Research and dataset inventory](docs/real-world-validation.md).
Run the general detector and the five-epoch fixed-camera checkpoint on
the same upload with independent trackers. An aerial checkpoint is available
for overhead camera experiments. The review app
shows each model's vote. The combined output abstains on disagreements
and preserves the individual votes in JSON exports.

```sh
.venv/bin/python scripts/serve.py --weights data/local/yolo11n.pt \
  --compare-weights runs/mixed-traffic-five/weights/mixed-five.pt
```

The mixed checkpoint trains on 240 TrafficCAM images plus 80 additional
MIO-TCD images. See the [experiment guide](docs/real-world-validation.md#matched-model-comparison) for reproduction. Model comparison
and priority replay run locally. Pedestrian calls still come from the reviewer.
