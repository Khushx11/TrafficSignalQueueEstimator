"use strict";

const demo = byId("demo-feed");
const demoVideo = byId("demo-video");
let demoRows = [];
let demoLoading = false;

function renderDemo() {
  if (!demoRows.length) return;
  const row = demoRows.findLast(item => item.time <= demoVideo.currentTime) || demoRows[0];
  byId("demo-count").textContent = row.state === "estimate" ? `Estimate · ${row.count} vehicles` :
    row.state === "lower_bound" ? `Lower bound · At least ${row.count} vehicles` : "Uncertain · Insufficient evidence";
  byId("demo-phase").textContent = row.phase ? `Recorded demo phase · ${row.phase}` : "Phase unavailable";
  byId("demo-priority").textContent = row.state !== "estimate" ? "Priority withheld · incomplete demo evidence." :
    row.count >= 2 ? "Scenario example · queue at or above the demo threshold of 2." :
    "Scenario example · queue below the demo threshold of 2.";
}

byId("try-demo").addEventListener("click", async () => {
  if (demoLoading) return;
  demo.hidden = false;
  for (const child of monitor.children) if (child !== demo) child.inert = true;
  byId("close-demo").focus();
  if (demoVideo.src && demoRows.length) { demoVideo.play().catch(() => {}); return; }
  demoLoading = true;
  try {
    const response = await fetch("illustrative-cycle.json");
    if (!response.ok) throw new Error("Demo evidence is unavailable.");
    demoRows = await response.json();
    demoVideo.src = "illustrative-cycle.mp4";
    renderDemo();
    if (!demo.hidden) demoVideo.play().catch(() => {});
  } catch {
    byId("demo-count").textContent = "Demo evidence is unavailable. Close and try again.";
  } finally { demoLoading = false; }
});
function closeDemo() {
  demoVideo.pause();
  demo.hidden = true;
  for (const child of monitor.children) if (child !== demo) child.inert = false;
  byId("try-demo").focus();
}
byId("close-demo").addEventListener("click", closeDemo);
demoVideo.addEventListener("timeupdate", renderDemo);
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !demo.hidden) closeDemo();
});
