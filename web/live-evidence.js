"use strict";

let inspectedLane = -1;
const laneButtons = new Map();
const hiddenLaneLabels = new Set();
let menuLane = -1;
const samples = [];
const events = [];
const previous = new Map();
let replayFrame = null;

function updateStatus() {
  const age = lastResult ? (performance.now() - lastResult) / 1000 : null;
  const stale = age !== null && age * 1000 > freshnessLimit();
  const paused = cameraState === "live" && (stale || (lastResult === 0 && laneLayouts().some(ready)));
  const unusable = Object.values(latestStates).some(result => ["view_unusable", "camera_moved"].includes(result.reason));
  const state = {
    offline: ["Offline", ""],
    connecting: ["Connecting", "warn"],
    disconnected: ["Reconnecting", "bad"],
    live: cameraAtCapacity ? ["Camera limit reached · 4 of 4 active", "warn"] : layoutWarning ? ["Calibration needed", "warn"] : paused ? ["Poor", "warn"] : unusable ? ["View unusable", "warn"] : age === null ? ["Video live", "good"] :
      lastLatency > 500 ? ["Fair", "warn"] : ["Excellent", "good"],
  }[cameraState];
  monitor.dataset.camera = cameraState;
  byId("source-name").textContent = cameraName || "Camera off";
  byId("camera-connected").hidden = cameraState !== "live";
  const sourceLabel = {offline: "Camera off", connecting: "Connecting camera", disconnected: "Camera disconnected",
    live: `${cameraName || "Camera"} · Connected`}[cameraState];
  byId("source-pill").setAttribute("aria-label", sourceLabel);
  const health = byId("health");
  const analysis = cameraState !== "live" ? "Analysis off" : state[0] === "Poor" ? "Analysis paused" :
    state[0] === "Video live" ? "Analysis idle" : ["Excellent", "Fair"].includes(state[0]) ? "Analysis running" : state[0];
  if (health.textContent !== analysis) health.textContent = analysis;
  health.dataset.tone = state[1];
  byId("freshness").textContent = stale ? `Result stale · ${age.toFixed(1)} s` :
    age === null ? "No result" : `Result fresh · ${age.toFixed(1)} s ago`;
  byId("perf-inference").textContent = age !== null && lastLatency !== null ? `${lastLatency} ms` : "—";
  byId("perf-request").textContent = age !== null && lastRoundTrip !== null ? `${Math.round(lastRoundTrip)} ms` : "—";
  byId("freshness").dataset.tone = stale ? "warn" : "";
  byId("paused").hidden = !paused && !layoutWarning && !cameraAtCapacity;
  const warning = cameraAtCapacity ? "All four analysis slots are in use. Stop another camera to free a slot." :
    layoutWarning || "Video live · Analysis paused";
  if (byId("paused").textContent !== warning) byId("paused").textContent = warning;
  byId("monitor-toggle").textContent = stream ? "Stop monitoring" : "Start monitoring";
  byId("monitor-toggle").dataset.active = String(!!stream);
  byId("monitor-toggle").disabled = cameraState === "connecting";
}

function displayCount(result) {
  if (lastResult && !freshAt) return `Stale · ${((performance.now() - lastResult) / 1000).toFixed(1)} s`;
  if (result?.state === "lower_bound") return `Lower bound · At least ${result.count} vehicles`;
  if (result?.reason === "camera_moved") return "Uncertain · recalibrate camera";
  if (result?.reason === "view_unusable") return "Uncertain · camera view unusable";
  if (result?.count == null) return "Uncertain · insufficient evidence";
  return result.count ? `${result.count} ${result.count === 1 ? "vehicle" : "vehicles"}` : "No vehicles";
}

function tailPoint(index) {
  const ids = latestStates[laneId(index)]?.visible_ids;
  if (!ids?.length) return null;
  const track = tracks.find(item => item.lane === laneId(index) && item.id === ids.at(-1));
  return track ? [(track.box[0] + track.box[2]) / 2, track.box[3]] : null;
}

