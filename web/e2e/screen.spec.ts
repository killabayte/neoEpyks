import { expect, test, type Page } from "@playwright/test";
import { documentTitle } from "../playwright.config";
import { button, everybodyLeaves, heard, links, pair, person } from "./people";

test.afterEach(everybodyLeaves);

const passage =
  "On 14 March the heating was switched off for 36 hours. Flat 27 paid 1,848.60, invoice KX-70915-B. " +
  "Дедушка читает: счёт № 4096 от 12 июля, сумма 1 235,40, оплатить до 30 сентября. ";

/** Opens a page of 14-point text next to the call, as another tab of the same browser. */
async function openDocument(owner: Page): Promise<Page> {
  const page = await owner.context().newPage();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.setContent(`<title>${documentTitle}</title><p style="font: 14pt/1.5 serif">${passage.repeat(20)}</p>`);
  return page;
}

/** Chrome brings the chosen tab to the front, so the owner comes back to the call before showing again. */
async function show(owner: Page): Promise<void> {
  await owner.bringToFront();
  await button(owner, "Show my screen").click();
}

const screen = (page: Page) => page.getByLabel("Alice’s screen", { exact: true });

/** The latest frame that arrived, as a data URL. */
const frame = (page: Page) =>
  screen(page).evaluate((video: HTMLVideoElement) => {
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth || 1;
    canvas.height = video.videoHeight || 1;
    canvas.getContext("2d")!.drawImage(video, 0, 0);
    return canvas.toDataURL();
  });

/** How far a picture is from the original, where 1 is the original at half its size: letters are lost there. */
const blur = (blank: Page, picture: string, original: string) =>
  blank.evaluate(
    async ([picture, original]) => {
      const [width, height] = [1920, 1080];
      const draw = async (source: string, scale = 1) => {
        const image = new Image();
        image.src = source;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = width * scale;
        canvas.height = height * scale;
        canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas;
      };
      const pixels = (canvas: HTMLCanvasElement) => canvas.getContext("2d")!.getImageData(0, 0, width, height).data;
      const exact = pixels(await draw(original!));
      const distance = async (source: string) =>
        pixels(await draw(source)).reduce((sum, value, i) => sum + Math.abs(value - exact[i]!), 0);
      const half = (await draw(original!, 0.5)).toDataURL();
      return (await distance(picture!)) / (await distance(half));
    },
    [picture, original],
  );

test("a document can be read on the other side", async ({ browser, page: blank }) => {
  const [alice, bob] = await pair(browser);
  const letter = await openDocument(alice);
  const original = `data:image/png;base64,${(await letter.screenshot()).toString("base64")}`;

  await show(alice);
  await expect(alice.getByText("You’re sharing your screen")).toBeVisible();
  await expect(screen(bob)).toBeVisible();
  await expect.poll(async () => blur(blank, await frame(bob), original)).toBeLessThan(0.7);
  // Only the full size is sent, so a dip in bandwidth cannot swap it for a small copy.
  const sizes = await alice.evaluate(async () => {
    const reports = await Promise.all(((window as any).connections as RTCPeerConnection[]).map((c) => c.getStats()));
    const sent = reports.flatMap((report) => [...report.values()]).filter((r) => r.type === "outbound-rtp");
    return sent.filter((r) => r.kind === "video").map((r) => r.frameWidth);
  });
  expect(sizes).toEqual([1920]);
  // One presenter at a time.
  await expect(button(bob, "Show my screen")).toHaveCount(0);
});

const endings: [string, (alice: Page, letter: Page) => Promise<void>][] = [
  ["stopping", (alice) => button(alice, "Stop showing").click()],
  ["closing the window", (_, letter) => letter.close()],
  ["leaving", (alice) => button(alice, "Leave").click()],
];
for (const [name, end] of endings) {
  test(`${name} clears the other side, and showing works again`, async ({ browser }) => {
    const [alice, bob] = await pair(browser);
    const letter = await openDocument(alice);
    await show(alice);
    await expect(screen(bob)).toBeVisible();

    await end(alice, letter);
    await expect(screen(bob)).toHaveCount(0);
    await expect(button(bob, "Show my screen")).toBeVisible();

    if (name === "leaving") await button(alice, "Join again").click();
    if (letter.isClosed()) await openDocument(alice);
    await show(alice);
    await expect(screen(bob)).toBeVisible();
  });
}

/** Replaces the browser's picker with an answer that a test cannot give by hand. */
const refuse = (page: Page, message: string) =>
  page.evaluate((message) => {
    navigator.mediaDevices.getDisplayMedia = () => Promise.reject(new DOMException(message, "NotAllowedError"));
  }, message);

test("a closed picker changes nothing, a refusal of the system is explained", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  const failure = alice.getByText("Couldn’t show your screen.");

  await refuse(alice, "Permission denied by system");
  await show(alice);
  await expect(failure).toBeVisible();

  await refuse(alice, "Permission denied");
  await show(alice);
  await expect(failure).toHaveCount(0);
  await expect(button(alice, "Show my screen")).toBeVisible();
  await expect(alice.getByText("You’re sharing your screen")).toHaveCount(0);
  await expect(screen(bob)).toHaveCount(0);
});

