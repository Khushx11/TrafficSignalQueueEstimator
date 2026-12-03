"use strict";

const byId = id => document.getElementById(id);
const video = byId("camera");
const overlay = byId("overlay");
const image = document.createElement("canvas");
const contrastProbe = document.createElement("canvas");
contrastProbe.width = 24;
contrastProbe.height = 16;
const contrastContext = contrastProbe.getContext("2d", {willReadFrequently: true});
let lastContrastSample = -Infinity;

function updateVideoContrast() {
  const now = performance.now();
  if (!stream || video.readyState < 2 || now - lastContrastSample < 500) return;
  lastContrastSample = now;
  contrastContext.drawImage(video, 0, 0, contrastProbe.width, contrastProbe.height);
  const pixels = contrastContext.getImageData(0, 0, contrastProbe.width, contrastProbe.height).data;
  let sum = 0, squares = 0, bright = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const luma = .2126 * pixels[i] + .7152 * pixels[i + 1] + .0722 * pixels[i + 2];
    sum += luma;
    squares += luma * luma;
    bright += Number(luma > 220);
  }
  const count = pixels.length / 4;
  const mean = sum / count;
  const variance = squares / count - mean * mean;
  monitor.classList.toggle("solid-overlay", mean > 155 || bright / count > .2 || variance < 225);
}
const points = [];
const redoPoints = [];
let cameraKey = "", cameraName = "", cameraState = "offline", reconnectTimer;
let lastResult = 0, lastLatency = null, lastRoundTrip = null;
let sourceAspect = 0, layoutWarning = "";
const aspectMatches = (a, b) => Number.isFinite(a) && Math.abs(a / b - 1) <= .02;

function saveLayout() {
  localStorage.setItem(layoutKey(), JSON.stringify({aspect: sourceAspect, lanes: laneLayouts()}));
}

function syncSourceGeometry() {
  if (!stream || !video.videoWidth || !video.videoHeight) return;
  const aspect = video.videoWidth / video.videoHeight;
  if (!sourceAspect) {
    sourceAspect = aspect;
    restoreLayout();
  } else if (!aspectMatches(sourceAspect, aspect)) {
    sourceAspect = aspect;
    layoutWarning = "Camera frame changed. Recalibrate and save the layout.";
    resetLanes();
    renderCoverage();
  }
}
let latestStates = {};
let latestPedestrians = {};
const cameraClient = crypto.randomUUID();
let inferenceClient, cameraAtCapacity = false;
const freshnessLimit = () => Math.max(1, Math.min(10, byId("fresh-limit").valueAsNumber || 2.5)) * 1000;
const layoutKey = () => `traffic-monitor-layout-v1:${cameraKey}`;

function savedLayout() {
  try {
    const saved = JSON.parse(localStorage.getItem(layoutKey()));
    if (Array.isArray(saved)) {
      layoutWarning = "Check the saved lane marks for this view, then save the layout.";
      return saved.length ? saved : [null];
    }
    if (!Array.isArray(saved?.lanes) || !saved.lanes.length) return [null];
    if (aspectMatches(saved.aspect, sourceAspect)) return saved.lanes;
    layoutWarning = "Saved layout uses a different camera frame. Recalibrate and save.";
    return [null];
  } catch { return [null]; }
}

function restoreLayout() {
  lanes.splice(0, lanes.length, ...savedLayout());
  loadLane(0);
}

const lanes = [null];
let activeLane = 0;
const laneId = index => `lane-${index + 1}`;
const laneLabel = index => (index === activeLane ? byId("lane-name").value.trim() : lanes[index]?.name) || `Lane ${index + 1}`;

function currentLane() {
  return {id: laneId(activeLane), points: [...points],
    width: byId("width").valueAsNumber, depth: byId("depth").valueAsNumber,
    kind: byId("zone-kind").value, name: byId("lane-name").value.trim(), threshold: byId("threshold").valueAsNumber, approach: byId("approach").value};
}

function ready(lane) {
  return !!lane && lane.points.length === 4 && lane.width >= 1 && lane.width <= 15 &&
    lane.depth >= 5 && lane.depth <= 150;
}

