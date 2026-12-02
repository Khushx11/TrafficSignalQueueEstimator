"use strict";

const byId = id => document.getElementById(id);
const video = byId("camera");
const overlay = byId("overlay");
const image = document.createElement("canvas");
const points = [];
const lanes = [null];
let activeLane = 0;
const laneId = index => `lane-${index + 1}`;
const laneLabel = index => `Lane ${index + 1}`;

function currentLane() {
  return {id: laneId(activeLane), points: [...points],
    width: byId("width").valueAsNumber, depth: byId("depth").valueAsNumber,
    threshold: byId("threshold").valueAsNumber, approach: byId("approach").value};
}

function ready(lane) {
  return !!lane && lane.points.length === 4 && lane.width >= 1 && lane.width <= 15 &&
    lane.depth >= 5 && lane.depth <= 150;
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
  byId("approach").value = lane?.approach || "";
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
  freshAt = 0;
  aboveSince.clear();
  clearApproaches();
  clearCycle();
  byId("other-queues").hidden = true;
  byId("queue").textContent = "Uncertain";
  byId("priority").textContent = "Simulation only · awaiting evidence.";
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
  if (byId("show-tracks").checked) for (const {box: [l, t, r, b]} of tracks) ctx.strokeRect(x + l*w, y + t*h, (r-l)*w, (b-t)*h);
  if (document.activeElement === overlay && w && h) {
    const mx = x + marker[0] * w, my = y + marker[1] * h;
    ctx.beginPath();
    ctx.moveTo(mx - 8, my);
    ctx.lineTo(mx + 8, my);
    ctx.moveTo(mx, my - 8);
    ctx.lineTo(mx, my + 8);
    ctx.stroke();
  }
  if (!byId("show-lane").checked && byId("setup").hidden) return;
  laneLayouts().forEach((lane, index) => {
    if (lane?.points.length) drawLane(ctx, lane.points, {w, h, x, y}, index);
  });
}

function drawLane(ctx, points, {w, h, x, y}, index) {
  ctx.strokeStyle = "#7eedcb";
  ctx.lineWidth = index === activeLane ? 2 : 1;
  points.forEach(([u, v]) => {
    ctx.beginPath();
    ctx.arc(x + u * w, y + v * h, 4, 0, 2 * Math.PI);
    ctx.fillStyle = "#8ce5ca";
    ctx.fill();
  });
  ctx.beginPath();
  points.forEach(([u, v], i) => i ? ctx.lineTo(x + u*w, y + v*h) : ctx.moveTo(x + u*w, y + v*h));
  if (points.length === 4) {
    ctx.closePath();
    const [u, v] = points.reduce(([a, b], [px, py]) => [a + px / 4, b + py / 4], [0, 0]);
    ctx.font = "600 14px system-ui";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#0b1117";
    ctx.strokeText(laneLabel(index), x + u*w, y + v*h);
    ctx.fillText(laneLabel(index), x + u*w, y + v*h);
    ctx.strokeStyle = "#7eedcb";
  }
  ctx.stroke();
  if (points.length > 1) {
    ctx.strokeStyle = "#ffd277";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(x + points[0][0]*w, y + points[0][1]*h);
    ctx.lineTo(x + points[1][0]*w, y + points[1][1]*h);
    ctx.stroke();
  }
}

function stop() {
  clearInterval(timer);
  stream?.getTracks().forEach(track => track.stop());
  stream = undefined;
  video.srcObject = null;
  resetLanes();
  byId("welcome").hidden = byId("start").hidden = false;
  overlay.hidden = byId("stop").hidden = true;
  byId("start").disabled = byId("welcome-start").disabled = false;
  byId("stop").disabled = true;
  byId("status").textContent = "Camera off.";
}

function show(state) {
  const now = performance.now();
  freshAt = now;
  tracks = state.tracks;
  const states = state.lanes;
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
  const candidate = liveApproaches.filter(group => group.priorityEligible)
    .sort((a, b) => b.minimum - a.minimum)[0];
  byId("priority").textContent = candidate
    ? `Simulation only · recommend ${candidate.name} next.`
    : "Simulation only · no priority recommendation.";
  byId("status").textContent = `Live · ${tracks.length} vehicle tracks in marked lanes`;
  draw();
}