test("a window chosen after leaving is released at once", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await openDocument(alice);
  await alice.evaluate(() => {
    const devices = navigator.mediaDevices;
    const pick = devices.getDisplayMedia.bind(devices);
    devices.getDisplayMedia = async (options) => {
      const stream = await pick(options);
      await new Promise((resolve) => Object.assign(window, { capture: stream.getVideoTracks()[0], choose: resolve }));
      return stream;
    };
  });
  const capture = () => alice.evaluate(() => (window as any).capture?.readyState);
  await show(alice);
  await expect.poll(capture).toBe("live");
  await button(alice, "Leave").click();
  await alice.evaluate(() => (window as any).choose());
  await expect.poll(capture).toBe("ended");
  await expect(screen(bob)).toHaveCount(0);
});

test("a browser that cannot capture explains it", async ({ browser }) => {
  const page = await person(browser, links()[0]!);
  await page.addInitScript(() => Reflect.deleteProperty(MediaDevices.prototype, "getDisplayMedia"));
  await page.reload();
  await button(page, "Join the call").click();
  await expect(page.getByText("You can view shared screens here.")).toBeVisible();
  await expect(button(page, "Show my screen")).toHaveCount(0);
});

/** Where the reader is: how large a point of the document appears, and what is in the middle of the view, from 0 to 1. */
const view = (reader: Page) =>
  screen(reader).evaluate((video: HTMLVideoElement) => {
    const picture = video.getBoundingClientRect();
    const frame = video.parentElement!.getBoundingClientRect();
    return {
      scale: picture.width / video.videoWidth,
      whole: picture.width <= frame.width + 1 && picture.height <= frame.height + 1,
      beginning: picture.x >= frame.x - 1 && picture.y >= frame.y - 1,
      x: (frame.x + frame.width / 2 - picture.x) / picture.width,
      y: (frame.y + frame.height / 2 - picture.y) / picture.height,
    };
  });

test("a phone enlarges the document, moves it, turns and fits it again", async ({ browser }) => {
  const phone = { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 };
  const [alice, bob] = await pair(browser, phone);
  await openDocument(alice);
  await show(alice);
  await expect.poll(() => screen(bob).evaluate((video: HTMLVideoElement) => video.videoWidth)).toBe(1920);
  expect(await view(bob)).toMatchObject({ whole: true });

  // Letters of 14 points reach 14 pixels on the phone, close to the size of this page's own text.
  while ((await view(bob)).scale * ((14 * 96) / 72) < 14) await button(bob, "Larger").click();

  expect(await view(bob)).toMatchObject({ whole: false, beginning: true });

  const { x, y, width, height } = (await bob.locator(".frame").boundingBox())!;
  const [middleX, middleY] = [x + width / 2, y + height / 3];
  const touches = await bob.context().newCDPSession(bob);
  const start = await view(bob);
  await touches.send("Input.synthesizeScrollGesture", { x: middleX, y: middleY, xDistance: -120, yDistance: 0 });
  await expect.poll(async () => (await view(bob)).x).toBeGreaterThan(start.x + 0.03);
  const before = await view(bob);
  await button(bob, "Larger").click();
  expect((await view(bob)).x).toBeCloseTo(before.x, 2);
  await button(bob, "Smaller").click();

  // Two fingers move apart, from 80 to 120 pixels.
  for (const [type, half] of [["touchStart", 40], ["touchMove", 50], ["touchMove", 60]] as const) {
    const touchPoints = [-half, half].map((offset, id) => ({ id, x: middleX + offset, y: middleY }));
    await touches.send("Input.dispatchTouchEvent", { type, touchPoints });
  }
  await touches.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect.poll(async () => (await view(bob)).scale).toBeCloseTo(before.scale * 1.5, 2);

  // The same letters of the same size are in the middle after turning the phone and back.
  const upright = await view(bob);
  for (const viewport of [{ width: 740, height: 360 }, phone.viewport]) {
    await bob.setViewportSize(viewport);
    await expect.poll(async () => (await view(bob)).scale).toBeCloseTo(upright.scale, 2);
    expect((await view(bob)).x).toBeCloseTo(upright.x, 1);
  }

  await button(bob, "Whole page").click();
  await expect.poll(async () => (await view(bob)).whole).toBe(true);
});

test("full screen stays while a document comes and goes, and ends with the call", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await openDocument(alice);
  const full = () => bob.evaluate(() => document.fullscreenElement !== null);

  await button(bob, "Full screen").click();
  await expect.poll(full).toBe(true);
  await show(alice);
  await expect(screen(bob)).toBeVisible();
  await bob.bringToFront();
  await button(bob, "Larger").click();
  await expect.poll(() => heard(bob)).toBeGreaterThan(0.0001);
  await button(bob, "Mute").click();
  await expect(button(bob, "Unmute")).toBeVisible();
  expect(await full()).toBe(true);
  await button(bob, "Exit full screen").click();
  await expect.poll(full).toBe(false);

  await button(bob, "Full screen").click();
  await expect.poll(full).toBe(true);
  await alice.bringToFront();
  await button(alice, "Stop showing").click();
  await expect(screen(bob)).toHaveCount(0);
  expect(await full()).toBe(true);
  await bob.bringToFront();
  await button(bob, "Leave").click();
  await expect.poll(full).toBe(false);
});
