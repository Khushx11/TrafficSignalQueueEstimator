"use strict";

const element = (id) => document.getElementById(id);
const video = element("video");
const chart = element("chart");
const context = chart.getContext("2d");
const overlay = element("overlay");
const lane = element("lane");
const seek = element("seek");
let records = [];
let objectUrl;
let pendingSeek;
let capture;
let sourceVersion = 0;
let stoppedCamera = false;

function resetPlan(){
  element("priority-order").replaceChildren();
  element("priority-summary").textContent = "Select a time and run the simulation to update the plan.";
}

function stopCamera() {
  if (!capture) return;
  capture.getTracks().forEach(track => track.stop());
  capture = undefined;
  video.srcObject = null;
  video.muted = false;
  element("device-camera").textContent = "Start device camera";
}

function clearPlayback() {
  stoppedCamera = false;
  resetPlan();
  element("phase-state").textContent = "Signal phase unavailable";
  element("phase-state").dataset.phase = "unknown";
  seek.value=0;
  marking=false;
  marks.length=0;
  overlay.style.pointerEvents="";
  overlay.style.cursor="";
  calibrationStatus.textContent="";
  element("placeholder").textContent="Choose a local recording";
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = undefined;
  pendingSeek = undefined;
  video.removeAttribute("src");
  video.load();
  records = [];
  lane.replaceChildren();
  context.clearRect(0, 0, chart.width, chart.height);
  paintOverlay(null);
  element("readout").textContent = "";
  element("model-evidence").textContent = "";
}


function load(rows, label) {
  if (!Array.isArray(rows) || !rows.length || rows.some(row =>
    !row || !Number.isFinite(row.time) || row.time < 0 ||
    typeof row.lane !== "string" || !row.lane ||
    !["estimate", "lower_bound", "uncertain"].includes(row.state) ||
    (row.state === "uncertain" ? row.count !== null : !Number.isInteger(row.count) || row.count < 0) ||
    (row.reference != null && (!Number.isInteger(row.reference) || row.reference < 0))
  )) {
    throw new Error("Expected rows with time, lane, state and count.");
  }
  resetPlan();
  records = [...rows].sort((a, b) => a.time - b.time);
  lane.replaceChildren(...[...new Set(records.map(row => row.lane))].map(id => new Option(id, id)));
  seek.max = Math.max(1, records[records.length - 1].time);
  seek.value = 0;
  element("source").textContent = label;
  render();
}

function render() {
  const rows = records.filter(row => row.lane === lane.value);
  if (!rows.length) return;
  const maxTime = Number(seek.max);
  const now = Number(seek.value);
  const showReference = element("reference").checked;
  const ceiling = rows.reduce((max, row) => Math.max(max, row.count ?? 0, showReference ? row.reference ?? 0 : 0), 1);
  const x = (s) => 40 + s / maxTime * (chart.width - 58);
  const y = (n) => 225 - n / ceiling * 188;
  context.clearRect(0, 0, chart.width, chart.height);
  context.font = "12px system-ui";
  for (const [index, row] of rows.entries()) {
    if (!["red", "amber", "green"].includes(row.phase)) continue;
    context.fillStyle = {red: "#392c36", amber: "#423c2d", green: "#233d37"}[row.phase];
    const next = rows[index + 1]?.time ?? row.time;
    context.fillRect(x(row.time), 22, x(next) - x(row.time), 203);
  }
  for (let step = 0; step <= 4; step++) {
    const n = Math.round(ceiling * step / 4);
    context.fillStyle = "#a9bdcf";
    context.fillText(String(n), 8, y(n) + 4);
    context.fillRect(40, y(n), chart.width - 58, 0.5);
  }
  for (const [field, color] of (showReference ? [["reference", "#d7bdf5"], ["count", "#7eedcb"]] : [["count", "#7eedcb"]])) {
    context.fillStyle = color;
    for (const row of rows) {
      if (row[field] == null) continue;
      const lower = field === "count" && row.state === "lower_bound";
      context.fillRect(x(row.time) - 2, y(row[field]) - 2, lower ? 8 : 4, 4);
    }
  }
  context.fillStyle = "#f2f6f8";
  context.fillRect(x(now), 22, 1, 203);
  context.fillText("0 s", 40, 246);
  context.fillText(maxTime.toFixed(1) + " s", chart.width - 75, 246);
  const current = rows.reduce((nearest, row) => row.time <= now ? row : nearest, null);
  const phase = ["red", "amber", "green"].includes(current?.phase) ? current.phase : "unknown";
  const phaseState = element("phase-state");
  phaseState.dataset.phase = phase;
  phaseState.textContent = phase === "unknown" ? "Signal phase unavailable" : "Signal: " + phase;
  if (!marking) paintOverlay(current);
  const votes = Array.isArray(current?.model_votes) ? current.model_votes.filter(vote => vote && typeof vote.model === "string") : [];
  element("model-evidence").textContent = votes.length
    ? "Model outputs · " + votes.map(vote => vote.model + " " +
        (vote.count == null ? "uncertain" : vote.count + (vote.state === "lower_bound" ? "+" : ""))).join(" · ")
    : "";
  const estimate = current?.count == null ? "Uncertain" : current.count + (current.state === "lower_bound" ? "+ vehicles" : " vehicles");
  element("readout").textContent = current
    ? now.toFixed(1) + " s · " + estimate + (showReference && current.reference != null ? " · reference " + current.reference : "")
    : "No estimate at this timestamp";
}

