"use strict";

let pairGeneration = 0, pairTimer, pairRequest, pairing = false;
const pairedCanvas = document.createElement("canvas");
let pairedSequence = 0, pairedSlot = "";

function stopPairedCamera() {
  if (!pairing) return;
  pairing = false;
  pairGeneration++;
  clearTimeout(pairTimer);
  pairRequest?.abort();
  if (pairedSlot) fetch("/pair-stop", {method: "POST", keepalive: true,
    headers: {"X-Pairing-Slot": pairedSlot}}).catch(() => {});
  pairedSlot = "";
  byId("pair-invite").hidden = byId("pair-stop").hidden = true;
  byId("pair-start").disabled = false;
  byId("pair-status").textContent = "Phone disconnected.";
}

async function receivePhone(generation) {
  if (generation !== pairGeneration) return;
  pairRequest = new AbortController();
  const deadline = setTimeout(() => pairRequest?.abort(), 4000);
  try {
    const response = await fetch("/pair-latest", {method: "POST", signal: pairRequest.signal,
      headers: {"X-Pairing-Slot": pairedSlot, "X-Last-Frame-Sequence": String(pairedSequence)}});
    if (!response.ok) throw new Error("Phone connection unavailable.");
    const state = response.headers.get("X-Pairing-Status");
    if (state === "expired" || state === "disconnected") throw new Error("Pairing ended. Create a new code to reconnect.");
    const sequence = Number(response.headers.get("X-Frame-Sequence"));
    if (state === "connected" && sequence !== pairedSequence) {
      const bitmap = await createImageBitmap(await response.blob());
      try {
        if (generation !== pairGeneration) return;
        pairedSequence = sequence;
        if (pairedCanvas.width !== bitmap.width || pairedCanvas.height !== bitmap.height) {
          pairedCanvas.width = bitmap.width;
          pairedCanvas.height = bitmap.height;
        }
        pairedCanvas.getContext("2d").drawImage(bitmap, 0, 0);
        if (!stream) {
          const input = pairedCanvas.captureStream(0);
          const track = input.getVideoTracks()[0];
          attachCamera(input, "paired-phone:" + response.headers.get("X-Phone-Device"), "Paired phone", null);
          track.requestFrame();
        } else stream.getVideoTracks()[0].requestFrame();
        byId("pair-invite").hidden = true;
        byId("pair-status").textContent = "Phone camera connected.";
      } finally { bitmap.close(); }
    } else if (generation === pairGeneration && state === "waiting" && stream) {
      byId("pair-status").textContent = "Phone connected · waiting for frames.";
    }
    if (generation === pairGeneration) pairTimer = setTimeout(() => receivePhone(generation), state === "connected" ? 60 : 120);
  } catch (error) {
    if (generation !== pairGeneration) return;
    stop();
    byId("pair-status").textContent = error.name === "AbortError" ? "Phone connection timed out." : error.message;
  } finally {
    clearTimeout(deadline);
    pairRequest = undefined;
  }
}

byId("pair-start").addEventListener("click", async () => {
  if (starting) { byId("pair-status").textContent = "Wait for the current camera to finish starting."; return; }
  if (stream) stop();
  byId("pair-start").disabled = true;
  const generation = ++pairGeneration;
  pairing = true;
  try {
    const response = await fetch("/pair-start", {method: "POST"});
    if (!response.ok) throw new Error("Private HTTPS phone pairing is disabled. Continuity Camera is available under Source on Mac.");
    const invite = await response.json();
    if (generation !== pairGeneration) return;
    pairedSlot = invite.slot;
    pairedSequence = 0;
    byId("pair-qr").src = invite.qr;
    byId("pair-code").textContent = invite.code;
    byId("pair-url").href = invite.manual_url;
    byId("pair-url").textContent = invite.manual_url;
    byId("pair-invite").hidden = byId("pair-stop").hidden = false;
    byId("pair-status").textContent = "Waiting for phone · code expires in two minutes.";
    receivePhone(generation);
  } catch (error) {
    if (generation !== pairGeneration) return;
    pairing = false;
    byId("pair-start").disabled = false;
    byId("pair-status").textContent = error.message;
  }
});
byId("pair-stop").addEventListener("click", () => { if (pairing) stop(); });
