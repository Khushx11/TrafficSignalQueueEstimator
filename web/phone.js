"use strict";

const form = document.getElementById("phone-form");
const field = document.getElementById("phone-code");
const status = document.getElementById("phone-status");
const video = document.getElementById("phone-video");
const disconnect = document.getElementById("phone-stop");
const submit = form.querySelector("[type=submit]");
let invite = "";
function readInvitation() {
  if (!location.hash) return;
  const [linkToken, linkCode] = location.hash.slice(1).split(".");
  invite = linkToken;
  if (/^[0-9]{6}$/.test(linkCode)) field.value = linkCode;
  history.replaceState(null, "", location.pathname);
}
readInvitation();
window.addEventListener("hashchange", readInvitation);
let device = crypto.randomUUID();
try {
  device = localStorage.getItem("traffic-phone-id") || device;
  localStorage.setItem("traffic-phone-id", device);
} catch { /* Private browsing can limit persistent camera identity. */ }
const image = document.createElement("canvas");
let stream, token, timer, request, frameTime = -1;

function stop(message) {
  clearTimeout(timer);
  request?.abort();
  stream?.getTracks().forEach(track => track.stop());
  stream = undefined;
  frameTime = -1;
  video.srcObject = null;
  if (token) fetch("/disconnect", {method: "POST", headers: {Authorization: "Bearer " + token}, keepalive: true}).catch(() => {});
  token = undefined;
  submit.disabled = false;
  disconnect.hidden = true;
  status.textContent = message;
}

async function sendFrame() {
  if (!stream) return;
  if (video.readyState < 2 || video.currentTime === frameTime || document.hidden) {
    timer = setTimeout(sendFrame, 150);
    return;
  }
  frameTime = video.currentTime;
  const frameStarted = performance.now();
  const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
  image.width = Math.round(video.videoWidth * scale);
  image.height = Math.round(video.videoHeight * scale);
  image.getContext("2d").drawImage(video, 0, 0, image.width, image.height);
  const frame = await new Promise(resolve => image.toBlob(resolve, "image/jpeg", .76));
  if (!stream) return;
  request = new AbortController();
  const deadline = setTimeout(() => request?.abort(), 4000);
  try {
    const response = await fetch("/frame", {method: "POST", body: frame, signal: request.signal,
      headers: {Authorization: "Bearer " + token}});
    if (!response.ok) throw new Error("Pairing ended. Create a new code on the Mac.");
    if (stream) timer = setTimeout(sendFrame, Math.max(0, 100 - (performance.now() - frameStarted)));
  } catch (error) {
    if (stream) stop(error.name === "AbortError" ? "The connection timed out." : error.message);
  } finally {
    clearTimeout(deadline);
    request = undefined;
  }
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  submit.disabled = true;
  try {
    stream = await navigator.mediaDevices.getUserMedia({video: {facingMode: {ideal: "environment"}}, audio: false});
    const response = await fetch("/claim", {method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({code: field.value, invitation: invite || "", device})});
    if (!response.ok) throw new Error("Code invalid, expired or already used.");
    ({token} = await response.json());
    video.srcObject = stream;
    stream.getVideoTracks()[0].addEventListener("ended", () => stop("Camera disconnected."), {once: true});
    disconnect.hidden = false;
    status.textContent = "Phone camera connected · keep this page open.";
    sendFrame();
  } catch (error) { stop(error.name === "NotAllowedError" ? "Allow camera access and try again." : error.message); }
});
disconnect.addEventListener("click", () => stop("Disconnected."));
window.addEventListener("pagehide", () => stop("Disconnected."));
