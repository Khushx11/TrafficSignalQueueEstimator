const {test, expect} = require("@playwright/test");

test("four camera previews can be tiled, pinned and spotlighted", async ({page}) => {
  await page.setViewportSize({width: 1200, height: 800});
  await page.goto("/live.html");
  await page.getByRole("button", {name: "Layouts", exact: true}).click();
  await expect(page.getByText("Start a camera in this monitor or another monitor tab.")).toBeVisible();
  await page.evaluate(() => {
    const channel = new BroadcastChannel("traffic-live-views-v1");
    const preview = document.createElement("canvas").toDataURL("image/jpeg");
    const publish = () => {
      for (const name of ["North", "East", "South", "West"]) {
        channel.postMessage({id: name, device: name, name, preview, approaches: [], timestamp: Date.now()});
      }
    };
    publish();
    setInterval(publish, 250);
  });
  const wall = page.locator("#wall-feeds");
  const tiles = wall.locator("figure");
  await expect(tiles).toHaveCount(4);
  await expect(page.locator("#wall-count")).toHaveText("4 active cameras");
  const boxes = await tiles.evaluateAll(async items => {
    await Promise.all(items.flatMap(item => item.getAnimations().map(animation => animation.finished.catch(() => {}))));
    return items.map(item => {
    const {width, height} = item.getBoundingClientRect();
      return {width, height};
    });
  });
  expect(new Set(boxes.map(box => `${box.width},${box.height}`)).size).toBe(1);
  await page.getByRole("radio", {name: "Sidebar"}).check();
  await tiles.filter({hasText: "East"}).getByRole("button", {name: "Make primary"}).click();
  await expect(wall.locator(".primary-feed")).toContainText("East");
  await expect.poll(async () => {
    const primary = await wall.locator(".primary-feed").boundingBox();
    const small = await tiles.filter({hasText: "North"}).boundingBox();
    return primary.width > small.width;
  }).toBe(true);
  await page.getByRole("radio", {name: "Filmstrip"}).check();
  await expect(wall.locator(".primary-feed")).toContainText("East");
  await page.getByRole("radio", {name: "Spotlight"}).check();
  await expect(tiles).toHaveCount(1);
  await page.getByRole("button", {name: "West", exact: true}).click();
  await expect(tiles).toContainText("West");
  await page.keyboard.press("Escape");
  await expect(page.locator("#view-wall")).toBeHidden();
  await expect(page.getByRole("button", {name: "Layouts", exact: true})).toBeFocused();
});


test("Auto reflows as cameras connect and disconnect", async ({page}) => {
  await page.emulateMedia({reducedMotion: "reduce"});
  await page.setViewportSize({width: 1200, height: 800});
  await page.goto("/live.html");
  await page.getByRole("button", {name: "Layouts", exact: true}).click();
  await page.evaluate(() => {
    const channel = new BroadcastChannel("traffic-live-views-v1");
    const preview = document.createElement("canvas").toDataURL("image/jpeg");
    window.publishWall = count => {
      ["North", "East", "South", "West"].forEach((name, index) => {
        channel.postMessage(index < count
          ? {id: name, device: name, name, preview, approaches: [], timestamp: Date.now()}
          : {id: name, closed: true});
      });
    };
  });
  const wall = page.locator("#wall-feeds");
  for (const [count, layout] of [[1, "single"], [2, "split"], [3, "trio"], [4, "grid"], [3, "trio"], [1, "single"]]) {
    await page.evaluate(count => window.publishWall(count), count);
    await expect(wall).toHaveAttribute("data-layout", layout);
    await expect(wall.locator("figure")).toHaveCount(count);
    expect(await wall.locator("figure").evaluateAll(tiles => tiles.some(tile => tile.getAnimations().length))).toBe(false);
  }
  await page.setViewportSize({width: 390, height: 844});
  await page.evaluate(() => window.publishWall(2));
  await expect(wall).toHaveAttribute("data-layout", "split");
  const [first, second] = await wall.locator("figure").evaluateAll(tiles => tiles.map(tile => tile.getBoundingClientRect().toJSON()));
  expect(first.x).toBe(second.x);
  expect(second.y).toBeGreaterThan(first.y);
});


test("remote recommendation expires without another local inference result", async ({page}) => {
  await page.goto("/live.html");
  await page.evaluate(() => {
    const channel = new BroadcastChannel("traffic-live-views-v1");
    channel.postMessage({id: "east-feed", device: "remote", name: "Remote", timestamp: Date.now(),
      evidenceUntil: Date.now() + 5000,
      preview: document.createElement("canvas").toDataURL("image/jpeg"),
      approaches: [{name: "East", minimum: 12, priorityEligible: true}]});
  });
  await expect(page.locator("#priority")).toContainText("recommend East");
  await expect(page.locator("#priority")).not.toContainText("recommend East");
});

test("source evidence expires while the remote camera preview stays live", async ({page}) => {
  await page.goto("/live.html");
  await page.getByRole("button", {name: "Intersection", exact: true}).click();
  await page.evaluate(() => {
    const channel = new BroadcastChannel("traffic-live-views-v1");
    const evidenceUntil = Date.now() + 1300;
    const preview = document.createElement("canvas").toDataURL("image/jpeg");
    const publish = () => channel.postMessage({
      id: "source", device: "remote", name: "Remote", timestamp: Date.now(), evidenceUntil,
      preview, waiting: true, approaches: [{name: "East", minimum: 12, priorityEligible: true}],
    });
    publish();
    setInterval(publish, 250);
  });
  await expect(page.locator("#priority")).toContainText("recommend East");
  await expect(page.locator("#pedestrian-evidence")).toContainText("Automatic pedestrian call");
  await expect(page.locator("#priority")).not.toContainText("recommend East");
  await expect(page.locator("#pedestrian-evidence")).not.toContainText("Automatic pedestrian call");
  await expect(page.locator("#camera-views img")).toBeVisible();
  await page.getByRole("button", {name: "Preview cycle"}).click();
  await expect(page.locator("#cycle-status")).toContainText("Wait for a fresh result");
});

test("operator can hold and cancel a simulated automatic walk", async ({page}) => {
  await page.goto("/live.html");
  await page.getByRole("button", {name: "Intersection", exact: true}).click();
  await page.evaluate(() => {
    const channel = new BroadcastChannel("traffic-live-views-v1");
    const preview = document.createElement("canvas").toDataURL("image/jpeg");
    const publish = () => channel.postMessage({id: "walk-source", device: "remote", name: "Remote",
      timestamp: Date.now(), evidenceUntil: Date.now() + 2500, preview, waiting: true,
      approaches: [{name: "East", minimum: 12, priorityEligible: true}]});
    publish();
    setInterval(publish, 250);
  });
  await expect(page.locator("#pedestrian-evidence")).toContainText("Automatic pedestrian call");
  const build = page.getByRole("button", {name: "Preview cycle"});
  await build.click();
  await expect(page.locator("#cycle-list li").first()).toContainText("Walk");
  const hold = page.getByLabel("Hold walk requests");
  await hold.check();
  await build.click();
  await expect(page.locator("#cycle-list li").first()).toContainText("East");
  await hold.uncheck();
  await page.getByRole("button", {name: "Cancel pending call"}).click();
  await expect(page.locator("#walk-control-status")).toContainText("cancelled");
  await build.click();
  await expect(page.locator("#cycle-list li").first()).toContainText("East");
});
