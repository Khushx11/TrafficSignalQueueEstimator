"use strict";

const sharedViews = typeof BroadcastChannel === "function" ? new BroadcastChannel("traffic-live-views-v1") : null;
const peers = new Map();
const preview = document.createElement("canvas");
const previewLifetime = 2500;
let evidenceTimer;

function peerEvidenceDeadline(peer) {
  return Math.min(peer.timestamp + previewLifetime, peer.evidenceUntil);
}

function freshPeerEvidence(peer) {
  return Number.isFinite(peer.evidenceUntil) && Date.now() < peerEvidenceDeadline(peer);
}

function scheduleEvidenceExpiry() {
  clearTimeout(evidenceTimer);
  const next = Math.min(...[...peers.values()].filter(freshPeerEvidence).map(peerEvidenceDeadline));
  if (Number.isFinite(next)) {
    evidenceTimer = setTimeout(refreshRemoteEvidence, Math.max(1, next - Date.now()));
  }
}

function refreshRemoteEvidence() {
  renderCameraViews();
  renderPedestrians();
  scheduleEvidenceExpiry();
}

function localFresh() {
  return freshAt && performance.now() - freshAt <= freshnessLimit();
}

function waitingHere() {
  return !!localFresh() && Object.values(latestPedestrians).some(item => item.state === "waiting");
}

function waitingAcrossViews() {
  return waitingHere() || [...peers.values()].some(peer => freshPeerEvidence(peer) && peer.waiting);
}

function approachesAcrossViews() {
  const groups = new Map();
  const sources = [localFresh() ? liveApproaches : [],
    ...[...peers.values()].filter(freshPeerEvidence).map(peer => peer.approaches)];
  for (const [index, source] of sources.entries()) for (const group of source) {
    if (index && !["North", "East", "South", "West"].includes(group.name)) continue;
    if (groups.has(group.name)) groups.set(group.name, {name: group.name, minimum: 0, priorityEligible: false, incomplete: true, overlapping: true});
    else groups.set(group.name, group);
  }
  return [...groups.values()];
}

let suppressAutomaticWalk = false;
let previousAutomaticWalk = false;

function renderPedestrians() {
  const automatic = waitingAcrossViews();
  if (!automatic) suppressAutomaticWalk = false;
  if (automatic !== previousAutomaticWalk) {
    previousAutomaticWalk = automatic;
    recordPolicyEvent(automatic ? "Simulator · pedestrian waiting detected" : "Simulator · automatic pedestrian evidence expired or cleared");
  }
  byId("cancel-walk").disabled = !byId("walk-call").checked && (!automatic || suppressAutomaticWalk);
  byId("walk-control-status").textContent = byId("hold-walk").checked ? "Walk requests held in this preview." :
    suppressAutomaticWalk ? "Pending automatic call cancelled until this waiting evidence clears." :
    automatic ? "Triggered by a sustained person track inside a waiting zone." : "";
  byId("pedestrian-evidence").textContent = waitingAcrossViews() ? "Automatic pedestrian call · waiting track detected." :
    Object.values(latestPedestrians).some(item => item.state === "unsupported") ? "This checkpoint has no person class." :
    Object.keys(latestPedestrians).length ? "No confirmed pedestrian call." : "Add a pedestrian waiting zone in calibration.";
}

function renderPriorityRecommendation(groups = approachesAcrossViews()) {
  const candidate = groups.filter(group => group.priorityEligible)
    .sort((a, b) => b.minimum - a.minimum)[0];
  const reasons = localFresh() ? Object.values(latestStates).map(result => result.reason) : [];
  const message = candidate ? `Simulation only · recommend ${candidate.name} next.` :
    groups.some(group => group.overlapping) ? "Withheld · overlapping approach assignments." :
    layoutWarning ? "Withheld · " + layoutWarning :
    reasons.includes("camera_moved") ? "Withheld · camera shifted. Check and save the lane layout." :
    reasons.includes("view_unusable") ? "Withheld · camera view is too dark or featureless." :
    lastResult && !localFresh() ? "Withheld · analysis result expired." :
    "Simulation only · no priority recommendation.";
  if (byId("priority").textContent !== message) {
    byId("priority").textContent = message;
    recordPolicyEvent(message);
  }
}