function calibrationProblem(lane) {
  const corners = lane.points;
  const turns = corners.map(([x, y], i) => {
    const [bx, by] = corners[(i + 1) % 4];
    const [cx, cy] = corners[(i + 2) % 4];
    return (bx - x) * (cy - by) - (by - y) * (cx - bx);
  });
  if (!turns.every(turn => turn > 1e-5) && !turns.every(turn => turn < -1e-5)) {
    return "Place four distinct corners around the perimeter.";
  }
  const area = Math.abs(corners.reduce((sum, [x, y], i) => {
    const [nx, ny] = corners[(i + 1) % 4];
    return sum + x * ny - y * nx;
  }, 0)) / 2;
  if (area < .001) return "This region covers too little of the image. Check the lane marks.";
  return "";
}

function laneLayouts() {
  return lanes.map((lane, index) => index === activeLane ? currentLane() :
    lane && {...lane, id: laneId(index)});
}

function loadLane(index) {
  activeLane = index;
  const lane = lanes[index];
  points.splice(0, points.length, ...(lane?.points || []));
  for (const field of ["width", "depth", "threshold"]) {
    byId(field).value = Number.isFinite(lane?.[field]) ? lane[field] : field === "threshold" ? 10 : "";
  }
  redoPoints.length = 0;
  byId("lane-name").value = lane?.name || "";
  byId("approach").value = lane?.approach || "";
  byId("zone-kind").value = lane?.kind || "vehicle";
  const selector = byId("lane-select");
  selector.replaceChildren(...lanes.map((_, i) => new Option(laneLabel(i), String(i))));
  selector.value = String(index);
  invalidate();
}

function resetLanes() {
  lanes.splice(0, lanes.length, null);
  loadLane(0);
}

const monitor = byId("monitor");
let marker = [.5, .5];
const markSteps = [
  "Place the first stop-line endpoint.",
  "Place the other stop-line endpoint.",
  "Place the upstream corner on the same side as the last point.",
  "Place the remaining upstream corner.",
  "Enter the measured lane dimensions and choose the priority threshold."
];

function refreshCalibration() {
  byId("mark-step").textContent = stream ? markSteps[points.length] : "Start the camera to place lane points.";
  byId("add-lane").disabled = !stream || lanes.length >= 8 || !ready(currentLane());
  byId("remove-lane").disabled = lanes.length === 1;
  byId("queue-label").textContent = lanes.length === 1 ? "Lane queue" : `${laneLabel(activeLane)} queue`;
  byId("redo").disabled = !redoPoints.length;
  byId("undo").disabled = byId("reset").disabled = points.length === 0;
  const marking = !!stream && !byId("setup").hidden && points.length < 4;
  monitor.classList.toggle("calibrating", !!stream && !byId("setup").hidden);
  overlay.tabIndex = marking ? 0 : -1;
}
let stream, session, timer, request, starting = false;
let frameTime = -1;
let liveApproaches = [];

function clearApproaches() {
  liveApproaches = [];
  byId("approach-counts").textContent = "Waiting for fresh queue evidence.";
}

function clearCycle() {
  byId("cycle-list").replaceChildren();
  byId("cycle-status").textContent = "";
}
let tracks = [], freshAt = 0, aboveSince = new Map(), generation = 0;

function invalidate() {
  refreshCalibration();
  generation++;
  request?.abort();
  tracks = [];
  frameTime = -1;
  freshAt = lastResult = 0;
  latestStates = {};
  latestPedestrians = {};
  aboveSince.clear();
  clearApproaches();
  clearCycle();
  byId("other-queues").hidden = true;
  renderInspector();
  byId("queue").textContent = "Uncertain";
  byId("total-queue").textContent = "";
  byId("priority").textContent = layoutWarning ? "Withheld · " + layoutWarning : "Simulation only · awaiting evidence.";
  draw();
}

