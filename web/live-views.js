"use strict";

const sharedViews = typeof BroadcastChannel === "function" ? new BroadcastChannel("traffic-live-views-v1") : null;
const peers = new Map();
const preview = document.createElement("canvas");

function localFresh() {
  return freshAt && performance.now() - freshAt <= freshnessLimit();
}

function waitingHere() {
  return !!localFresh() && Object.values(latestPedestrians).some(item => item.state === "waiting");
}

function waitingAcrossViews() {
  return waitingHere() || [...peers.values()].some(peer => Date.now() - peer.timestamp <= 2500 && peer.waiting);
}

function approachesAcrossViews() {
  const groups = new Map();
  const sources = [localFresh() ? liveApproaches : [],
    ...[...peers.values()].filter(peer => Date.now() - peer.timestamp <= 2500).map(peer => peer.approaches)];
  for (const [index, source] of sources.entries()) for (const group of source) {
    if (index && !["North", "East", "South", "West"].includes(group.name)) continue;
    if (groups.has(group.name)) groups.set(group.name, {name: group.name, minimum: 0, priorityEligible: false, incomplete: true, overlapping: true});
    else groups.set(group.name, group);
  }
  return [...groups.values()];
}

function renderPedestrians() {
  byId("pedestrian-evidence").textContent = waitingAcrossViews() ? "Automatic pedestrian call · waiting track detected." :
    Object.values(latestPedestrians).some(item => item.state === "unsupported") ? "This checkpoint has no person class." :
    Object.keys(latestPedestrians).length ? "No confirmed pedestrian call." : "Add a pedestrian waiting zone in calibration.";
}

function renderCameraViews() {
  const root = byId("camera-views");
  const groups = approachesAcrossViews();
  if (groups.some(group => group.overlapping) && byId("priority").textContent.startsWith("Simulation only · recommend")) {
    const recommendation = groups.filter(group => group.priorityEligible).sort((a, b) => b.minimum - a.minimum)[0];
    byId("priority").textContent = recommendation ? `Simulation only · recommend ${recommendation.name} next.` :
      "Withheld · overlapping approach assignments.";
  }
  if (byId("phase-settings").hidden) return;
  renderCoverage();
  const overlap = groups.filter(group => group.overlapping).map(group => group.name);
  root.replaceChildren();
  for (const peer of peers.values()) {
    const figure = document.createElement("figure");
    const photo = document.createElement("img");
    photo.src = peer.preview;
    photo.alt = "Remote camera view";
    const caption = document.createElement("figcaption");
    const names = peer.approaches.map(group => group.name).join(", ");
    caption.textContent = peer.name + (names ? " · " + names : "");
    figure.append(photo, caption);
    root.append(figure);
  }
  if (overlap.length) {
    const warning = document.createElement("p");
    warning.textContent = "Priority withheld for overlapping camera assignments: " + overlap.join(", ");
    root.append(warning);
  }
  if (peers.size) byId("approach-counts").textContent = groups.map(group =>
    `${group.name} · ${group.incomplete ? group.minimum ? group.minimum + "+" : "unknown" : group.minimum}`
  ).join(" / ");
}

sharedViews?.addEventListener("message", ({data}) => {
  if (!data || data.id === cameraClient || typeof data.id !== "string") return;
  if (data.closed || data.device === cameraKey) peers.delete(data.id);
  else if (Array.isArray(data.approaches)) peers.set(data.id, data);
  renderCameraViews();
  renderPedestrians();
});

setInterval(() => {
  const timestamp = Date.now();
  for (const [id, peer] of peers) if (timestamp - peer.timestamp > 2500) peers.delete(id);
  renderCameraViews();
  renderPedestrians();
  if (!sharedViews || !stream || video.readyState < 2) return;
  preview.width = 320;
  preview.height = Math.round(video.videoHeight * 320 / video.videoWidth);
  preview.getContext("2d").drawImage(video, 0, 0, preview.width, preview.height);
  sharedViews.postMessage({id: cameraClient, device: cameraKey, name: cameraName, timestamp,
    preview: preview.toDataURL("image/jpeg", .55),
    approaches: localFresh() ? liveApproaches : [], waiting: waitingHere()});
}, 1000);
window.addEventListener("pagehide", () => sharedViews?.postMessage({id: cameraClient, closed: true}));
