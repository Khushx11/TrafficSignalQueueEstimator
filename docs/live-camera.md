# Live camera prototype

With the repository's Python environment and YOLO checkpoint available, start the app from the repository root.

```bash
.venv/bin/python scripts/serve.py --weights data/local/yolo11n.pt
```

Open http://127.0.0.1:8000/live.html on the computer running the server. Start the camera and grant browser permission. Use a fixed view. Open **Calibrate** and click the two stop-line ends, then the two upstream corners in perimeter order. Enter the measured width and visible depth of the lane and choose a vehicle-count threshold. Select **Add lane** to calibrate another lane and use the lane selector to edit existing lanes. Vehicles whose ground point falls in overlapping lane polygons are excluded from both counts. Each lane has its own threshold. Assign lanes to a named approach when they share an entry direction. The **Phases** drawer sums the configured lane counts by approach. An approach can receive simulated priority when every configured lane has a count estimate and at least one lane has sustained its own threshold. Use **Display** to show or hide overlays. **Fullscreen** is available where the browser supports it. You can also focus the calibration canvas, move its marker with the arrow keys and press Enter to place a point.

The page sends sampled JPEG frames to the local process, which runs vehicle detection, ByteTrack and the existing queue estimator. The live endpoint does not persist frames. Only a count estimate at or above the threshold for at least 1.5 seconds can trigger the simulated recommendation. A lower bound or uncertain count withholds priority. A stale result expires.

The prototype handles up to eight lanes in one local camera view. It provides simulation advice only. Standalone phone streaming, movement conflict modelling and real-world queue accuracy are separate milestones. Replay benchmarking remains available through the main workspace.

## Use an iPhone as the camera on Mac

Enable [Continuity Camera](https://support.apple.com/en-au/102546) on a compatible iPhone and Mac signed in to the same Apple Account. Keep the phone nearby, locked and mounted securely, or connect by USB and trust the Mac if prompted.

Open the monitor on the Mac, allow browser access to a camera, then open **Source**. Refresh the list if needed, choose the iPhone video input and select **Use camera**. Confirm the view and recalibrate the lane after changing cameras. The same selector works for other video inputs exposed by the operating system, including USB webcams. The inference server remains on the Mac's loopback address.

Select **Preview cycle** to generate a simulation snapshot from fresh queue results. A manual crossing request adds an exclusive walk and clearance ahead of vehicle service. Vehicle approaches run one at a time with amber and all-red separation. Timing is illustrative and the preview has no signal controller integration.