function renderCameraViews() {
  renderWall();
  const root = byId("camera-views");
  const groups = approachesAcrossViews();
  renderPriorityRecommendation(groups);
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
    caption.textContent = peer.name + " · Preview · 1 s" + (names ? " · " + names : "");
    figure.append(photo, caption);
    root.append(figure);
  }
  if (overlap.length) {
    const warning = document.createElement("p");
    warning.textContent = "Priority withheld for overlapping camera assignments: " + overlap.join(", ");
    root.append(warning);
  }
  byId("approach-counts").textContent = groups.map(group =>
    `${group.name} · ${group.incomplete ? group.minimum ? group.minimum + "+" : "unknown" : group.minimum}`
  ).join(" / ") || "Waiting for fresh queue evidence.";
}

sharedViews?.addEventListener("message", ({data}) => {
  if (!data || data.id === cameraClient || typeof data.id !== "string") return;
  if (data.closed || data.device === cameraKey) peers.delete(data.id);
  else if (Array.isArray(data.approaches)) peers.set(data.id, data);
  refreshRemoteEvidence();
});

setInterval(() => {
  const timestamp = Date.now();
  for (const [id, peer] of peers) if (timestamp - peer.timestamp > previewLifetime) peers.delete(id);
  refreshRemoteEvidence();
  if (!sharedViews || !stream || video.readyState < 2) return;
  preview.width = 320;
  preview.height = Math.round(video.videoHeight * 320 / video.videoWidth);
  preview.getContext("2d").drawImage(video, 0, 0, preview.width, preview.height);
  sharedViews.postMessage({id: cameraClient, device: cameraKey, name: cameraName, timestamp,
    preview: preview.toDataURL("image/jpeg", .55),
    evidenceUntil: freshAt ? performance.timeOrigin + freshAt + freshnessLimit() : null,
    approaches: localFresh() ? liveApproaches : [], waiting: waitingHere()});
}, 1000);
function publishCameraStopped() {
  sharedViews?.postMessage({id: cameraClient, closed: true});
}

const wall = byId("view-wall");
const wallFeeds = byId("wall-feeds");
const wallTiles = new Map();
const spotlightPicker = document.createElement("div");
spotlightPicker.className = "wall-spotlight";
spotlightPicker.setAttribute("aria-label", "Choose spotlight camera");
wall.querySelector(".wall-toolbar").append(spotlightPicker);
let pinnedView = null;

function setWall(open) {
  wall.hidden = !open;
  for (const child of monitor.children) if (child !== wall) child.inert = open;
  byId("open-layouts").setAttribute("aria-expanded", String(open));
  if (open) {
    renderWall();
    byId("close-layouts").focus();
  } else {
    const local = wallTiles.get(cameraClient);
    if (local) local.media.srcObject = null;
    byId("open-layouts").focus();
  }
}

