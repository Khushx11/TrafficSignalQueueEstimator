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
      const source = document.createElement("canvas");
      source.width = 640;
      source.height = 480;
      const context = source.getContext("2d");
      setInterval(() => context.fillRect(0, 0, source.width, source.height), 50);
      return source.captureStream(20);
    };
  });
  await page.route("**/live-frame", route => route.fulfill({
    json: {lanes: {
      "lane-1": {state: "estimate", count: 11},
      "lane-2": {state: "estimate", count: 14},
    }, tracks: []},
  }));
  await page.setViewportSize({width: 1100, height: 720});
  await page.goto("/live.html");
  await expect(page.locator("video")).toHaveCSS("height", "720px");
  await page.locator("#welcome-start").click();
  await expect.poll(() => page.locator("video").evaluate(video => video.videoWidth)).toBe(640);
  await page.getByRole("button", {name: "Calibrate"}).click();
  const overlay = page.locator("#overlay");
  for (const [x, y] of [[250, 500], [600, 500], [550, 280], [300, 280]]) {
    await overlay.click({position: {x, y}});
  }
  await expect(page.locator("#mark-step")).toContainText("Enter the measured");
  await page.getByRole("button", {name: "Undo point"}).click();
  await expect(page.locator("#mark-step")).toContainText("remaining upstream");
  await overlay.click({position: {x: 300, y: 280}});
  await page.getByLabel("Lane width").fill("4");
  await page.getByLabel("Visible depth").fill("30");
  await page.getByLabel("Approach", {exact: true}).selectOption("North");
  await page.getByRole("button", {name: "Add lane"}).click();
  const submitted = page.waitForRequest(request => {
    const layout = request.headers()["x-live-layout"];
    return layout && JSON.parse(decodeURIComponent(layout)).lanes.length === 2;
  });
  for (const [x, y] of [[660, 245], [930, 245], [880, 160], [690, 160]]) {
    await overlay.click({position: {x, y}});
  }
  await page.getByLabel("Lane width").fill("4");
  await page.getByLabel("Visible depth").fill("30");
  await page.getByLabel("Approach", {exact: true}).selectOption("North");
  await page.getByRole("button", {name: "Done"}).click();
  await submitted;
  await expect(page.locator("#queue")).toHaveText("14");
  await expect(page.locator("#priority")).toContainText("recommend North");
  await page.getByRole("button", {name: "Phases", exact: true}).click();
  await expect(page.locator("#approach-counts")).toHaveText("North · 25");
  await page.getByLabel("Pedestrian crossing request").check();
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
  await page.getByRole("button", {name: "Stop camera"}).click();
  await expect(page.getByRole("heading", {name: "Start the live feed"})).toBeVisible();
});
