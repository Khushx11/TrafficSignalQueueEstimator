const {test, expect} = require("@playwright/test");

test("Android-style phone shares a camera with the desktop over HTTPS", async ({browser, page}) => {
  const monitor = process.env.QUEUE_PAIR_MONITOR;
  test.skip(!monitor, "Start the optional HTTPS phone listener and set QUEUE_PAIR_MONITOR.");
  async function makePhone() {
    const mobile = await browser.newContext({
      ignoreHTTPSErrors: true,
      isMobile: true,
      hasTouch: true,
      viewport: {width: 390, height: 844},
    });
    await mobile.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const camera = document.createElement("canvas");
        camera.width = 640;
        camera.height = 480;
        const context = camera.getContext("2d");
        let tick = 0;
        setInterval(() => {
          context.fillStyle = tick++ % 2 ? "#4e6171" : "#354353";
          context.fillRect(0, 0, camera.width, camera.height);
        }, 50);
        return camera.captureStream(20);
      };
    });
    return mobile;
  }
  const mobile = await makePhone();
  let mobileTwo;
  try {
    await page.goto(monitor);
    await page.locator("#pair").click();
    const started = page.waitForResponse(response => response.url().endsWith("/pair-start"));
    await page.getByRole("button", {name: "Create pairing code"}).click();
    const invite = await (await started).json();
    await expect(page.locator("#pair-code")).toHaveText(/^\d{6}$/);
    await expect(page.locator("#pair-qr")).toHaveAttribute("src", /^data:image\/png;base64,/);
    const phone = await mobile.newPage();
    await phone.goto(invite.manual_url);
    const wrongCode = invite.code === "000000" ? "999999" : "000000";
    await phone.locator("#phone-code").fill(wrongCode);
    await phone.getByRole("button", {name: "Share rear camera"}).tap();
    await expect(phone.locator("#phone-status")).toContainText("Code invalid");
    await phone.goto(invite.url);
    await expect(phone.locator("#phone-code")).toHaveValue(invite.code);
    await phone.getByRole("button", {name: "Share rear camera"}).tap();
    await expect(phone.locator("#phone-status")).toContainText("Phone camera connected");
    await expect(page.locator("#source-name")).toHaveText("Paired phone");
    await expect.poll(() => page.locator("#camera").evaluate(video => video.videoWidth)).toBe(640);
    await expect.poll(() => page.evaluate(async slot => {
      const first = await fetch("/pair-latest", {method: "POST", headers: {"X-Pairing-Slot": slot}});
      const sequence = first.headers.get("X-Frame-Sequence");
      const second = await fetch("/pair-latest", {method: "POST",
        headers: {"X-Pairing-Slot": slot, "X-Last-Frame-Sequence": sequence}});
      return first.headers.get("X-Pairing-Status") === "connected" &&
        second.headers.get("X-Frame-Sequence") === sequence &&
        (await second.arrayBuffer()).byteLength === 0;
    }, invite.slot)).toBe(true);
    const desktopTwo = await page.context().newPage();
    await desktopTwo.goto(monitor);
    await desktopTwo.locator("#pair").click();
    const secondStarted = desktopTwo.waitForResponse(response => response.url().endsWith("/pair-start"));
    await desktopTwo.getByRole("button", {name: "Create pairing code"}).click();
    const secondInvite = await (await secondStarted).json();
    mobileTwo = await makePhone();
    const phoneTwo = await mobileTwo.newPage();
    await phoneTwo.goto(secondInvite.url);
    await phoneTwo.getByRole("button", {name: "Share rear camera"}).tap();
    await expect(desktopTwo.locator("#source-name")).toHaveText("Paired phone");
    await expect(page.locator("#source-name")).toHaveText("Paired phone");
    await page.getByRole("button", {name: "Intersection"}).click();
    await expect(page.locator("#camera-views img")).toBeVisible();
    await expect(page.locator("#camera-views img")).toHaveAttribute("src", /^data:image\/jpeg/);
    await phoneTwo.getByRole("button", {name: "Disconnect"}).tap();
    await expect(desktopTwo.locator("#source-name")).toHaveText("Camera off");
    await expect(page.locator("#source-name")).toHaveText("Paired phone");
    await page.locator("#pair").click();
    await phone.getByRole("button", {name: "Disconnect"}).tap();
    await expect(page.locator("#pair-status")).toContainText("Pairing ended");
    await expect(page.locator("#source-name")).toHaveText("Camera off");
  } finally {
    await mobile.close();
    await mobileTwo?.close();
  }
});
