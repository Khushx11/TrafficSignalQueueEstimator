# Live intersection monitor

Run the workspace from the project root with the Python environment and a local YOLO checkpoint.

```bash
.venv/bin/python scripts/serve.py --weights data/local/yolo11n.pt
```

Open [the local monitor](http://127.0.0.1:8000/live.html). For an iPhone feed, enable [Continuity Camera](https://support.apple.com/en-au/102546), keep the phone locked and nearby or connect it over USB, then choose it under **Source**. The selector also lists USB webcams and other browser-visible video inputs. Continuity handles the connection between the iPhone and the Mac. The inference server listens on loopback.

## Interaction specification

- **Status and controls.** The video covers the viewport. The top row keeps camera identity, health, model processing delay and result age visible. The feed click collapses controls. The desktop rail is on the left, touch landscape moves it to the right, and portrait places it above the bottom dock. Escape closes drawers. Space starts or stops monitoring, F opens fullscreen, C opens calibration and O opens display settings. Interactive controls keep their standard keyboard behaviour.
- **Calibration.** Open **Calibrate** and mark the stop-line ends, then the two upstream corners in perimeter order. Calibration fits the entire source frame to expose every corner. Use the canvas with touch, a pointer or arrow keys and Enter. Enter measured dimensions, a lane name, a threshold and an optional approach. Undo and redo work on the current lane's points. Save up to eight lanes per camera in this browser. Changing sources restores that camera's saved layout when its frame aspect
  ratio matches. If the source aspect ratio changes, analysis stops
  until the operator calibrates and saves the new view. Older layouts
  ask for review and resaving on first use. Browser-window resizing
  alone preserves calibration. Frames and exports use normalized geometry.
- **Inspection.** Tap a lane label to see the count state, calibration dimensions, evidence track IDs, the threshold and recent history. The tail band follows the last visible queued track. The count remains uncertain when evidence cannot support an estimate. The inspector explains lower bounds, insufficient evidence and thresholds. The estimate score is a heuristic.
- **Intersection.** Configured approaches aggregate their lanes. Unmapped compass approaches show no camera coverage. A simulated priority request requires fresh estimates for each configured lane of an approach and at least one lane meeting its threshold for 1.5 seconds. Preview a cycle with optional manually requested pedestrian walk and clearance, followed by one vehicle approach per phase. The durations are illustrative.
- **Review.** The browser retains up to 180 sampled evidence images in memory during the page session, at approximately one per second while results arrive. The scrubber and event list select an evidence image. CSV and JSON export count evidence with camera and lane IDs, timestamps, count state, threshold and checkpoint name. The server does not persist the uploaded live frames.

## Verification and scope

Run `npm test -- live.spec.js priority.spec.js` for the browser workflows and `python3 -m unittest discover -s tests` for the estimator tests. Browser tests use simulated inputs. Pairing through Continuity Camera requires actual Apple hardware. The app implements a simulated cycle preview and requires real intersection data to establish field counting accuracy.

## Pair an Android phone or iPhone over private Wi-Fi

Install the optional QR dependency in the project environment.

```bash
.venv/bin/python -m pip install -r requirements-phone.txt
```

Use the Mac's private LAN IPv4 address. Obtain an HTTPS certificate and private key for that exact IP address or a hostname resolving to it. The phone must trust the certificate. Keep both devices on the same private network, with client isolation disabled. The desktop workspace stays on loopback. Only the phone sender is available on the private HTTPS listener.

```bash
.venv/bin/python scripts/serve.py --weights data/local/yolo11n.pt \
  --phone-bind 192.168.1.30 --phone-origin https://192.168.1.30:8443 \
  --phone-cert /path/to/cert.pem --phone-key /path/to/key.pem
```

Replace the example address and certificate paths with your own. On the Mac monitor, open **Phone → Create pairing code**. Scan the QR with the phone camera app or open the manual link and enter the six-digit code. Tap **Share rear camera** and approve camera access. Keep the sending tab visible, mount the phone securely and check the lane layout before using its counts. Android Chrome and iPhone Safari use the same sender. On iPhone, Continuity Camera remains available as a separate source.

Each code expires after two minutes, can be redeemed once and is limited to six attempts. After approval, the relay keeps only the latest JPEG in memory. The sender requests video only. To revoke access, select **Disconnect** on either device. A phone that stops sending frames expires automatically. Desktop annotations and inference run through the same pipeline as a local camera. Use the trusted HTTPS setup for physical devices. The test fixture uses localhost with a temporary certificate and a simulated camera.

Right-click or long-press a lane label for Inspect, Rename, Edit threshold and Hide. Restore hidden labels under **Display**. On touch devices, tap the sheet handle to cycle between compact, medium and large, or drag it. Dragging down from compact closes the sheet.

To run the pairing acceptance test against a configured server, use `QUEUE_PAIR_MONITOR=http://127.0.0.1:8020/live.html npm test -- phone.spec.js`, adjusting the port as needed.

### Physical-device and field acceptance

The project owner reported successful physical camera connections from
an iPhone and an Android phone. This confirms basic connectivity on
those devices. The connection method, device/browser details, session
duration, latency and reconnect behaviour were not recorded.

Transfer only the public certificate of the local test CA to the phone if you use one. Keep private keys on the Mac and outside version control. The phone OS requires the owner to approve camera access and certificate trust. Once paired, check that the preview advances, calibration points line up after changing viewport size, and stopping the phone removes the source on the Mac.

For field validation, use permission-cleared fixed footage from the same camera and compare against independently annotated per-lane queue counts. Record camera position, lane geometry, light-cycle coverage and visibility. Use [the annotation protocol](annotation.md) and report error and coverage together. A successful phone connection verifies transport. Queue accuracy requires count labels from real footage.

### Automated recorded-camera check

The live endpoint checks for near-black or featureless frames before
vehicle inference. It reports `uncertain` with reason `view_unusable`,
clears the tracker state and withholds priority until fresh evidence
arrives. This is a conservative quality check for covered views. For a usable
frame, the endpoint also checks for a substantial image translation
relative to the first usable frame of the calibration session. A
detected shift withholds priority until the operator checks the
geometry and saves the layout again. This screening check detects
certain translations. Rotations, perspective changes and low-confidence
matches need different checks.

Start an isolated model server and run the check with a locally
available copy of the Peachtree preview or another recorded clip.

```bash
.venv/bin/python scripts/serve.py --weights data/local/yolo11n.pt --port 8021
.venv/bin/python scripts/verify_live_replay.py runs/peachtree-upload.mp4 \
  runs/live-recorded-acceptance.json --seconds 30
```

The script paces JPEG submissions and inserts black and uniform images.
It verifies that real recorded frames produce tracks and covered
frames produce uncertain counts. The report records local HTTP
latency and missed scheduled submissions. It has no phone hardware,
camera-to-overlay timing, physical mount movement or audited queue
labels. Use the browser tests separately to check stale results,
reconnect and the displayed withholding reason.

The [recorded run](../results/live-recorded-acceptance.json) reports
the submission counts, local latency and count states. A separate
movement check takes a recorded reference frame, translates it 10%
horizontally, confirms that the warning stays latched, and verifies
that starting a new calibration session clears the warning. Queue
accuracy remains unscored because the smoke-test region has no
independent count reference.

The phone aims for up to ten frame uploads per second, with one upload
in flight. The desktop requests only newer frame sequences and checks
for analysis work every 150 ms, with one inference request in flight.
The displayed inference delay measures model processing. It excludes
camera capture, Wi-Fi transport, JPEG handling and overlay presentation.

### Simultaneous cameras and pedestrian zones

Open **Source → Open another camera view** for each additional input.
Use the same browser profile and monitor address for these tabs.
Choose different local devices or pair a different phone in each tab.
Keep the processing views visible to avoid browser timer throttling.
The relay supports up to four phone invitations or active streams.
The model server supports four active camera clients with separate
tracking, view-change checks and lane layouts.

The **Intersection** drawer shows previews from the other live tabs.
Assign each physical approach to one camera using its compass label.
Fresh counts from different approaches are available to the simulated
cycle planner. An approach reported by multiple cameras is marked
ambiguous and loses priority, because overlapping vehicles cannot yet
be matched across feeds. Remote evidence expires after 2.5 seconds.
Phone relay slots and camera processing do not connect to a controller.

For automatic pedestrian calls, open **Calibrate**, choose
**Pedestrian waiting zone** as the region type, mark an area where
people wait by the kerb, enter measured dimensions and save. A
person-capable checkpoint such as the default COCO YOLO11n tracks a
person's ground point in the zone. A continuously visible track within
one metre of its starting point for at least two seconds can request
a walk in **Intersection → Preview cycle**. The crossing length is an
operator input and manual calls remain available. An absent detection
does not certify an empty crosswalk. Person detection, tracking and
waiting inference each can miss or falsely trigger calls in the field.

The [pedestrian inference smoke test](../results/live-pedestrian-waiting-smoke.json)
submitted a recorded U.S. DOT image repeatedly to two independent
camera clients. Both moved from no call to waiting. The repeated
image tests the stationary-track path. It does not score detection
or waiting-call accuracy on continuous labelled footage.

### Camera layout switcher

Choose **Layouts** on the monitor to see the active feeds together.

- **Auto** fills the view with one camera, splits two side by side (or
  stacks them in portrait), gives three a large primary and two previews,
  and uses a 2 × 2 grid for four. It responds as sources join or leave.
- **Grid** gives each camera the same tile size, with a 2 × 2 grid for four.
- **Sidebar** puts the pinned feed beside the other previews.
- **Filmstrip** puts the pinned feed above the other previews.
- **Spotlight** shows one chosen camera with a picker to switch feeds.

Use **Make primary** from Sidebar or Filmstrip. Choose **Back to monitor**
or press Escape to return to calibration and track overlays. The wall
plays the current tab's local video and shows previews from the other
tabs at approximately one frame per second. Changing layout does not
change the active sources or reset tracker state. Tile changes animate
when reduced motion is off.

### Demo, status and exports

Choose **Try demo feed** with the camera off to play the bundled
synthetic recording and inspect its precomputed queue evidence.
The demo does not request camera access or run inference.

Camera connection, analysis activity and result freshness have
separate labels. Tap freshness to open **Performance**. It shows
server analysis and local frame request time where available.
Neither value measures phone capture-to-overlay latency. Remote
tiles are labelled **Preview · 1 s**. A stale lane label is
desaturated and its queue tail is cleared.

Use **Session manifest** in Review to export the calibration,
thresholds, input type, checkpoint and freshness limit associated
with the current tab's retained samples. The exported timestamp
and configuration observation times accompany the JSON. It contains
configuration and evidence metadata without video frames.

The Intersection drawer maps covered, uncovered and overlapping
approaches. It also lets the operator request a simulated walk
manually, hold walk requests or cancel the pending call. The
automatic-call explanation describes the trigger. Review records
priority changes and pedestrian events when a sampled frame is
available.

With multiple calibrated lanes, the selected lane keeps its full
label and the other lanes use compact count chips. All retain their
full accessible labels. The monitor tries positions along each lane
before placing nearby chips farther apart. Dense layouts on small
screens may still require hiding a label.

The monitor samples a low-resolution copy of the video twice per
second. Bright or low-contrast views use opaque control backgrounds
to improve readability. This changes the interface only.