function renderLaneLabels() {
  const root = byId("lane-labels");
  root.hidden = !stream || !byId("show-labels").checked;
  const {w, h, x, y} = view();
  const active = new Set();
  const placed = [];
  const layouts = laneLayouts().map((lane, index) => ({lane, index}));
  const selected = byId("lane-inspector").hidden ? activeLane : inspectedLane;
  layouts.sort((a, b) => Number(b.index === selected) - Number(a.index === selected));
  layouts.forEach(({lane, index}) => {
    if (lane?.points.length !== 4 || hiddenLaneLabels.has(cameraKey + ":" + lane.id) || !w || !h) return;
    active.add(index);
    let button = laneButtons.get(index);
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      let hold, longPress = false;
      button.addEventListener("click", () => {
        if (!longPress) inspectLane(index);
        longPress = false;
      });
      button.addEventListener("pointerdown", event => {
        if (event.pointerType === "mouse") return;
        longPress = false;
        hold = setTimeout(() => { longPress = true; openLaneMenu(index, button); }, 500);
      });
      for (const type of ["pointerup", "pointercancel", "pointerleave"]) {
        button.addEventListener(type, () => clearTimeout(hold));
      }
      button.addEventListener("contextmenu", event => { event.preventDefault(); openLaneMenu(index, button); });
      root.append(button);
      laneButtons.set(index, button);
    }
    const midpoint = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const stop = midpoint(...lane.points.slice(0, 2));
    const upstream = midpoint(...lane.points.slice(2));
    const anchor = tailPoint(index) || midpoint(stop, upstream);
    const result = latestStates[lane.id];
    const pedestrian = latestPedestrians[lane.id];
    const label = lane.kind === "pedestrian" ? pedestrian?.state === "waiting" && freshAt
      ? "Waiting detected" : "Pedestrian zone" : displayCount(result);
    const accessible = `${laneLabel(index)} · ${label}`;
    button.setAttribute("aria-label", accessible);
    const stale = !!lastResult && !freshAt;
    button.textContent = index === selected || layouts.length === 1 ? accessible :
      stale ? "Stale" : lane.kind === "pedestrian" ? (pedestrian?.state === "waiting" && freshAt ? "Walk" : "Ped") :
      result?.count == null ? "?" : `${result.count}${result.state === "lower_bound" ? "+" : ""}`;
    button.classList.toggle("lane-chip", index !== selected && layouts.length > 1);
    const bw = button.offsetWidth || 44, bh = button.offsetHeight || 44;
    const offsets = [0, .18, -.18, .36, -.36, .55, -.55];
    const candidates = offsets.map(offset => [
      x + (anchor[0] + offset * (upstream[0] - stop[0])) * w,
      y + (anchor[1] + offset * (upstream[1] - stop[1])) * h,
    ]);
    for (const offset of [1, -1, 2, -2, 3, -3]) {
      candidates.push([candidates[0][0] + offset * (bw + 6), candidates[0][1]]);
      candidates.push([candidates[0][0], candidates[0][1] + offset * (bh + 6)]);
    }
    const bounds = candidates.map(([cx, bottom]) => {
      const left = Math.max(4, Math.min(root.clientWidth - bw - 4, cx - bw / 2));
      const top = Math.max(80, Math.min(root.clientHeight - bh - 48, bottom - bh));
      return {left, top, right: left + bw, bottom: top + bh};
    });
    const chosen = bounds.find(rect => placed.every(other => rect.right + 4 <= other.left ||
      other.right + 4 <= rect.left || rect.bottom + 4 <= other.top || other.bottom + 4 <= rect.top)) || bounds[0];
    placed.push(chosen);
    button.style.left = `${chosen.left}px`;
    button.style.top = `${chosen.top}px`;
    button.dataset.stale = String(!!lastResult && !freshAt);
    button.dataset.tone = result?.state === "estimate" && freshAt ? "" : "warn";
    if (result?.state === "lower_bound" && freshAt) button.title = "Queue reaches the calibrated view edge.";
    else button.removeAttribute("title");
    button.setAttribute("aria-pressed", String(index === inspectedLane && !byId("lane-inspector").hidden));
  });
  for (const [index, button] of laneButtons) {
    if (!active.has(index)) { button.remove(); laneButtons.delete(index); }
  }
}

