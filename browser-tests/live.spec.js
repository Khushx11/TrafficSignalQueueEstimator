const {test, expect} = require("@playwright/test");

test.use({permissions: ["camera"]});

test("viewport monitor calibrates a lane and renders a live result", async ({page}) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.enumerateDevices = async () => [
      {kind: "videoinput", deviceId: "local", label: "Built-in camera"},
      {kind: "videoinput", deviceId: "phone", label: "iPhone Camera"},
      {kind: "audioinput", deviceId: "mic", label: "Microphone"},
    ];
    navigator.mediaDevices.getUserMedia = async constraints => {
      window.lastCameraRequest = constraints;
      const source = window.mockCameraCanvas = document.createElement("canvas");
      source.width = 640;
      source.height = 480;
      const context = source.getContext("2d");
      setInterval(() => context.fillRect(0, 0, source.width, source.height), 50);
      const capture = source.captureStream(20);
      window.activeMockTrack = capture.getVideoTracks()[0];
      window.activeMockTrack.getSettings = () => ({deviceId: constraints.video.deviceId?.exact || "local"});
      return capture;
    };
  });
  await page.route("**/live-frame", route => route.fulfill({
    json: {lanes: {
      "lane-1": {state: "estimate", count: 11},
      "lane-2": {state: "estimate", count: 14},
    }, tracks: []},
  }));
  page.on("dialog", dialog => dialog.accept());
  await page.setViewportSize({width: 1100, height: 720});
  await page.goto("/live.html");
  await expect(page.locator("#camera")).toHaveCSS("height", "720px");
  await page.locator("#welcome-start").click();
  await expect.poll(() => page.locator("#camera").evaluate(video => video.videoWidth)).toBe(640);
  await expect(page.locator("#monitor")).toHaveClass(/solid-overlay/);
  await page.getByRole("button", {name: "Calibrate"}).click();
  const overlay = page.locator("#overlay");
  for (const [x, y] of [[250, 500], [600, 500], [550, 280], [300, 280]]) {
    await overlay.click({position: {x, y}});
  }
  await expect(page.locator("#mark-step")).toContainText("Enter the measured");
  await page.getByRole("button", {name: "Undo point"}).click();
  await expect(page.locator("#mark-step")).toContainText("remaining upstream");
  await page.getByRole("button", {name: "Redo point"}).click();
  await page.getByLabel("Lane width").fill("4");
  await page.getByLabel("Visible depth").fill("30");
  await page.getByLabel("Approach", {exact: true}).selectOption("North");
  await page.getByRole("button", {name: "Add lane"}).click();
  const submitted = page.waitForRequest(request => {
    const layout = request.headers()["x-live-layout"];
    return layout && JSON.parse(decodeURIComponent(layout)).lanes.length === 2;
  });
  for (const [x, y] of [[610, 245], [690, 245], [680, 160], [620, 160]]) {
    await overlay.click({position: {x, y}});
  }
  await page.getByLabel("Lane width").fill("4");
  await page.getByLabel("Visible depth").fill("30");
  await page.getByLabel("Approach", {exact: true}).selectOption("North");
  await page.getByRole("button", {name: "Save layout"}).click();
  await submitted;
  await expect(page.locator("#queue")).toHaveText("14");
  await expect(page.locator("#lane-labels .lane-chip")).toHaveText("11");
  const chips = await page.locator("#lane-labels button").evaluateAll(items =>
    items.map(item => item.getBoundingClientRect().toJSON()));
  expect(chips.every(chip => chip.width >= 44 && chip.height >= 44)).toBe(true);
  const [a, b] = chips;
  expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top).toBe(true);
  await expect(page.locator("#priority")).toContainText("recommend North");
  await page.getByRole("button", {name: "Intersection", exact: true}).click();
  await expect(page.locator("#approach-counts")).toHaveText("North · 25");
  await page.getByLabel("Request walk manually").check();
  await page.getByRole("button", {name: "Preview cycle"}).click();
  await expect(page.locator("#cycle-list li")).toHaveText([
    "0 s · Pedestrian crossing · Walk (7 s)",
    "7 s · Pedestrian crossing · Pedestrian clearance (14 s)",
    "21 s · All red · Separation (2 s)",
    "23 s · North · Queue threshold reached (35 s)",
    "58 s · North · Amber (3 s)",
    "61 s · All red · Separation (2 s)",
  ]);
  await expect(page.locator("#other-queues")).toContainText("Lane 1 · 11");
  await page.keyboard.press("Escape");
  await page.getByRole("button", {name: "Lane 2 · 14 vehicles"}).click({button: "right"});
  await expect(page.locator("#lane-menu")).toBeVisible();
  await page.getByRole("button", {name: "Edit threshold"}).click();
  await expect(page.locator("#inspect-threshold")).toBeFocused();
  await expect(page.locator("#inspect-count")).toHaveText("14 vehicles");
  await expect(page.locator("#inspect-reason")).toContainText("eligible");
  await page.getByRole("button", {name: "Review", exact: true}).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", {name: "Export JSON"}).click();
  expect((await download).suggestedFilename()).toBe("traffic-session.json");
  const manifest = page.waitForEvent("download");
  await page.getByRole("button", {name: "Session manifest"}).click();
  expect((await manifest).suggestedFilename()).toBe("traffic-session-manifest.json");
  await page.locator("#review-events button").first().click();
  await expect(page.locator("#review-frame")).toBeVisible();
  await page.getByRole("button", {name: "Return live"}).click();
  await expect(page.locator("#review-frame")).toBeHidden();
  await page.route("**/live-frame", route => route.fulfill({
    json: {lanes: {
      "lane-1": {count: null, state: "uncertain", reason: "view_unusable"},
      "lane-2": {count: null, state: "uncertain", reason: "view_unusable"},
    }, tracks: []},
  }));
  await expect(page.locator("#health")).toHaveText("View unusable");
  await expect(page.locator("#priority")).toContainText("Withheld");
  await page.route("**/live-frame", route => route.fulfill({
    json: {lanes: {
      "lane-1": {count: null, state: "uncertain", reason: "camera_moved"},
      "lane-2": {count: null, state: "uncertain", reason: "camera_moved"},
    }, tracks: []},
  }));
  await expect(page.locator("#priority")).toContainText("camera shifted");
  await page.route("**/live-frame", route => route.fulfill({status: 429}));
  await expect(page.locator("#health")).toHaveText("Camera limit reached · 4 of 4 active");
  await expect(page.locator("#paused")).toContainText("All four analysis slots");
  await page.route("**/live-frame", route => route.abort());
  await expect(page.locator("#paused")).toBeVisible({timeout: 6500});
  await expect(page.locator("#freshness")).toContainText("Result stale");
  await page.evaluate(() => window.activeMockTrack.dispatchEvent(new Event("ended")));
  await expect(page.locator("#source-pill")).toHaveAccessibleName("Camera disconnected");
  await expect(page.locator("#health")).toHaveText("Analysis paused");
  await expect(page.getByRole("button", {name: /Lane 2 · Uncertain/})).toBeVisible();
  await page.setViewportSize({width: 1050, height: 690});
  await expect(page.getByRole("button", {name: /Lane 2 · Uncertain/})).toBeVisible();
  await page.evaluate(() => {
    window.mockCameraCanvas.width = 480;
    window.mockCameraCanvas.height = 640;
  });
  await expect(page.locator("#paused")).toContainText("Camera frame changed");
  await expect(page.locator("#health")).toHaveText("Calibration needed");
  await expect(page.locator("#lane-labels button")).toHaveCount(0);
  await page.getByRole("button", {name: "Display"}).click();
  await page.getByRole("checkbox", {name: "Queue and priority"}).uncheck();
  await expect(page.locator("#queue-panel")).toBeHidden();
  await page.getByRole("button", {name: "Source", exact: true}).click();
  await page.getByLabel("Video input").selectOption("phone");
  await page.getByRole("button", {name: "Use camera"}).click();
  await expect.poll(() => page.evaluate(() => window.lastCameraRequest)).toEqual({
    video: {deviceId: {exact: "phone"}}, audio: false,
  });
  await expect(page.locator("#queue")).toHaveText("Uncertain");
  const stopped = page.waitForRequest(request => request.url().endsWith("/live-stop"));
  await page.getByRole("button", {name: "Stop camera"}).click();
  expect((await stopped).headers()["x-camera-client"]).toMatch(/^[a-f0-9-]{36}$/);
  await expect(page.getByRole("heading", {name: "Start the live feed"})).toBeVisible();
});


