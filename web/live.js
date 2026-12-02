"use strict";

const byId = id => document.getElementById(id);
const video = byId("camera");
const overlay = byId("overlay");
const image = document.createElement("canvas");
const points = [];
let stream, session, timer, request, starting = false;
let frameTime = -1;
let tracks = [], freshAt = 0, aboveSince = 0, generation = 0;

function invalidate() {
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
  const scale = Math.min(overlay.width / video.videoWidth, overlay.height / video.videoHeight);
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
  for (const {box: [l, t, r, b]} of tracks) ctx.strokeRect(x + l*w, y + t*h, (r-l)*w, (b-t)*h);
  if (!points.length) return;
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
  byId("start").disabled = false;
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

byId("start").addEventListener("click", async () => {
  if (stream || starting) return;
  starting = true;
  byId("start").disabled = true;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera access requires localhost or trusted HTTPS.");
    stream = await navigator.mediaDevices.getUserMedia({video: {facingMode: {ideal: "environment"}}, audio: false});
    session = crypto.randomUUID();
    video.srcObject = stream;
    stream.getVideoTracks().forEach(track => track.addEventListener("ended", stop, {once: true}));
    byId("stop").disabled = false;
    byId("status").textContent = "Camera on. Mark the stop line and lane corners.";
    timer = setInterval(sample, 300);
  } catch (error) {
    stop();
    byId("status").textContent = error.message;
  } finally {
    starting = false;
  }
});
byId("stop").addEventListener("click", stop);
byId("reset").addEventListener("click", () => { points.length = 0; invalidate(); });
for (const id of ["width", "depth", "threshold"]) byId(id).addEventListener("input", invalidate);
video.addEventListener("resize", () => { points.length = 0; invalidate(); });
overlay.addEventListener("click", event => {
  if (!stream || points.length === 4 || !video.videoWidth) return;
  const {w, h, x, y} = view();
  const u = (event.offsetX - x) / w, v = (event.offsetY - y) / h;
  if (u >= 0 && u <= 1 && v >= 0 && v <= 1) points.push([u, v]);
  invalidate();
});
window.addEventListener("resize", draw);
window.addEventListener("pagehide", stop);