function openLaneMenu(index, button) {
  menuLane = index;
  const menu = byId("lane-menu");
  const rect = button.getBoundingClientRect();
  menu.hidden = false;
  menu.style.left = `${Math.max(12, Math.min(innerWidth - menu.offsetWidth - 12, rect.left))}px`;
  menu.style.top = `${Math.max(12, Math.min(innerHeight - menu.offsetHeight - 12, rect.bottom + 6))}px`;
  byId("lane-menu-inspect").focus();
}

byId("lane-menu-inspect").addEventListener("click", () => inspectLane(menuLane));
byId("lane-menu-threshold").addEventListener("click", () => {
  inspectLane(menuLane);
  byId("inspect-threshold").focus();
});
byId("lane-menu-rename").addEventListener("click", () => {
  lanes[activeLane] = currentLane();
  loadLane(menuLane);
  setDrawer("setup");
  byId("lane-name").focus();
});
byId("lane-menu-hide").addEventListener("click", () => {
  hiddenLaneLabels.add(cameraKey + ":" + laneId(menuLane));
  byId("lane-menu").hidden = true;
  draw();
});
byId("restore-lane-labels").addEventListener("click", () => {
  for (const key of hiddenLaneLabels) if (key.startsWith(cameraKey + ":")) hiddenLaneLabels.delete(key);
  draw();
});
document.addEventListener("pointerdown", event => {
  if (!event.target.closest("#lane-menu, #lane-labels")) byId("lane-menu").hidden = true;
});

function inspectLane(index) {
  inspectedLane = index;
  byId("inspect-threshold").value = laneLayouts()[index]?.threshold || 10;
  byId("inspect-value").value = byId("inspect-threshold").value;
  setDrawer("lane-inspector");
  renderInspector();
}

