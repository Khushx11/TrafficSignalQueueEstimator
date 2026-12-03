# Real-world validation and dataset selection

Use the app for offline intersection review and testing proposed policies.
Leave actuation to the road authority's controller. For policy evaluation,
compare fixed-time, vehicle-actuated and adaptive policies on identical
vehicle and pedestrian arrivals. Measure per-approach queue length, stops,
vehicle delay, pedestrian delay and the worst wait as well as averages.
Test detector outages and use site-approved clearance and signal plans.

- [FHWA adaptive signal validation guidance](https://ops.fhwa.dot.gov/publications/fhwahop13031/appe.htm)
- [South Australian traffic signal design specification](https://dit.sa.gov.au/__data/assets/pdf_file/0007/1423483/RD-EL-D2-TRAFFIC-SIGNAL-DESIGN.pdf)
- [SUMO vehicle and pedestrian controller example](https://sumo.dlr.de/daily/userdoc/Tutorials/TraCIPedCrossing.html)

## Model roles

The default COCO detector and ByteTrack form the general baseline.
The TrafficCAM and mixed TrafficCAM plus MIO-TCD checkpoints specialise in
fixed-camera vehicle detection. The DOTA-pretrained oriented detector is a
candidate for elevated views. Simultaneous runs retain each checkpoint's
evidence and report uncertainty when queue votes disagree. Agreement does
not calibrate confidence or account for correlated misses. Pedestrian calls
in the priority replay remain manually supplied.

## Dataset inventory

- [TrafficCAM](https://math-ml-x.github.io/TrafficCAM/) supplies labelled
  frames from fixed intersection videos. The project trains and tests on
  separate video IDs.
- [MIO-TCD](https://tcd.miovision.com/challenge/dataset.html) adds labelled
  North American traffic-camera images. The mixed experiment reserves the
  original 80-image test slice and adds distinct images to training. Camera
  identities are unavailable for this split. The publisher lists CC BY-NC-SA 4.0.
- [US DOT Intersection Safety Challenge](https://data.transportation.gov/Roadways-and-Bridges/Intersection-Safety-Challenge-Stage-1B-Validation-/j58q-ymi4)
  supplies actual signal-camera recordings, scripted tracks and SPaT. Used
  for integration diagnostics. It does not supply a complete queue benchmark.
- [FHWA NGSIM](https://data.transportation.gov/Automobiles/Next-Generation-Simulation-NGSIM-Vehicle-Trajector/8ect-6jqj)
  supplies footage and trajectories used for Peachtree diagnostics.
- [TUMTraf Intersection](https://innovation-mobility.com/en/project-providentia/a9-dataset/)
  is a candidate for calibrated gantry imagery and LiDAR-based occlusion labels.
  Access requires publisher registration.
- [CityFlowV2](https://www.aicitychallenge.org/2022-data-and-evaluation/)
  is a candidate for multi-camera tracking and transfer. Check current
  availability and release-specific terms before use.
- [UA-DETRAC](https://sites.google.com/view/daweidu/projects/ua-detrac)
  is a candidate for fixed-camera vehicle tracking under night, rain and
  occlusion. The original archive was unavailable in the earlier pilot.
- [Aalborg MTID](https://vap.aau.dk/mtid/) is a candidate for pole-view and
  synchronised overhead checks. The publisher-linked Kaggle download
  returned HTTP 404 in the earlier pilot.
- [TRANCOS](https://gram.web.uah.es/data/datasets/trancos/index.html)
  is a candidate for crowded vehicle counting. The publisher download led to
  sign-in in the earlier pilot.
- [BDD100K](https://openaccess.thecvf.com/content_CVPR_2020/papers/Yu_BDD100K_A_Diverse_Driving_Dataset_for_Heterogeneous_Multitask_Learning_CVPR_2020_paper.pdf)
  has moving-camera pedestrian and vehicle annotations. It can support a
  separate transfer study. The perspective differs from fixed signal cameras.

Only the first four sources were used locally in this project. The others
are documented leads. Their images and labels were not included in this run.

## Policy stress test

Reproduce with `node scripts/compare_priority.js`. This 900-second seeded
queue simulation uses identical arrivals for both policies. It models
exclusive phases, one vehicle departing per two seconds of green and
calls queued until a walk interval. The fixed baseline retains fixed
vehicle order and timing while still serving pending pedestrian calls.

On the asymmetric scenario, adaptive service reduced vehicle queue-seconds
from 80,296 to 56,575. Pedestrian queue-seconds rose from 680 to 1,134,
and the worst observed pedestrian wait rose from 82 to 133 seconds. The
balanced case also increased pedestrian delay. This exposes a fairness
trade-off in the current policy. There is no calibrated network, turning
conflict matrix or field operational claim. Compare against a calibrated
SUMO model before drawing practical timing conclusions.

- [Seeded policy results](../results/priority-policy-simulation.json)

A third simulated variant prioritises waiting pedestrians once a
45-second trigger is reached and the current vehicle phase has finished
its all-red separation. The trigger does not interrupt an active phase.
This variant is evaluated in the seeded comparison script. It is separate
from the browser's one-snapshot priority preview.

## Matched model comparison

All checkpoints used the same 204 TrafficCAM test images, 80 MIO-TCD
audit images, 0.25 confidence threshold, and five image conditions.
The OBB model was scored with enclosing axis-aligned boxes for this
comparison. Its overhead-view spot check remains separate.

On original images the five-epoch mixed checkpoint reduced MIO-TCD
count MAE from 1.30 to 0.81 versus the general detector. On TrafficCAM,
it scored 10.18 versus 9.91 for the five-epoch TrafficCAM-only checkpoint.
The two-epoch mixed checkpoint scored 49.46 and 14.04 respectively on
TrafficCAM and MIO-TCD. The observed difference reflects the training
budget and schedule as well as the added data. MIO-TCD test IDs are
reserved, but source camera identities are unavailable and the mixed
checkpoint trains on other MIO-TCD images. Its MIO-TCD score therefore
measures transfer to reserved images within that dataset.

To reproduce, follow the download instructions in the
[detector experiment](detector-robustness.md), then run:

```sh
.venv/bin/python scripts/prepare_detection.py data/local/robustness-mixed \
  --trafficcam data/local/trafficcam.zip data/local/trafficcam-splits.zip \
  --mio data/local/mio-head.tar data/local/mio-code.tar --train-per-video 30 --mio-train 80
.venv/bin/python scripts/finetune_detector.py data/local/yolo11n.pt \
  data/local/robustness-mixed/dataset.yaml runs/mixed-traffic-five --epochs 5
cp runs/mixed-traffic-five/weights/best.pt runs/mixed-traffic-five/weights/mixed-five.pt
.venv/bin/python scripts/compare_detectors.py data/local/robustness-mixed \
  runs/mixed-five-comparison.json runs/mixed-traffic-five/weights/mixed-five.pt
```

- [Original four-checkpoint comparison](../results/mixed-model-comparison.json)
- [Five-epoch mixed comparison](../results/mixed-five-comparison.json)
- [Reserved training manifest and checkpoint digests](../results/mixed-detector-training.json)

## Matched signal-policy benchmark

Run `node scripts/benchmark_policies.js` to reproduce the [raw policy benchmark](../results/signal-policy-benchmark.json).
It runs 12 matched seeds per load for 30 minutes each across light, balanced,
asymmetric, pedestrian-surge and oversaturated demand. Fixed-time uses a
round-robin 18-second green. Vehicle-actuated service skips empty
approaches and ends green on an empty queue after eight seconds.
Queue-aware service chooses the fullest waiting approach and uses a
queue-based green of 8–36 seconds. Its pedestrian-protected variant can
bring a pending walk forward at a clearance boundary after 45 seconds.
The trigger can be exceeded during an active phase.

Delay is accumulated waiting time through the run horizon, including
the wait already accumulated by unserved arrivals. The output reports
mean observed delay, longest observed waits, peak queues, backlog, and
approach-seconds with demand held upstream of modelled lane storage.
This last measure is a spillback proxy. The demand, lane capacities and
discharge rate are synthetic. The model does not simulate upstream
junction interactions or movement conflicts.

Under balanced demand, protected queue-aware service reduced median
observed vehicle delay from 125.6 to 78.2 seconds and pedestrian delay
from 47.9 to 37.4 seconds versus fixed-time. Under pedestrian surge,
it reduced pedestrian delay from 50.6 to 30.8 seconds, while vehicle
delay rose from 212.6 to 230.7 seconds. Under asymmetric demand it
improved both delay metrics in 11 of 12 paired trials, while median
spillback exposure rose from 1,690.5 to 2,140 approach-seconds.
Against vehicle-actuated service, it improved both delay metrics in
11 of 12 balanced trials and all 12 asymmetric trials. It improved both
in none of the pedestrian-surge trials. The calibrated-network
comparison remains open.

## Offline checkpoint and dataset gates

Use YOLO vehicle checkpoints for detection, ByteTrack for track identity,
and calibrated lane geometry with the queue estimator for stopped queues.
Detection results describe object counts in images. They do not measure
queue membership, pedestrian waiting calls or detector performance on a
physical phone. The policy benchmark runs on known synthetic arrivals and
does not require a detector.

Before using a new corpus, retain its release version, usage terms, file
hashes, intersection IDs and recording-session IDs. Reserve whole sites
and sessions before training. TrafficCAM’s current split separates video
IDs. MIO-TCD’s reserved images lack camera IDs. Neither can establish
phone-camera transfer. The prepared mixed dataset has zero byte-identical
images across splits. Its TrafficCAM test has 204 images and 203 distinct
image hashes. The repeated comparison retains all 204 for comparability.

[TUMTraf R2](https://innovation-mobility.com/en/project-providentia/a9-dataset/)
provides synchronized calibrated roadside imagery and LiDAR references
with 3D tracks from four scenarios at one intersection. Use it for
within-site occlusion analysis and transfer from other datasets once the
publisher grants access. Hold out whole sessions within R2 and use an
independent intersection for claims about unseen sites. Its 3D boxes
need an audited queue and pedestrian-waiting reference before testing
either downstream task. [Registration](https://a9-dataset.innovation-mobility.com/register)
requires account details and acceptance of publisher terms.

For a future phone corpus, label queues and pedestrian activity on
permission-cleared footage under daylight, low light, glare and
occlusion at several mount heights. Review difficult clips and freeze
approved labels in a new dataset version before offline retraining.
Field tests are deferred.

### Repeat the extended YOLO experiment

Prepare the same mixed image split via the earlier recipe. Run the
ten-epoch training experiment with a fresh output directory, then
compare the new checkpoint against the general, TrafficCAM-only,
five-epoch mixed and oriented YOLO checkpoints. The evaluator uses
the same 480-pixel inference size, 0.25 confidence threshold and 0.5 IoU
matching rule throughout. The optional glare run applies a fixed
synthetic exposure bloom. It represents a controlled stress case.

```sh
.venv/bin/python scripts/finetune_detector.py data/local/yolo11n.pt \
  data/local/robustness-mixed/dataset.yaml runs/mixed-traffic-ten --epochs 10
cp runs/mixed-traffic-ten/weights/best.pt runs/mixed-traffic-ten/weights/mixed-ten.pt
.venv/bin/python scripts/compare_detectors.py data/local/robustness-mixed \
  runs/detector-ten.json runs/mixed-traffic-ten/weights/mixed-ten.pt
.venv/bin/python scripts/compare_detectors.py data/local/robustness-mixed \
  runs/detector-ten-glare.json runs/mixed-traffic-ten/weights/mixed-ten.pt --glare-only
```

The comparison reuses the published image splits. Reported differences
are retrospective and cannot serve as a fresh final test. Live model
selection remains unchanged pending an independently labelled queue test.

The ten-epoch checkpoint achieved validation mAP50–95 of 0.216 on 28
images. On original test images, TrafficCAM-only YOLO led on TrafficCAM
with count MAE of 9.91 versus 10.68 for the ten-epoch mixed model.
On reserved MIO-TCD images, the ten-epoch mixed model scored 0.80
versus 0.81 for the five-epoch mixed model and 1.30 for the general
model. Under synthetic glare the ten-epoch mixed model scored 13.89
on TrafficCAM and 1.09 on MIO-TCD, while TrafficCAM-only and five-epoch
mixed reached 9.31 and 1.12 on their respective stronger splits.
The longer training run gave a small MIO-TCD gain with worse
TrafficCAM transfer. Keep the existing checkpoints as comparators.

[Raw checkpoint scores and provenance](../results/offline-yolo-checkpoint-benchmark.json)
include validation history, all six conditions and checkpoint hashes.

## Signal policies with detector faults

Run `node scripts/benchmark_policy_sensor_faults.js` for the
[matched fault results](../results/signal-policy-sensor-faults.json).
It adds 12 matched seeds each for balanced, asymmetric and pedestrian-surge
demand. The observations are synthetic. An explicit dropout withholds the
east approach or all four approaches for 60 seconds every 180 seconds.
A separate stress case reports 40% of the true east queue, rounded down,
for 75 seconds every 120 seconds. Reported zero with a real vehicle
waiting is counted separately from an unavailable reading.

Both adaptive variants use time since the last green as the available
vehicle fairness signal. One treats unavailable counts as zero. The
other uses round-robin vehicle service whenever any approach lacks a
count at phase selection. Both retain pedestrian protection and normal
clearance. The fault benchmark's clear case uses the same observation
interface and fairness signal as its degraded runs.

In balanced demand with all feeds down intermittently, fallback lowered
median observed vehicle delay from 280.4 to 102.1 seconds and spillback
exposure from 4,155 to 609.5 approach-seconds versus zero-fill. The
trade-off was greater pedestrian delay, 35.1 versus 24.5 seconds.
Under a balanced east-only outage, fallback instead raised vehicle
delay from 88.8 to 102.1 seconds. Silent undercount never activated the
fallback. Under balanced demand it produced a median 58.5 false-empty
approach samples per run. Missing data and false-zero estimates require
different checks. These results evaluate policy sensitivity to
synthetic faults. They do not measure phone reliability, estimate
actual detector fault rates, or change the monitor's simulator.

### Selective fallback for partial outages

The same benchmark also tests selective fallback. With some counts
missing, the policy continues queue-aware service for approaches with
available counts. It gives the longest-unserved blind approach a fixed
18-second green when its last green started at least 45 seconds ago,
or when there is no observed vehicle demand. Selection waits for a
phase boundary, so 45 seconds is a trigger. Pedestrian protection
takes precedence. A complete outage uses the existing round-robin
fallback. Synthetic silent undercount remains undetected.

Under the asymmetric east-only outage, selective fallback reduced
median vehicle delay from 251.4 to 230.0 seconds versus intersection-wide
fallback. Pedestrian delay increased from 35.5 to 36.4 seconds. Under
balanced demand selective fallback fell between the other policies on
vehicle delay, and under pedestrian surge the longest observed vehicle
wait rose from 806.5 to 892.5 seconds versus intersection-wide fallback.
These results do not establish a universal winner. The browser
continues to preview phases using its existing policy.

## Peachtree demand-calibrated policy comparison

The [Peachtree benchmark](../results/peachtree-policy-benchmark.json)
uses official NGSIM through-vehicle entry times from intersection 3.
The [input artifact](../data/peachtree-intersection3-entry-counts.json)
contains anonymous one-second counts and the hash of the aggregate
source export. The first 450 seconds supply 30-second blocks for a
12-seed bootstrap that preserves local arrival bursts. The following
450 seconds are a chronological holdout. All policies see the same
vehicle sequence and the same synthetic pedestrian calls per scenario.

Reproduce from the checked-in aggregate with
`node scripts/benchmark_peachtree_policies.js`. To regenerate the
aggregate, query the [U.S. DOT NGSIM API](https://data.transportation.gov/Automobiles/Next-Generation-Simulation-NGSIM-Vehicle-Trajector/8ect-6jqj)
for `vehicle_id,direction,min(global_time) as entered_ms`, where
`location='peachtree' AND int_id='3' AND movement='1'`, grouped by
`vehicle_id,direction` and ordered by `entered_ms`. Save the CSV and
run `python3 scripts/prepare_peachtree_entries.py source.csv data/peachtree-intersection3-entry-counts.json`.

On the single regular-walk holdout replay, the simulator gave mean observed vehicle delays of 166.9 seconds
for fixed time, 126.2 for actuated, 109.6 for queue-aware, and 119.2
for protected queue-aware. Pedestrian delay was 57.5, 41.2, 74.0 and
41.9 seconds, respectively. In the pedestrian-surge replay the protected
variant shortened pedestrian delay to 28.5 seconds versus 45.4 for
actuated, while vehicle delay rose from 126.2 to 129.5 seconds.

The calibration covers the input demand shape only. Observed
intersection entries already reflect the historical signal and are a
proxy for upstream arrivals. Pedestrian arrivals, phase durations,
discharge rates and lane storage were not calibrated against the site.
This benchmark does not validate intersection delay or spillback
against field measurements.