async function sample() {
  if (freshAt && performance.now() - freshAt > 2500) {
    freshAt = 0;
    aboveSince.clear();
    clearApproaches();
    byId("other-queues").hidden = true;
    tracks = [];
    byId("queue").textContent = "Uncertain";
    byId("priority").textContent = "Simulation only · camera result expired.";
    draw();
  }
  if (!stream || request || video.readyState < 2) return;
  const layouts = laneLayouts().filter(ready).map(({id, points, width, depth}) => ({id, points, width, depth}));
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
    const response = await fetch("/live-frame", {method: "POST", body, signal: request.signal,
      headers: {"X-Live-Layout": encodeURIComponent(JSON.stringify({session, lanes: layouts}))}});
    if (!response.ok) throw new Error("Camera analysis failed. Check the lane marks and local server.");
    const state = await response.json();
    if (revision === generation) show(state);
  } catch (error) {
    if (revision === generation) {
      invalidate();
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
      ? `${cameras.length} camera inputs available. Switching clears the current lane marks.`
      : "Start a camera and grant permission to list available inputs.";
  } catch {
    status.textContent = "Camera inputs could not be listed in this browser.";
  }
}

async function startCamera() {
  if (stream || starting) return;
  starting = true;
  byId("start").disabled = byId("welcome-start").disabled = byId("use-camera").disabled = true;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera access requires localhost or trusted HTTPS.");
    const selected = cameraDevice.value;
    const constraints = selected ? {deviceId: {exact: selected}} : {facingMode: {ideal: "environment"}};
    stream = await navigator.mediaDevices.getUserMedia({video: constraints, audio: false});
    session = crypto.randomUUID();
    video.srcObject = stream;
    stream.getVideoTracks().forEach(track => track.addEventListener("ended", stop, {once: true}));
    byId("welcome").hidden = byId("start").hidden = true;
    overlay.hidden = byId("stop").hidden = false;
    byId("stop").disabled = false;
    refreshCalibration();
    draw();
    byId("status").textContent = "Camera on · open Calibrate to mark a lane.";
    timer = setInterval(sample, 300);
    const track = stream.getVideoTracks()[0];
    await refreshCameras(track.getSettings().deviceId || selected);
  } catch (error) {
    stop();
    byId("status").textContent = error.message;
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
byId("stop").addEventListener("click", stop);
byId("reset").addEventListener("click", () => { points.length = 0; invalidate(); });
for (const id of ["width", "depth", "threshold", "approach"]) byId(id).addEventListener("input", invalidate);
video.addEventListener("resize", resetLanes);
function setDrawer(id) {
  for (const [button, panel] of [["calibrate", "setup"], ["display", "view-settings"], ["source", "camera-settings"], ["phases", "phase-settings"]]) {
    byId(panel).hidden = id !== panel;
    byId(button).setAttribute("aria-expanded", String(id === panel));
  }
  refreshCalibration();
  draw();
}

function placePoint(u, v) {
  if (!stream || byId("setup").hidden || points.length === 4 || !video.videoWidth) return;
  if (u < 0 || u > 1 || v < 0 || v > 1) return;
  points.push([u, v]);
  invalidate();
  if (points.length === 4 && document.activeElement === overlay) byId("width").focus();
}

byId("welcome-start").addEventListener("click", () => byId("start").click());
byId("phases").addEventListener("click", () => setDrawer(byId("phase-settings").hidden ? "phase-settings" : null));
for (const id of ["walk-call", "walk-length"]) byId(id).addEventListener("input", clearCycle);
byId("build-cycle").addEventListener("click", () => {
  clearCycle();
  const status = byId("cycle-status");
  const requested = byId("walk-call").checked;
  const metres = byId("walk-length").valueAsNumber;
  if (requested && !(metres >= 1 && metres <= 100)) {
    status.textContent = "Enter a crossing length from 1 to 100 metres.";
    return;
  }
  if (!liveApproaches.length || performance.now() - freshAt > 2500) {
    status.textContent = "Wait for a fresh result from a calibrated camera.";
    return;
  }
  const crossings = requested ? [{name: "Pedestrian crossing", walk: 7, clearance: Math.ceil(metres)}] : [];
  const timeline = planIntersection(liveApproaches, crossings);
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
  setDrawer(null);
  byId("calibrate").focus();
});
byId("undo").addEventListener("click", () => { points.pop(); invalidate(); });
for (const id of ["show-tracks", "show-lane"]) byId(id).addEventListener("change", draw);
byId("show-queue").addEventListener("change", event => { byId("queue-panel").hidden = !event.target.checked; });

overlay.addEventListener("click", event => {
  const {w, h, x, y} = view();
  if (w && h) placePoint((event.offsetX - x) / w, (event.offsetY - y) / h);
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
fullscreen.hidden = !document.fullscreenEnabled;
fullscreen.addEventListener("click", async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await monitor.requestFullscreen();
    byId("view-error").hidden = true;
  } catch {
    byId("view-error").textContent = "Fullscreen is unavailable in this browser window.";
    byId("view-error").hidden = false;
  }
});
document.addEventListener("fullscreenchange", () => {
  fullscreen.textContent = document.fullscreenElement ? "Exit fullscreen" : "Fullscreen";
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