function renderInspector() {
  if (byId("lane-inspector").hidden || inspectedLane < 0) return;
  const lane = laneLayouts()[inspectedLane];
  if (!lane) { setDrawer(null); return; }
  const started = aboveSince.get(lane.id);
  const dwell = started !== undefined && freshAt ? Math.min(1.5, (performance.now() - started) / 1000) : 0;
  byId("dwell-status").hidden = !dwell || lane.kind === "pedestrian";
  byId("dwell-meter").value = dwell;
  byId("dwell-label").textContent = dwell >= 1.5 ? "Threshold sustained" : `Sustaining ${dwell.toFixed(1)} s / 1.5 s`;
  if (lane.kind === "pedestrian") {
    byId("inspect-title").textContent = laneLabel(inspectedLane);
    byId("inspect-count").textContent = freshAt && latestPedestrians[lane.id]?.state === "waiting" ? "Waiting detected" : "No confirmed call";
    byId("inspect-evidence").textContent = "Pedestrian waiting zone";
    byId("inspect-reason").textContent = "A continuous, nearly stationary track can request a simulated walk.";
    const canvas = byId("sparkline");
    canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    return;
  }
  const result = latestStates[lane.id];
  const ids = freshAt ? result?.visible_ids ?? [] : [];
  byId("inspect-title").textContent = laneLabel(inspectedLane);
  byId("inspect-count").textContent = displayCount(result);
  const score = freshAt && result?.state === "estimate" && Number.isFinite(result.confidence)
    ? ` · heuristic confidence ${Math.round(result.confidence * 100)}%` : "";
  const age = freshAt ? ` · updated ${((performance.now() - freshAt) / 1000).toFixed(1)} s ago` : "";
  byId("inspect-evidence").textContent = `${lane.width || "—"} m wide · ${lane.depth || "—"} m visible · ${ids.length ? "Queued tracks " + ids.map(id => "#" + id).join(", ") : "No verified queue tracks"}${score}${age}`;
  const group = liveApproaches.find(item => item.name === (lane.approach || laneLabel(inspectedLane)));
  byId("inspect-reason").textContent = !freshAt ? "Withheld · waiting for fresh analysis." :
    result?.reason === "camera_moved" ? "Withheld · the view shifted. Check the lane marks and save the layout again." :
    result?.reason === "view_unusable" ? "Withheld · camera view is too dark or featureless." :
    result?.state === "lower_bound" ? "Withheld · queue reaches the calibrated view edge." :
    result?.state !== "estimate" ? "Withheld · evidence is insufficient for a count." :
    group?.incomplete ? "Withheld · another lane in this approach has incomplete evidence." :
    group?.priorityEligible ? "Approach eligible for simulated priority. Check Intersection for phase order." :
    result.count >= lane.threshold ? "Withheld · the queue has not sustained its threshold for 1.5 seconds." :
    "Withheld · the count is below the lane threshold.";
  const canvas = byId("sparkline");
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const end = Date.now();
  const rows = samples.filter(frame => frame.camera === cameraKey && frame.time >= end - 60000)
    .flatMap(frame => frame.rows.filter(row => row.lane === lane.id));
  const max = Math.max(lane.threshold || 1, ...rows.map(row => row.count ?? 0));
  const px = time => ((time - end + 60000) / 60000) * canvas.width;
  const py = count => canvas.height - 4 - count / max * (canvas.height - 8);
  ctx.beginPath();
  ctx.strokeStyle = "#ffd277";
  ctx.moveTo(0, py(lane.threshold || 1));
  ctx.lineTo(canvas.width, py(lane.threshold || 1));
  ctx.stroke();
  ctx.beginPath();
  ctx.strokeStyle = "#84baff";
  let connected = false;
  for (const row of rows) {
    if (row.count === null || row.state !== "estimate") { connected = false; continue; }
    if (connected) ctx.lineTo(px(row.time), py(row.count));
    else ctx.moveTo(px(row.time), py(row.count));
    connected = true;
  }
  ctx.stroke();
}

function renderCoverage() {
  const root = byId("coverage-list");
  root.replaceChildren(...["North", "East", "South", "West"].map(name => {
    const row = document.createElement("li");
    const assigned = laneLayouts().filter(lane => lane?.approach === name && lane.kind !== "pedestrian" && ready(lane));
    const group = (typeof approachesAcrossViews === "function" ? approachesAcrossViews() : liveApproaches)
      .find(item => item.name === name);
    row.textContent = group?.overlapping ? `${name} · Overlapping camera assignments` :
      !assigned.length && group ? `${name} · Remote camera · ${group.incomplete ? "Incomplete evidence" : "Count available"}` :
      !assigned.length ? `${name} · No camera coverage` :
      `${name} · ${assigned.length} lane${assigned.length === 1 ? "" : "s"} · ${group && !group.incomplete ? "Count available" : "Incomplete evidence"}`;
    row.dataset.approach = name.toLowerCase();
    row.classList.toggle("uncovered", !assigned.length && !group);
    row.classList.toggle("overlap", !!group?.overlapping);
    return row;
  }));
}