function paintOverlay(row) {
  overlay.width = overlay.clientWidth;
  overlay.height = overlay.clientHeight;
  if (stoppedCamera || !video.videoWidth || !row || !Array.isArray(row.tracks)) return;
  const ctx = overlay.getContext("2d");
  const ratio = Math.min(overlay.width / video.videoWidth, overlay.height / video.videoHeight);
  const x = (overlay.width - video.videoWidth * ratio) / 2;
  const y = (overlay.height - video.videoHeight * ratio) / 2;
  ctx.translate(x, y);
  ctx.scale(ratio, ratio);
  ctx.font = "12px system-ui";
  for (const track of row.tracks) {
    if (!Array.isArray(track.box) || track.box.length !== 4 || !track.box.every(Number.isFinite)) continue;
    const [x1, y1, x2, y2] = track.box;
    const queued = row.visible_ids?.includes(track.id);
    ctx.strokeStyle = ctx.fillStyle = queued ? "#7eedcb" : "#9ab2c9";
    ctx.lineWidth = 2 / ratio;
    ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
    ctx.fillText(String(track.id), x1, y1 - 4);
  }
}

function move(time) {
  seek.value = time;
  if (stoppedCamera || capture) { render(); return; }
  if (Number.isFinite(video.duration) && video.readyState >= 1) {
    video.currentTime = Math.min(Number(seek.value), video.duration);
  } else {
    pendingSeek = Number(seek.value);
  }
  render();
}