function view() {
  if (!video.videoWidth || !video.videoHeight) return {w: 0, h: 0, x: 0, y: 0};
  const fit = monitor.classList.contains("calibrating") ? Math.min : Math.max;
  const scale = fit(overlay.width / video.videoWidth, overlay.height / video.videoHeight);
  const w = video.videoWidth * scale || 0;
  const h = video.videoHeight * scale || 0;
  return {w, h, x: (overlay.width - w) / 2, y: (overlay.height - h) / 2};
}

function draw() {
  overlay.width = overlay.clientWidth;
  overlay.height = overlay.clientHeight;
  const ctx = overlay.getContext("2d");
  const {w, h, x, y} = view();
  ctx.strokeStyle = "#7eedcb";
  ctx.lineWidth = 2;
  for (const {id, box: [l, t, r, b]} of tracks) {
    if (byId("show-tracks").checked) {
      ctx.beginPath();
      ctx.roundRect(x + l*w, y + t*h, (r-l)*w, (b-t)*h, 4);
      ctx.lineWidth = 4;
      ctx.strokeStyle = "#111a23";
      ctx.stroke();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();
    }
    if (byId("show-ids").checked) {
      const left = x + l*w, top = y + t*h;
      ctx.fillStyle = "#111a23";
      ctx.fillRect(left, top - 17, 46, 17);
      ctx.fillStyle = "#fff";
      ctx.font = "12px system-ui";
      ctx.fillText(`#${id}`, left + 4, top - 4);
    }
  }
  if (loupePoint && monitor.classList.contains("calibrating") && video.readyState >= 2) {
    const [px, py] = loupePoint;
    const u = (px - x) / w, v = (py - y) / h;
    const vw = video.videoWidth, vh = video.videoHeight;
    if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
      const cx = Math.max(44, Math.min(overlay.width - 44, px));
      const cy = py > 122 ? py - 70 : py + 70;
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, 41, 0, Math.PI * 2);
      ctx.clip();
      const sw = Math.min(44, vw), sh = Math.min(44, vh);
      ctx.drawImage(video, Math.max(0, Math.min(vw - sw, u*vw - sw/2)),
        Math.max(0, Math.min(vh - sh, v*vh - sh/2)), sw, sh, cx - 41, cy - 41, 82, 82);
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#fff";
      ctx.beginPath();
      ctx.moveTo(cx - 9, cy);
      ctx.lineTo(cx + 9, cy);
      ctx.moveTo(cx, cy - 9);
      ctx.lineTo(cx, cy + 9);
      ctx.stroke();
      ctx.restore();
    }
  }
  ctx.strokeStyle = "#84baff";
  if (document.activeElement === overlay && w && h) {
    const mx = x + marker[0] * w, my = y + marker[1] * h;
    ctx.beginPath();
    ctx.moveTo(mx - 8, my);
    ctx.lineTo(mx + 8, my);
    ctx.moveTo(mx, my - 8);
    ctx.lineTo(mx, my + 8);
    ctx.stroke();
  }
  if (!w || !h) { renderLaneLabels(); return; }
  laneLayouts().forEach((lane, index) => {
    if (lane?.points.length) drawLane(ctx, lane.points, {w, h, x, y}, index);
  });
  renderLaneLabels();
}