function recordEvidence(state) {
  const time = Date.now();
  const last = samples.at(-1);
  if (last && last.camera === cameraKey && time - last.time < 850) return;
  const rows = laneLayouts().filter(lane => ready(lane) && lane.kind !== "pedestrian").map(lane => {
    const result = state.lanes[lane.id];
    return {time, timestamp: new Date(time).toISOString(), camera: cameraKey, lane: lane.id,
      label: lane.name || lane.id, state: result?.state || "uncertain", count: result?.count ?? null,
      reason: result?.reason ?? null, threshold: lane.threshold, model: state.model ?? null};
  });
  const configuration = {camera: cameraKey, input: cameraKey.startsWith("paired-phone:") ? "https-phone" : "browser-camera",
    model: state.model ?? null, freshnessMs: freshnessLimit(), lanes: laneLayouts().filter(ready)};
  const frame = {time, camera: cameraKey, rows, configuration, preview: image.toDataURL("image/jpeg", .45)};
  samples.push(frame);
  if (samples.length > 180) {
    samples.shift();
    while (events.length && events[0].frame.time < samples[0].time) events.shift();
  }
  for (const row of rows) {
    const key = `${cameraKey}:${row.lane}`;
    const prior = previous.get(key);
    previous.set(key, row);
    const message = row.state === "uncertain" && prior?.state !== "uncertain" ? "became uncertain" :
      row.state === "lower_bound" && prior?.state !== "lower_bound" ? "queue extends beyond view" :
      row.state === "estimate" && row.count >= row.threshold &&
        (prior?.state !== "estimate" || prior.count < row.threshold) ? "crossed the threshold" :
      prior?.state === "estimate" && row.state === "estimate" && row.count < prior.count ? "queue count fell" : "";
    if (message) events.push({frame, label: `${row.label} · ${message}`});
  }
  if (!byId("review-settings").hidden && !replayFrame) renderReview();
}

function recordPolicyEvent(label) {
  const frame = samples.at(-1);
  if (!frame) return;
  events.push({frame, label, at: Date.now()});
  if (events.length > 180) events.shift();
}

function renderReview() {
  const slider = byId("review-seek");
  slider.disabled = !samples.length;
  slider.max = Math.max(0, samples.length - 1);
  slider.value = replayFrame ? Math.max(0, samples.indexOf(replayFrame)) : slider.max;
  byId("review-position").textContent = replayFrame
    ? `${new Date(replayFrame.time).toLocaleTimeString()} · ${replayFrame.rows.map(row => `${row.label}: ${row.count ?? "uncertain"}`).join(" / ")}`
    : samples.length ? "Live · scrub to inspect an evidence frame." : "Waiting for results.";
  byId("review-events").replaceChildren(...events.slice(-30).reverse().map(event => {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = `${new Date(event.at ?? event.frame.time).toLocaleTimeString()} · ${event.label}`;
    button.addEventListener("click", () => seekFrame(event.frame));
    li.append(button);
    return li;
  }));
}

function seekFrame(frame) {
  replayFrame = frame;
  const preview = byId("review-frame");
  preview.hidden = !frame;
  if (frame) preview.src = frame.preview;
  else preview.removeAttribute("src");
  monitor.classList.toggle("reviewing", !!frame);
  renderReview();
}

function exportRows(format) {
  const rows = samples.flatMap(frame => frame.rows);
  if (!rows.length) { byId("review-position").textContent = "There are no results to export."; return; }
  const fields = ["timestamp", "camera", "lane", "label", "state", "count", "reason", "threshold", "model"];
  const quote = value => {
    const string = String(value ?? "");
    return '"' + (/^[=+@\-\t\r]/.test(string) ? "'" : "") + string.replaceAll('"', '""') + '"';
  };
  const data = format === "csv" ? [fields.join(","), ...rows.map(row => fields.map(field => quote(row[field])).join(","))].join("\r\n")
    : JSON.stringify(rows, null, 2);
  downloadEvidence(`traffic-session.${format}`, data, format === "csv" ? "text/csv" : "application/json");
}

