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
  const boxes = await tiles.evaluateAll(items => items.map(item => {
    const {width, height} = item.getBoundingClientRect();
    return {width, height};
  }));
  expect(new Set(boxes.map(box => `${box.width},${box.height}`)).size).toBe(1);
  await page.getByRole("radio", {name: "Sidebar"}).check();
  await tiles.filter({hasText: "East"}).getByRole("button", {name: "Make primary"}).click();
  await expect(wall.locator(".primary-feed")).toContainText("East");
  const primary = await wall.locator(".primary-feed").boundingBox();
  const small = await tiles.filter({hasText: "North"}).boundingBox();
  expect(primary.width).toBeGreaterThan(small.width);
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