function drawLane(ctx, points, {w, h, x, y}, index) {
  const pixel = ([u, v]) => [x + u*w, y + v*h];
  if (points.length === 4 && byId("show-tail").checked && freshAt) {
    const tail = tailPoint(index);
    if (tail) {
      const [a, b] = points.slice(0, 2).map(pixel);
      const [tx, ty] = pixel(tail);
      const gradient = ctx.createLinearGradient((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, tx, ty);
      gradient.addColorStop(0, "#ffbb574d");
      gradient.addColorStop(1, "#ffbb5710");
      ctx.beginPath();
      ctx.moveTo(...a);
      ctx.lineTo(...b);
      ctx.lineTo(tx + (b[0] - a[0]) / 3, ty + (b[1] - a[1]) / 3);
      ctx.lineTo(tx - (b[0] - a[0]) / 3, ty - (b[1] - a[1]) / 3);
      ctx.closePath();
      ctx.fillStyle = gradient;
      ctx.fill();
    }
  }
  if (byId("show-lane").checked || monitor.classList.contains("calibrating")) {
    ctx.beginPath();
    points.map(pixel).forEach(([px, py], i) => i ? ctx.lineTo(px, py) : ctx.moveTo(px, py));
    if (points.length === 4) ctx.closePath();
    ctx.strokeStyle = "#111a23";
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.strokeStyle = index === inspectedLane ? "#84baff" : "#ffffffb3";
    ctx.lineWidth = index === inspectedLane ? 2 : 1;
    ctx.stroke();
  }
  if (points.length > 1 && (byId("show-stop").checked || monitor.classList.contains("calibrating"))) {
    ctx.strokeStyle = "#ffd277";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(...pixel(points[0]));
    ctx.lineTo(...pixel(points[1]));
    ctx.stroke();
  }
  if (monitor.classList.contains("calibrating") && index === activeLane) points.map(pixel).forEach(([px, py], i) => {
    ctx.fillStyle = "#122031";
    ctx.beginPath();
    ctx.arc(px, py, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.font = "600 12px system-ui";
    ctx.fillText(String(i + 1), px - 3, py + 4);
  });
}

function stop() {
  monitor.classList.remove("solid-overlay");
  lastContrastSample = -Infinity;
  const stoppedClient = inferenceClient;
  inferenceClient = undefined;
  cameraAtCapacity = false;
  if (stoppedClient) fetch("/live-stop", {method: "POST", keepalive: true,
    headers: {"X-Camera-Client": stoppedClient}}).catch(() => {});
  if (typeof publishCameraStopped === "function") publishCameraStopped();

  sourceAspect = 0;
  layoutWarning = "";
  if (typeof stopPairedCamera === "function") stopPairedCamera();
  clearTimeout(reconnectTimer);
  cameraState = "offline";
  byId("disconnected-frame").hidden = true;
  cameraName = "";
  clearInterval(timer);
  stream?.getTracks().forEach(track => track.stop());
  stream = undefined;
  video.srcObject = null;
  resetLanes();
  renderCoverage();
  byId("welcome").hidden = byId("start").hidden = false;
  overlay.hidden = byId("stop").hidden = true;
  byId("start").disabled = byId("welcome-start").disabled = false;
  byId("stop").disabled = true;
  byId("status").textContent = "Camera off.";
  updateStatus();
}

function layoutTotalLabel(total, counts, configured) {
  if (counts.length < configured || counts.some(result => result.state !== "estimate")) {
    return total ? `Visible lanes · at least ${total} queued` : "Visible lanes · incomplete count";
  }
  return `Visible lanes · ${total} queued`;
}

function show(state) {
  const now = performance.now();
  freshAt = lastResult = now;
  lastLatency = state.inference_ms ?? null;
  latestStates = state.lanes;
  latestPedestrians = state.pedestrians || {};
  if (state.model) byId("model-version").textContent = `Model · ${state.model}`;
  tracks = state.tracks;
  const states = state.lanes;
  const counts = Object.values(states);
  const total = counts.reduce((sum, result) => sum + (result.count ?? 0), 0);
  byId("total-queue").textContent = layoutTotalLabel(total, counts, laneLayouts().filter(lane => lane?.kind !== "pedestrian").length);
  const format = result => result?.count == null ? "Uncertain" :
    String(result.count) + (result.state === "lower_bound" ? "+" : "");
  byId("queue").textContent = format(states[laneId(activeLane)]);
  const otherQueues = byId("other-queues");
  otherQueues.replaceChildren(...lanes.flatMap((_, index) => {
    if (index === activeLane) return [];
    const row = document.createElement("li");
    row.textContent = `${laneLabel(index)} · ${format(states[laneId(index)])}`;
    return [row];
  }));
  otherQueues.hidden = !otherQueues.childElementCount;
  const groups = new Map();
  laneLayouts().forEach((lane, index) => {
    if (lane?.kind === "pedestrian") return;
    const name = lane?.approach || laneLabel(index);
    const group = groups.get(name) || {name, minimum: 0, incomplete: false, eligible: false};
    const id = laneId(index);
    const result = ready(lane) ? states[id] : undefined;
    group.minimum += result?.count ?? 0;
    group.incomplete ||= result?.state !== "estimate";
    if (result?.state === "estimate" && Number.isInteger(lane.threshold) &&
        lane.threshold > 0 && result.count >= lane.threshold) {
      if (!aboveSince.has(id)) aboveSince.set(id, now);
      group.eligible ||= now - aboveSince.get(id) >= 1500;
    } else aboveSince.delete(id);
    groups.set(name, group);
  });
  liveApproaches = [...groups.values()].map(group => ({
    ...group, priorityEligible: group.eligible && !group.incomplete,
  }));
  byId("approach-counts").textContent = liveApproaches.map(group =>
    `${group.name} · ${group.incomplete ? group.minimum ? group.minimum + "+" : "unknown" : group.minimum}`
  ).join(" / ");
  renderPriorityRecommendation();
  renderCoverage();
  recordEvidence(state);
  renderInspector();
  updateStatus();
  renderPedestrians();
  draw();
}

async function sample() {
  syncSourceGeometry();
  updateVideoContrast();
  updateStatus();
  if (freshAt && performance.now() - freshAt > freshnessLimit()) {
    freshAt = 0;
    aboveSince.clear();
    clearApproaches();
    byId("other-queues").hidden = true;
    tracks = [];
    byId("queue").textContent = "Uncertain";
    byId("total-queue").textContent = "";
    byId("priority").textContent = "Withheld · analysis result expired.";
    clearCycle();
    renderCoverage();
    renderInspector();
    draw();
  }
  if (!stream || request || !sourceAspect || layoutWarning || video.readyState < 2) return;
  const layouts = laneLayouts().filter(lane => ready(lane) && !calibrationProblem(lane)).map(({id, points, width, depth, kind}) => ({id, points, width, depth, kind}));
  if (!layouts.length) return;
  if (video.currentTime === frameTime) return;
  frameTime = video.currentTime;
  const revision = generation;
  request = new AbortController();
  const timeout = setTimeout(() => request?.abort(), 12000);
  try {
    const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
    image.width = Math.round(video.videoWidth * scale);
    image.height = Math.round(video.videoHeight * scale);
    image.getContext("2d").drawImage(video, 0, 0, image.width, image.height);
    const body = await new Promise(resolve => image.toBlob(resolve, "image/jpeg", 0.8));
    if (revision !== generation || !body) return;
    const sentAt = performance.now();
    const response = await fetch("/live-frame", {method: "POST", body, signal: request.signal,
      headers: {"X-Live-Layout": encodeURIComponent(JSON.stringify({camera: inferenceClient, session, lanes: layouts}))}});
    if (revision !== generation) return;
    cameraAtCapacity = response.status === 429;
    updateStatus();
    if (cameraAtCapacity) return;
    if (!response.ok) throw new Error("Camera analysis failed. Check the lane marks and local server.");
    const state = await response.json();
    const roundTrip = performance.now() - sentAt;
    if (revision === generation && roundTrip <= freshnessLimit()) {
      lastRoundTrip = roundTrip;
      show(state);
    }
  } catch (error) {
    if (revision === generation) {
      byId("status").textContent = error.name === "AbortError" ? "Camera analysis timed out." : error.message;
    }
  } finally {
    clearTimeout(timeout);
    request = undefined;
  }
}

const cameraDevice = byId("camera-device");

async function refreshCameras(preferred = cameraDevice.value) {
  const status = byId("camera-source-status");
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cameras = devices.filter(device => device.kind === "videoinput" && device.deviceId);
    cameraDevice.replaceChildren(new Option("Default camera", ""), ...cameras.map(
      (device, index) => new Option(device.label || `Camera ${index + 1}`, device.deviceId)
    ));
    if (cameras.some(device => device.deviceId === preferred)) cameraDevice.value = preferred;
    status.textContent = cameras.length
      ? `${cameras.length} camera inputs available. Switching loads the selected camera’s saved layout, when available.`
      : "Start a camera and grant permission to list available inputs.";
  } catch {
    status.textContent = "Camera inputs could not be listed in this browser.";
  }
}

function attachCamera(input, key, name, reconnect) {
  inferenceClient = crypto.randomUUID();
  stream = input;
  session = crypto.randomUUID();
  video.srcObject = stream;
  cameraKey = key;
  cameraName = name;
  cameraState = "live";
  sourceAspect = 0;
  layoutWarning = "";
  resetLanes();
  stream.getVideoTracks()[0].addEventListener("ended", () => {
    const frozen = byId("disconnected-frame");
    if (video.readyState >= 2) {
      frozen.width = video.videoWidth;
      frozen.height = video.videoHeight;
      frozen.getContext("2d").drawImage(video, 0, 0);
    } else frozen.width = 0;
    stop();
    frozen.hidden = !frozen.width;
    byId("welcome").hidden = !!frozen.width;
    cameraState = "disconnected";
    byId("status").textContent = "Camera disconnected · Reconnecting";
    byId("view-error").textContent = "Camera disconnected · Reconnecting";
    byId("view-error").hidden = false;
    updateStatus();
    if (reconnect) reconnectTimer = setTimeout(reconnect, 1200);
  }, {once: true});
  byId("disconnected-frame").hidden = true;
  byId("welcome").hidden = byId("start").hidden = true;
  overlay.hidden = byId("stop").hidden = false;
  byId("stop").disabled = false;
  refreshCalibration();
  renderCoverage();
  draw();
  byId("status").textContent = "Camera on · open Calibrate to mark a lane.";
  timer = setInterval(sample, 150);
  updateStatus();
  byId("view-error").hidden = true;
}

async function startCamera() {
  if (stream || starting) return;
  stopPairedCamera();
  starting = true;
  byId("start").disabled = byId("welcome-start").disabled = byId("use-camera").disabled = true;
  cameraState = "connecting";
  updateStatus();
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera access requires localhost or trusted HTTPS.");
    const selected = cameraDevice.value;
    const constraints = selected ? {deviceId: {exact: selected}} : {facingMode: {ideal: "environment"}};
    stream = await navigator.mediaDevices.getUserMedia({video: constraints, audio: false});
    const track = stream.getVideoTracks()[0];
    attachCamera(stream, track.getSettings().deviceId || selected || "default",
      track.label || cameraDevice.selectedOptions[0]?.textContent || "Camera", startCamera);
    await refreshCameras(track.getSettings().deviceId || selected);
  } catch (error) {
    stop();
    const message = error.name === "NotAllowedError"
      ? "Camera access is off. Enable it in browser settings, then retry." : error.message;
    byId("status").textContent = message;
    byId("view-error").textContent = message;
    byId("view-error").hidden = false;
  } finally {
    starting = false;
    byId("use-camera").disabled = false;
  }
}
byId("start").addEventListener("click", startCamera);
byId("refresh-cameras").addEventListener("click", () => refreshCameras());
byId("use-camera").addEventListener("click", () => {
  if (starting) return;
  if (stream) stop();
  startCamera();
});
navigator.mediaDevices?.addEventListener("devicechange", () => refreshCameras());
byId("stop").addEventListener("click", () => {
  if (stream && confirm("Stop monitoring this camera?")) stop();
});
byId("reset").addEventListener("click", () => { points.length = 0; invalidate(); });
for (const id of ["width", "depth", "threshold", "approach", "lane-name", "zone-kind"]) byId(id).addEventListener("input", invalidate);
video.addEventListener("resize", () => {
  syncSourceGeometry();
  updateStatus();
  draw();
});
function setDrawer(id) {
  byId("lane-menu").hidden = true;
  for (const [button, panel] of [["freshness", "performance-settings"], ["calibrate", "setup"], ["display", "view-settings"], ["source", "camera-settings"], ["phases", "phase-settings"], ["pair", "pair-settings"], ["settings", "monitor-settings"], ["review", "review-settings"]]) {
    byId(panel).hidden = id !== panel;
    byId(button).setAttribute("aria-expanded", String(id === panel));
  }
  byId("lane-inspector").hidden = id !== "lane-inspector";
  if (id !== "review-settings" && replayFrame) seekFrame(null);
  refreshCalibration();
  draw();
}

