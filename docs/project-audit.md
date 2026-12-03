# Traffic Signal Queue Estimator audit

## Release and reproducibility

The default branch presents the guided recording replay. The
`live-camera-monitor` branch contains the live app and its benchmarks.
The README links readers to both workflows. The live app is a local
research prototype and its phase preview is simulation-only.

The documented inference server uses pinned dependencies and a local YOLO
checkpoint. The CI inference smoke test downloads its checkpoints from
the publisher and verifies SHA-256. Phone pairing uses a separate
optional dependency file and private HTTPS listener. The paired-phone
browser test also has a CI step with an ephemeral loopback certificate
and simulated inputs.

## Evidence and open gaps

- The project owner connected iPhone and Android cameras individually.
  Chromium tests exercise two simultaneous simulated phones, and one
  disconnect leaves the other running. The 30-second model replay
  measures HTTP latency on a Mac. Sustained multi-phone use and physical
  camera-to-overlay latency have no measured results.
- The monitor checks dark or featureless images and certain changes in
  camera geometry. The [recorded replay](../results/live-recorded-acceptance.json)
  checks synthetic covers and a controlled shift. Field sensitivity
  and false alarms remain unmeasured.
- Vehicle detection experiments have separate image metrics for
  TrafficCAM and MIO-TCD. MIO-TCD camera identities are unavailable.
  The planned full-cycle benchmark still needs frozen site and
  session splits, aligned video and independently audited queue labels.
- Person detection feeds a stationary-track heuristic for simulated
  pedestrian calls. The [pedestrian smoke test](../results/live-pedestrian-waiting-smoke.json)
  reuses one recorded frame across two sessions. Missed and false calls
  remain unmeasured on labelled pedestrian activity.
- The [Peachtree benchmark](../results/peachtree-policy-benchmark.json)
  uses a chronological holdout and observed entries as a vehicle demand
  proxy. Simulation timings, discharge, storage and pedestrian arrivals
  still use assumptions. Full site calibration remains open.
- The default branch's captioned clip shows synthetic replay. A
  continuous physical phone-to-queue walkthrough is still outstanding.
- The audited feature branch has no tracked TLS keys, model weights or
  environment files at the current revision. A project-wide source
  licence is not declared in a root licence file. Dataset, model and
  media terms remain applicable separately.

## Checks during this audit

The tested feature-branch snapshot passed 31 Python tests, six browser
workflows including two-phone pairing, and the separate browser upload
test with both YOLO checkpoints. The three policy benchmark scripts
reproduced their checked-in JSON byte for byte. The working copy also
contains a separate replay redesign draft. Its sample-loading test
failed while the same test passed in the isolated feature-branch
snapshot.

## Multi-camera follow-up

Priority now recomputes when remote evidence arrives, disconnects or
expires. The monitor releases an inference slot when its camera stops
or the tab closes. A disconnected tab that cannot reach the server is
still reclaimed by the idle timeout. Late frames from a released client
are rejected during that window. At capacity the monitor shows a
four-slot warning and retries as new frames arrive.

Remote queue counts and pedestrian calls now carry the source analysis
deadline. The receiving tab expires them at the earlier of that
deadline and its own preview timeout. A preview can remain visible
after its evidence has expired. The regression test keeps publishing
preview images and checks that priority, automatic calls and the phase
planner all drop the expired evidence.