function downloadEvidence(filename, data, type) {
  const link = document.createElement("a");
  link.download = filename;
  link.href = URL.createObjectURL(new Blob([data], {type}));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function setFocusView(enabled) {
  monitor.classList.toggle("focus-view", enabled);
  byId("restore").hidden = !enabled;
}

function collapseChrome(enabled) {
  monitor.classList.toggle("chrome-hidden", enabled);
  byId("expand-controls").hidden = !enabled;
}

byId("source-pill").addEventListener("click", () => byId("source").click());
byId("monitor-toggle").addEventListener("click", () => byId(stream ? "stop" : "start").click());
byId("pair").addEventListener("click", () => setDrawer(byId("pair-settings").hidden ? "pair-settings" : null));
byId("continuity-setup").addEventListener("click", () => {
  window.open("https://support.apple.com/en-au/102546", "_blank", "noopener,noreferrer");
});
byId("pair-source").addEventListener("click", () => byId("source").click());
byId("settings").addEventListener("click", () => setDrawer(byId("monitor-settings").hidden ? "monitor-settings" : null));
byId("review").addEventListener("click", () => {
  const open = byId("review-settings").hidden;
  setDrawer(open ? "review-settings" : null);
  renderReview();
});
byId("review-seek").addEventListener("input", event => seekFrame(samples[Number(event.target.value)]));
byId("review-live").addEventListener("click", () => seekFrame(null));
byId("export-manifest").addEventListener("click", () => {
  if (!samples.length) { byId("review-position").textContent = "There are no sampled configurations yet."; return; }
  const configurations = [];
  const lastByCamera = new Map();
  for (const {time, configuration} of samples) {
    const key = JSON.stringify(configuration);
    if (lastByCamera.get(configuration.camera) === key) continue;
    lastByCamera.set(configuration.camera, key);
    configurations.push({observedAt: new Date(time).toISOString(), ...configuration});
  }
  downloadEvidence("traffic-session-manifest.json", JSON.stringify({
    schemaVersion: 1, exportedAt: new Date().toISOString(), scope: "current tab’s retained evidence",
    configurations,
  }, null, 2), "application/json");
});
for (const format of ["json", "csv"]) byId("export-" + format).addEventListener("click", () => exportRows(format));
byId("inspect-threshold").addEventListener("input", event => { byId("inspect-value").value = event.target.value; });
byId("apply-threshold").addEventListener("click", () => {
  const threshold = byId("inspect-threshold").valueAsNumber;
  if (inspectedLane === activeLane) byId("threshold").value = threshold;
  else lanes[inspectedLane].threshold = threshold;
  try { if (!layoutWarning) saveLayout(); }
  catch { byId("status").textContent = "Threshold changed for this session. Browser storage is unavailable."; }
  invalidate();
  renderInspector();
});
byId("restore").addEventListener("click", () => {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => setFocusView(false));
  else setFocusView(false);
});
byId("expand-controls").addEventListener("click", () => collapseChrome(false));
video.addEventListener("click", () => {
  if (!monitor.classList.contains("calibrating") && !monitor.classList.contains("focus-view")) {
    collapseChrome(!monitor.classList.contains("chrome-hidden"));
  }
});
document.addEventListener("keydown", event => {
  if (!byId("view-wall").hidden) return;
  if (event.key === "Escape") {
    setDrawer(null);
    collapseChrome(false);
    if (!document.fullscreenElement) setFocusView(false);
    return;
  }
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey ||
      event.target.closest?.("button, a, input, select, textarea, canvas")) return;
  const id = {" ": "monitor-toggle", f: "fullscreen", c: "calibrate", o: "display"}[event.key.toLowerCase()];
  if (id) { event.preventDefault(); byId(id).click(); }
});
const detents = ["compact", "medium", "large"];
for (const drawer of document.querySelectorAll(".drawer")) {
  let detent = 1, start = null;
  const handle = document.createElement("button");
  handle.className = "sheet-detent";
  handle.type = "button";
  const resize = value => {
    detent = Math.max(0, Math.min(detents.length - 1, value));
    drawer.dataset.detent = detents[detent];
    handle.setAttribute("aria-label", `Sheet size: ${detents[detent]}. Tap to change size.`);
  };
  handle.addEventListener("click", () => resize((detent + 1) % detents.length));
  handle.addEventListener("touchstart", event => { start = event.touches[0].clientY; }, {passive: true});
  handle.addEventListener("touchend", event => {
    if (start === null) return;
    const delta = event.changedTouches[0].clientY - start;
    if (Math.abs(delta) > 45) {
      event.preventDefault();
      if (delta > 0 && detent === 0) setDrawer(null);
      else resize(detent + (delta < 0 ? 1 : -1));
    }
    start = null;
  }, {passive: false});
  drawer.prepend(handle);
  resize(detent);
}
updateStatus();
renderCoverage();