function placePoint(u, v) {
  if (!stream || byId("setup").hidden || points.length === 4 || !video.videoWidth) return;
  if (u < 0 || u > 1 || v < 0 || v > 1) return;
  points.push([u, v]);
  redoPoints.length = 0;
  invalidate();
  if (points.length === 4 && document.activeElement === overlay) byId("width").focus();
}

byId("freshness").addEventListener("click", () => setDrawer(byId("performance-settings").hidden ? "performance-settings" : null));
byId("welcome-start").addEventListener("click", () => byId("start").click());
byId("phases").addEventListener("click", () => setDrawer(byId("phase-settings").hidden ? "phase-settings" : null));
for (const id of ["walk-call", "walk-length"]) byId(id).addEventListener("input", clearCycle);
byId("build-cycle").addEventListener("click", () => {
  clearCycle();
  const status = byId("cycle-status");
  const requested = walkRequested();
  const approaches = approachesAcrossViews();
  const metres = byId("walk-length").valueAsNumber;
  if (requested && !(metres >= 1 && metres <= 100)) {
    status.textContent = "Enter a crossing length from 1 to 100 metres.";
    return;
  }
  if (!approaches.length && !requested) {
    status.textContent = "Wait for a fresh result from a calibrated camera.";
    return;
  }
  const crossings = requested ? [{name: "Pedestrian crossing", walk: 7, clearance: Math.ceil(metres)}] : [];
  const timeline = planIntersection(approaches, crossings);
  status.textContent = "Simulation snapshot · one vehicle approach at a time.";
  byId("cycle-list").replaceChildren(...timeline.map(phase => {
    const row = document.createElement("li");
    row.textContent = `${phase.start} s · ${phase.label} · ${phase.reason} (${phase.seconds} s)`;
    return row;
  }));
});
byId("source").addEventListener("click", () => {
  const open = byId("camera-settings").hidden;
  setDrawer(open ? "camera-settings" : null);
  if (open) refreshCameras();
});
byId("calibrate").addEventListener("click", () => setDrawer(byId("setup").hidden ? "setup" : null));
byId("display").addEventListener("click", () => setDrawer(byId("view-settings").hidden ? "view-settings" : null));
byId("lane-select").addEventListener("change", event => {
  lanes[activeLane] = currentLane();
  loadLane(Number(event.target.value));
});
byId("add-lane").addEventListener("click", () => {
  lanes[activeLane] = currentLane();
  lanes.push(null);
  loadLane(lanes.length - 1);
});
byId("remove-lane").addEventListener("click", () => {
  lanes.splice(activeLane, 1);
  loadLane(Math.min(activeLane, lanes.length - 1));
  session = crypto.randomUUID();
});
byId("done").addEventListener("click", () => {
  if (!laneLayouts().every(ready) || !stream || !sourceAspect) {
    byId("layout-feedback").textContent = "Mark four points and enter dimensions for every lane before saving.";
    return;
  }
  for (const [index, lane] of laneLayouts().entries()) {
    const problem = calibrationProblem(lane);
    if (problem) { byId("layout-feedback").textContent = laneLabel(index) + " · " + problem; return; }
  }
  try { saveLayout(); }
  catch { byId("layout-feedback").textContent = "Browser storage is unavailable."; return; }
  layoutWarning = "";
  session = crypto.randomUUID();
  invalidate();
  setDrawer(null);
  byId("calibrate").focus();
});
byId("undo").addEventListener("click", () => { redoPoints.push(points.pop()); invalidate(); });
byId("redo").addEventListener("click", () => { points.push(redoPoints.pop()); invalidate(); });
byId("cancel-layout").addEventListener("click", () => { restoreLayout(); setDrawer(null); });
for (const id of ["show-tracks", "show-lane", "show-ids", "show-stop", "show-tail", "show-labels"]) byId(id).addEventListener("change", draw);
byId("show-queue").addEventListener("change", event => { byId("queue-panel").hidden = !event.target.checked; });