function renderWall() {
  if (wall.hidden) return;
  const views = [];
  if (stream) views.push({id: cameraClient, name: cameraName, local: true});
  for (const peer of peers.values()) {
    if (Date.now() - peer.timestamp <= previewLifetime && peer.device !== cameraKey) views.push(peer);
  }
  const limit = views.slice(0, 4);
  if (!limit.some(view => view.id === pinnedView)) pinnedView = limit[0]?.id;
  const selected = wall.querySelector("input[name='wall-layout']:checked").value;
  const layout = limit.length < 2 ? "single" :
    selected === "auto" ? ["single", "single", "split", "trio", "grid"][limit.length] : selected;
  const pinned = ["sidebar", "filmstrip", "trio"].includes(layout);
  const visible = layout === "spotlight" ? limit.filter(view => view.id === pinnedView) :
    pinned ? [...limit].sort((a, b) => Number(b.id === pinnedView) - Number(a.id === pinnedView)) : limit;
  const signature = JSON.stringify([layout, visible.map(view => view.id)]);
  const animateLayout = wallFeeds.dataset.signature !== signature &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const previous = new Map();
  if (animateLayout) for (const [id, tile] of wallTiles) {
    previous.set(id, tile.figure.getBoundingClientRect());
    tile.animation?.cancel();
  }
  wallFeeds.dataset.signature = signature;
  wallFeeds.dataset.layout = layout;
  wallFeeds.dataset.count = String(visible.length);
  wallFeeds.style.setProperty("--wall-columns", visible.length > 1 ? 2 : 1);
  wallFeeds.style.setProperty("--wall-rows", visible.length > 2 ? 2 : 1);
  wallFeeds.style.setProperty("--wall-previews", Math.max(1, visible.length - 1));
  const count = `${limit.length} active camera${limit.length === 1 ? "" : "s"}`;
  if (byId("wall-count").textContent !== count) byId("wall-count").textContent = count;

  const existingChoices = [...spotlightPicker.children].map(button => button.dataset.id);
  const choiceIds = layout === "spotlight" ? limit.map(view => view.id) : [];
  if (existingChoices.join(",") !== choiceIds.join(",")) {
    spotlightPicker.replaceChildren(...(layout === "spotlight" ? limit.map(view => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.id = view.id;
      button.addEventListener("click", () => { pinnedView = view.id; renderWall(); });
      return button;
    }) : []));
  }
  for (const button of spotlightPicker.children) {
    const view = limit.find(item => item.id === button.dataset.id);
    button.textContent = view.name || "Camera";
    button.setAttribute("aria-pressed", String(view.id === pinnedView));
  }

  for (const [id, tile] of wallTiles) {
    if (visible.some(view => view.id === id)) continue;
    if (tile.media.tagName === "VIDEO") tile.media.srcObject = null;
    tile.figure.remove();
    wallTiles.delete(id);
  }
  wallFeeds.querySelector(".wall-empty")?.remove();
  if (!visible.length) {
    const empty = document.createElement("p");
    empty.className = "wall-empty";
    empty.textContent = "Start a camera in this monitor or another monitor tab.";
    wallFeeds.append(empty);
  }
  visible.forEach((view, index) => {
    let tile = wallTiles.get(view.id);
    if (!tile) {
      const figure = document.createElement("figure");
      figure.className = "wall-feed";
      const media = document.createElement(view.local ? "video" : "img");
      if (view.local) {
        media.autoplay = media.muted = media.playsInline = true;
      } else media.alt = "Camera preview";
      const caption = document.createElement("figcaption");
      const label = document.createElement("span");
      const pin = document.createElement("button");
      pin.type = "button";
      pin.addEventListener("click", () => { pinnedView = view.id; renderWall(); });
      caption.append(label, pin);
      figure.append(media, caption);
      tile = {figure, media, label, pin, frame: null};
      wallTiles.set(view.id, tile);
    }
    if (view.local) {
      if (tile.media.srcObject !== stream) tile.media.srcObject = stream;
    } else if (tile.frame !== view.preview) {
      tile.media.src = view.preview;
      tile.frame = view.preview;
    }
    tile.label.textContent = `${view.name || "Camera"} · ${view.local ? "Local feed" : "Preview · 1 s"}`;
    tile.figure.classList.toggle("primary-feed", view.id === pinnedView);
    tile.pin.hidden = !pinned;
    tile.pin.textContent = view.id === pinnedView ? "Primary" : "Make primary";
    tile.pin.setAttribute("aria-pressed", String(view.id === pinnedView));
    if (wallFeeds.children[index] !== tile.figure) wallFeeds.insertBefore(tile.figure, wallFeeds.children[index] || null);
  });
  if (animateLayout) for (const view of visible) {
    const tile = wallTiles.get(view.id);
    const prior = previous.get(view.id);
    const next = tile.figure.getBoundingClientRect();
    if (!next.width || !next.height) continue;
    const first = prior && prior.width && prior.height
      ? {transform: `translate(${prior.x - next.x}px, ${prior.y - next.y}px) scale(${prior.width / next.width}, ${prior.height / next.height})`}
      : {transform: "translateY(8px) scale(.985)", opacity: 0};
    tile.animation = tile.figure.animate([first, {transform: "none", opacity: 1}],
      {duration: 240, easing: "cubic-bezier(.2,.75,.25,1)"});
  }
}

byId("open-layouts").addEventListener("click", () => setWall(true));
byId("close-layouts").addEventListener("click", () => setWall(false));
wall.addEventListener("change", renderWall);
document.addEventListener("keydown", event => {
  if (!wall.hidden && event.key === "Escape") setWall(false);
});

function walkRequested() {
  return !byId("hold-walk").checked &&
    (byId("walk-call").checked || (waitingAcrossViews() && !suppressAutomaticWalk));
}

byId("cancel-walk").addEventListener("click", () => {
  byId("walk-call").checked = false;
  suppressAutomaticWalk = waitingAcrossViews();
  clearCycle();
  recordPolicyEvent("Simulator · operator cancelled the pending walk request");
  renderPedestrians();
});
for (const id of ["walk-call", "hold-walk"]) byId(id).addEventListener("input", () => {
  clearCycle();
  renderPedestrians();
});