test.describe("touch monitor", () => {
  test.use({hasTouch: true, isMobile: true});
  test("permission denial is visible in portrait and landscape", async ({page}) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("Denied", "NotAllowedError"); };
  });
  await page.setViewportSize({width: 390, height: 844});
  await page.goto("/live.html");
  await page.getByRole("button", {name: "Start monitoring"}).tap();
  await expect(page.locator("#view-error")).toContainText("Camera access is off");
  await expect(page.locator("#health")).toHaveText("Analysis off");
  await page.setViewportSize({width: 844, height: 390});
  await expect(page.locator("#camera")).toHaveCSS("height", "390px");
  await expect(page.locator("#monitor-toggle")).toBeInViewport();
  await page.locator("#view-error").evaluate(node => { node.hidden = true; });
  await page.locator("#source-pill").tap();
  const sheet = page.locator("#camera-settings");
  await expect(sheet).toHaveAttribute("data-detent", "medium");
  await sheet.locator(".sheet-detent").tap();
  await expect(sheet).toHaveAttribute("data-detent", "large");
  await sheet.locator(".sheet-detent").tap();
  await expect(sheet).toHaveAttribute("data-detent", "compact");
});
});


test("demo feed plays supplied evidence without opening a camera", async ({page}) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => { throw new Error("Demo must not request a camera"); };
  });
  await page.goto("/live.html");
  await page.getByRole("button", {name: "Try demo feed"}).click();
  await expect(page.getByText("Synthetic video · Precomputed evidence")).toBeVisible();
  await expect(page.locator("#demo-count")).toContainText("Estimate");
  await expect.poll(() => page.locator("#demo-video").evaluate(video => video.videoWidth)).toBe(640);
  await page.getByRole("button", {name: "Back to monitor"}).click();
  await expect(page.locator("#demo-feed")).toBeHidden();
  await expect(page.getByRole("button", {name: "Try demo feed"})).toBeFocused();
});