let loupePoint = null;
let markingPointer = null;
overlay.addEventListener("pointerdown", event => {
  if (event.button !== 0 || points.length === 4) return;
  markingPointer = event.pointerId;
  overlay.setPointerCapture(event.pointerId);
  loupePoint = [event.offsetX, event.offsetY];
  draw();
});
overlay.addEventListener("pointermove", event => {
  if (event.pointerId !== markingPointer) return;
  loupePoint = [event.offsetX, event.offsetY];
  draw();
});
overlay.addEventListener("pointerup", event => {
  if (event.pointerId !== markingPointer) return;
  markingPointer = loupePoint = null;
  const {w, h, x, y} = view();
  if (w && h) placePoint((event.offsetX - x) / w, (event.offsetY - y) / h);
  draw();
});
overlay.addEventListener("pointercancel", () => {
  markingPointer = loupePoint = null;
  draw();
});
overlay.addEventListener("focus", draw);
overlay.addEventListener("blur", draw);
overlay.addEventListener("keydown", event => {
  const direction = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]}[event.key];
  if (direction) {
    event.preventDefault();
    marker = marker.map((value, i) => Math.max(0, Math.min(1, value + direction[i] * (event.shiftKey ? .05 : .005))));
    draw();
  } else if (event.key === "Enter") {
    event.preventDefault();
    placePoint(...marker);
  }
});