function exportRows(format) {
  const fields = ["time", "frame_index", "capture_time_us", "lane", "count", "state", "phase", "phase_source", "empty_source", "model", "reference"];
  const cell = value => {
    const text = String(value ?? "");
    const safe = typeof value === "string" && /^[\s]*[=+@-]/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  const output = format === "csv"
    ? [fields.join(","), ...records.map(row => fields.map(key => cell(row[key])).join(","))].join("\n")
    : JSON.stringify(records, null, 2);
  const url = URL.createObjectURL(new Blob([output], {type: format === "csv" ? "text/csv" : "application/json"}));
  const link = document.createElement("a");
  link.href = url;
  link.download = "queue-counts." + format;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

element("recording-file").addEventListener("change", event => {
  const file = event.target.files[0];
  if (!file) return;
  sourceVersion++;
  stopCamera();
  clearPlayback();
  objectUrl = URL.createObjectURL(file);
  video.src = objectUrl;
  element("placeholder").hidden = true;
  element("status").textContent = "Local video loaded. Run detection or import predictions.";
  element("source").textContent = "Local recording · awaiting predictions";
});
video.addEventListener("error", () => { element("status").textContent = "This recording could not be played."; });
element("predictions").addEventListener("change", async event => {
  const file = event.target.files[0];
  if (!file || capture) return;
  const version=++sourceVersion;
  try {
    const parsed=JSON.parse(await file.text());
    if(version!==sourceVersion)return;
    load(parsed, "Imported predictions · " + file.name);
    element("status").textContent = "Predictions loaded.";
  } catch (error) {
    element("status").textContent = error.message;
  }
});
video.addEventListener("loadedmetadata", () => {
  if (!capture && !stoppedCamera && pendingSeek !== undefined) {
    const time = pendingSeek;
    pendingSeek = undefined;
    move(time);
  }
});
video.addEventListener("timeupdate", () => {
  if (!capture && !stoppedCamera && pendingSeek === undefined && !video.seeking) {
    seek.value = video.currentTime;
    render();
  }
});
seek.addEventListener("input", () => move(Number(seek.value)));
lane.addEventListener("change", render);
element("reference").addEventListener("change", render);
chart.addEventListener("click", event => {
  const pixel = event.offsetX / chart.clientWidth * chart.width;
  move(Math.max(0, (pixel - 40) / (chart.width - 58) * Number(seek.max)));
});
for (const format of ["csv", "json"]) {
  element(format).addEventListener("click", () => {
    if (records.length) exportRows(format);
    else element("status").textContent = "Import predictions before exporting.";
  });
}
async function loadSample() {
  const version = ++sourceVersion;
  try {
    const [predictions, recording] = await Promise.all([
      fetch("illustrative-cycle.json"),
      fetch("illustrative-cycle.mp4"),
    ]);
    if (!predictions.ok || !recording.ok) throw new Error("Sample unavailable");
    const [sampleRows, sampleVideo] = await Promise.all([predictions.json(), recording.blob()]);
    if (version !== sourceVersion) return;
    stopCamera();
    clearPlayback();
    load(sampleRows, "Synthetic signal cycle · track-state fixture");
    element("status").textContent = "Sample recording ready. Select Play to watch it.";

    // Serve the small bundled recording from memory so seeking works on static
    // servers that respond to byte-range requests with the entire file.
    objectUrl = URL.createObjectURL(sampleVideo);
    video.src = objectUrl;
    element("placeholder").hidden = true;
  } catch (error) {
    if (version === sourceVersion) element("status").textContent = error.message;
  }
}

element("sample-video").addEventListener("click", loadSample);
element("device-camera").addEventListener("click", async () => {
  if (capture) {
    // Finish synchronously before detaching the stream. Never substitute fixture rows.
    element("analyze").dispatchEvent(new Event("finish-camera"));
    stoppedCamera=true;
    sourceVersion++;
    stopCamera();
    pendingSeek=undefined;
    element("source").textContent="Stopped camera · counts only";
    element("placeholder").hidden=false;
    element("placeholder").textContent="Camera off · no video stored";
    element("status").textContent=records.length
      ? "Camera stopped. Review and export your counts before changing sources."
      : "Camera stopped without observations. Start the camera and run detection to collect counts.";
    return;
  }
  const version = ++sourceVersion;
  const button = element("device-camera");
  button.disabled = true;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera access is unavailable in this browser.");
    const stream = await navigator.mediaDevices.getUserMedia({video: true, audio: false});
    if (version !== sourceVersion) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    clearPlayback();
    capture = stream;
    video.muted = true;
    video.srcObject = stream;
    element("placeholder").hidden = true;
    element("source").textContent = "Live device camera";
    element("status").textContent = "Camera preview stays in this browser. Select Run detector for estimated counts.";
    button.textContent = "Stop device camera";
    await video.play();
  } catch (error) {
    if (version === sourceVersion) {
      const started = Boolean(capture);
      stopCamera();
      if (started) await loadSample();
      element("status").textContent = error.name === "NotAllowedError"
        ? "Camera permission was denied. You can still play the sample or choose a recording."
        : "The device camera could not start. You can still use a recording.";
    }
  } finally {
    button.disabled = false;
  }
});
window.addEventListener("pagehide", () => {
  sourceVersion++;
  stopCamera();
});

loadSample();

const calibrationStatus = element("calibration-status");
const marks = [];
let marking = false;

function showMarks() {
  overlay.width = overlay.clientWidth;
  overlay.height = overlay.clientHeight;
  const ctx = overlay.getContext("2d");
  const ratio = Math.min(overlay.width / video.videoWidth, overlay.height / video.videoHeight);
  const left = (overlay.width - video.videoWidth * ratio) / 2;
  const top = (overlay.height - video.videoHeight * ratio) / 2;
  ctx.fillStyle = "#7eedcb";
  ctx.font = "14px system-ui";
  marks.forEach(([x, y], i) => ctx.fillText(String(i + 1), left + x * ratio, top + y * ratio));
  calibrationStatus.textContent = marks.length < 4
    ? "Mark ground corner " + (marks.length + 1) + " of 4."
    : marks.length < 8 ? "Mark lane corner " + (marks.length - 3) + " of 4."
    : marks.length === 8 ? "Mark the stop point."
    : marks.length === 9 ? "Mark the upstream endpoint."
    : "Ten points marked. Download the camera JSON.";
}

element("mark-camera").addEventListener("click", () => {
  if (capture || stoppedCamera || !video.videoWidth || !element("recording-file").files.length) {
    calibrationStatus.textContent = "Load a local recording before marking its camera geometry.";
    return;
  }
  video.pause();
  marks.length = 0;
  marking = true;
  overlay.style.pointerEvents = "auto";
  overlay.style.cursor = "crosshair";
  showMarks();
});

overlay.addEventListener("click", event => {
  if (!marking || marks.length === 10) return;
  const bounds = overlay.getBoundingClientRect();
  const scale = Math.min(bounds.width / video.videoWidth, bounds.height / video.videoHeight);
  const x = (event.clientX - bounds.left - (bounds.width - video.videoWidth * scale) / 2) / scale;
  const y = (event.clientY - bounds.top - (bounds.height - video.videoHeight * scale) / 2) / scale;
  if (x < 0 || y < 0 || x >= video.videoWidth || y >= video.videoHeight) return;
  marks.push([Math.round(x), Math.round(y)]);
  showMarks();
});

element("undo-mark").addEventListener("click", () => {
  if (!marking) return;
  marks.pop();
  showMarks();
});

element("save-camera").addEventListener("click", () => {
  const width = Number(element("ground-width").value);
  const depth = Number(element("ground-depth").value);
  const id = element("calibration-lane").value.trim();
  if (marks.length !== 10 || new Set(marks.slice(0, 4).map(String)).size !== 4 ||
      new Set(marks.slice(4, 8).map(String)).size !== 4 || String(marks[8]) === String(marks[9]) ||
      !Number.isFinite(width) || !Number.isFinite(depth) || width <= 0 || depth <= 0 || !id) {
    calibrationStatus.textContent = "Provide distinct points, measured dimensions and a lane ID.";
    return;
  }
  const layout = {
    provenance: "Operator-marked reference frame at " + video.currentTime.toFixed(3) + " s",
    image_anchors: marks.slice(0, 4),
    ground_anchors: [[0, 0], [width, 0], [width, depth], [0, depth]],
    lanes: [{id, polygon: marks.slice(4, 8), stop: marks[8], visible_end: marks[9]}],
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(layout, null, 2)], {type: "application/json"}));
  const link = document.createElement("a");
  link.href = url;
  link.download = "camera-layout.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  marking = false;
  overlay.style.pointerEvents = "";
  overlay.style.cursor = "";
  calibrationStatus.textContent = "Camera layout downloaded. Choose it under Camera configuration to run inference.";
});

element("recording-file").addEventListener("change", () => {
  marking = false;
  marks.length = 0;
  overlay.style.pointerEvents = "";
  overlay.style.cursor = "";
  calibrationStatus.textContent = "";
});
