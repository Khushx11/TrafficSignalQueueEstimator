"use strict";

const byId = id => document.getElementById(id);
const video = byId("camera");
const overlay = byId("overlay");
const image = document.createElement("canvas");
const points = [];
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
  byId("undo").disabled = byId("reset").disabled = points.length === 0;
  const marking = !!stream && !byId("setup").hidden && points.length < 4;
  monitor.classList.toggle("calibrating", !!stream && !byId("setup").hidden);
  overlay.tabIndex = marking ? 0 : -1;
}
let stream, session, timer, request, starting = false;
let frameTime = -1;
let tracks = [], freshAt = 0, aboveSince = 0, generation = 0;

function invalidate() {
  refreshCalibration();
  generation++;
  request?.abort();
  tracks = [];
  frameTime = -1;
  freshAt = aboveSince = 0;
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
  if (!points.length || (!byId("show-lane").checked && byId("setup").hidden)) return;
  points.forEach(([u, v]) => {
    ctx.beginPath();
    ctx.arc(x + u * w, y + v * h, 4, 0, 2 * Math.PI);
    ctx.fillStyle = "#8ce5ca";
    ctx.fill();
  });
  ctx.beginPath();
  points.forEach(([u, v], i) => i ? ctx.lineTo(x + u*w, y + v*h) : ctx.moveTo(x + u*w, y + v*h));
  if (points.length === 4) ctx.closePath();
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
  points.length = 0;
  invalidate();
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
  const threshold = byId("threshold").valueAsNumber;
  byId("queue").textContent = state.count === null ? "Uncertain" :
    String(state.count) + (state.state === "lower_bound" ? "+" : "");
  const exceeds = state.state === "estimate" && Number.isInteger(threshold) && threshold > 0 && state.count >= threshold;
  aboveSince = exceeds ? aboveSince || now : 0;
  byId("priority").textContent = aboveSince && now - aboveSince >= 1500
    ? "Simulation only · recommend this approach next."
    : "Simulation only · no priority recommendation.";
  byId("status").textContent = "Live · " + tracks.length + " vehicle tracks in the marked lane";
  draw();
}

async function sample() {
  if (freshAt && performance.now() - freshAt > 2500) {
    freshAt = aboveSince = 0;
    tracks = [];
    byId("queue").textContent = "Uncertain";
    byId("priority").textContent = "Simulation only · camera result expired.";
    draw();
  }
  if (!stream || request || points.length !== 4 || video.readyState < 2) return;
  const width = byId("width").valueAsNumber;
  const depth = byId("depth").valueAsNumber;
  if (!(width >= 1 && width <= 15 && depth >= 5 && depth <= 150)) {
    byId("status").textContent = "Enter the measured lane width and visible depth.";
    return;
  }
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
      headers: {"X-Live-Layout": encodeURIComponent(JSON.stringify({session, points, width, depth}))}});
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
for (const id of ["width", "depth", "threshold"]) byId(id).addEventListener("input", invalidate);
video.addEventListener("resize", () => { points.length = 0; invalidate(); });
function setDrawer(id) {
  for (const [button, panel] of [["calibrate", "setup"], ["display", "view-settings"], ["source", "camera-settings"]]) {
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
byId("source").addEventListener("click", () => {
  const open = byId("camera-settings").hidden;
  setDrawer(open ? "camera-settings" : null);
  if (open) refreshCameras();
});
byId("calibrate").addEventListener("click", () => setDrawer(byId("setup").hidden ? "setup" : null));
byId("display").addEventListener("click", () => setDrawer(byId("view-settings").hidden ? "view-settings" : null));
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