const fullscreen = byId("fullscreen");

fullscreen.addEventListener("click", async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (document.fullscreenEnabled) await monitor.requestFullscreen();
    else setFocusView(true);
    byId("view-error").hidden = true;
  } catch {
    byId("view-error").textContent = "Fullscreen is unavailable in this browser window.";
    byId("view-error").hidden = false;
  }
});
document.addEventListener("fullscreenchange", () => {
  fullscreen.textContent = document.fullscreenElement ? "Exit fullscreen" : "Fullscreen";
  setFocusView(!!document.fullscreenElement);
  draw();
});
window.addEventListener("resize", draw);
window.addEventListener("pagehide", stop);
refreshCalibration();

const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
for (const control of document.querySelectorAll(".controls > button, .controls > a, #welcome-start")) {
  let animation, pointer;
  function reflect(event) {
    const bounds = control.getBoundingClientRect();
    control.style.setProperty("--touch-x", `${100 * (event.clientX - bounds.left) / bounds.width}%`);
    control.style.setProperty("--touch-y", `${100 * (event.clientY - bounds.top) / bounds.height}%`);
  }
  function press() {
    if (reduceMotion.matches || control.disabled) return;
    animation?.cancel();
    control.dataset.glassPressed = "";
    animation = control.animate([
      {transform: "scale(1)"},
      {transform: "scale(1.06, .94)"},
      {transform: "scale(1.025, .97)"},
    ], {duration: 170, easing: "ease-out", fill: "forwards"});
  }
  function release() {
    if (!control.hasAttribute("data-glass-pressed")) return;
    const shape = getComputedStyle(control).transform;
    delete control.dataset.glassPressed;
    animation?.cancel();
    if (reduceMotion.matches) return;
    animation = control.animate([
      {transform: shape},
      {transform: "scale(.98, 1.055)", offset: .28},
      {transform: "scale(1.014, .985)", offset: .61},
      {transform: "scale(1)"},
    ], {duration: 420, easing: "ease-out"});
  }
  control.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    pointer = event.pointerId;
    reflect(event);
    press();
  });
  control.addEventListener("pointermove", event => {
    if (pointer === event.pointerId) reflect(event);
  });
  for (const type of ["pointerup", "pointercancel", "pointerleave"]) {
    control.addEventListener(type, event => {
      if (pointer !== event.pointerId) return;
      pointer = undefined;
      release();
    });
  }
  for (const [type, action] of [["keydown", press], ["keyup", release]]) {
    control.addEventListener(type, event => {
      if (event.repeat || !["Enter", " "].includes(event.key)) return;
      control.style.removeProperty("--touch-x");
      control.style.removeProperty("--touch-y");
      action();
    });
  }
  control.addEventListener("blur", release);
}
