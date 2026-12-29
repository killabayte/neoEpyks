import { expect, test, type Page } from "@playwright/test";
import { aliceAndBob, allowCamera, button, call, cameras, contact, everybodyLeaves, face, heard, pair, three, voices } from "./people";

test.afterEach(everybodyLeaves);

const film = (page: Page) => page.locator(".film");

/** Whether every picture on the page moves. Chrome's false camera shows a clock. */
const moves = async (page: Page) => {
  const times = () => page.locator("video").evaluateAll((videos: HTMLVideoElement[]) => videos.map((video) => video.getVideoPlaybackQuality().totalVideoFrames));
  const before = await times();
  await page.waitForTimeout(500);
  const after = await times();
  return after.length > 0 && after.every((frames, i) => frames > before[i]!);
};

test("two people see each other, and a camera that is off is off", async ({ browser }) => {
  const [alice, bob] = await aliceAndBob(browser);
  await allowCamera(alice, bob);
  await call(alice, bob);
  for (const page of [alice, bob]) expect(await cameras(page)).toEqual([]); // nobody is filmed without a press
  await button(alice, "Turn on camera").click();
  for (const page of [alice, bob]) {
    await expect(film(page)).toHaveCount(1);
    await expect.poll(() => moves(page)).toBe(true);
  }
  await button(bob, "Turn on camera").click();
  for (const page of [alice, bob]) await expect(film(page)).toHaveCount(2);
  for (const page of [alice, bob]) await expect.poll(() => face(page)).toBe(1280);

  await button(alice, "Turn off camera").click();
  for (const page of [alice, bob]) await expect(film(page)).toHaveCount(1);
  expect(await cameras(alice)).toEqual(["ended"]);
  await button(alice, "Turn on camera").click();
  await expect(film(bob)).toHaveCount(2);
  for (const page of [alice, bob]) expect(await heard(page)).toBeGreaterThan(0.0001);
  await button(bob, "Hang up").click();
  expect(await cameras(bob)).toEqual(["ended"]);
  await expect.poll(() => cameras(alice)).toEqual(["ended", "ended"]);
});

test("without a camera the call goes on", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await button(alice, "Turn on camera").click(); // the browser refuses
  await expect(alice.getByText("The camera is not available")).toBeVisible();
  await expect(film(bob)).toHaveCount(0);
  expect(await heard(bob)).toBeGreaterThan(0.0001);
  await allowCamera(alice);
  await button(alice, "Turn on camera").click();
  await expect(film(bob)).toHaveCount(1);
  await expect(alice.getByText("The camera is not available")).toHaveCount(0);

  // Somebody pulls the plug. Nothing may open a camera again before the next press.
  await alice.evaluate(() => {
    const [camera] = (window as any).cameras as MediaStreamTrack[];
    camera!.stop();
    camera!.dispatchEvent(new Event("ended"));
  });
  await expect(film(bob)).toHaveCount(0);
  await expect(alice.getByText("The camera is not available")).toBeVisible();
  await alice.waitForTimeout(1000);
  expect(await cameras(alice)).toEqual(["ended"]);
  await expect(button(alice, "Turn on camera")).toBeVisible();
});

test("whoever waits for the other person sees only themselves", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await allowCamera(alice);
  await button(alice, "Turn on camera").click();
  await expect(film(bob)).toHaveCount(1);
  await bob.reload();
  await expect(alice.getByText("Waiting for the other person…")).toBeVisible();
  await expect(film(alice)).toHaveCount(1);
  const inside = await alice.locator(".stage").evaluate((stage) => stage.scrollHeight <= stage.clientHeight);
  expect(inside).toBe(true);
  await button(bob, "Return to the call").click();
  await expect(film(bob)).toHaveCount(1);
  await expect(alice.getByText("Waiting for the other person…")).toHaveCount(0);
});

test("a late answer of the browser does not turn the camera on", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await allowCamera(alice);
  const ask = () => alice.evaluate(() => void ((window as any).question = new Promise((resolve) => ((window as any).reply = resolve))));
  const reply = () => alice.evaluate(() => (window as any).reply());
  await ask();
  await button(alice, "Turn on camera").click();
  await button(alice, "Turn off camera").click();
  await reply();
  await expect.poll(() => cameras(alice)).toEqual(["ended"]);
  await ask();
  await button(alice, "Turn on camera").click();
  await button(alice, "Hang up").click();
  await reply();
  await expect.poll(() => cameras(alice)).toEqual(["ended", "ended"]);
  await expect(film(bob)).toHaveCount(0);
});

test("three people see each other, and whoever joins later sees them all", async ({ browser }) => {
  const [[papa, mama, brother], names, family] = await three(browser);
  await allowCamera(papa, mama, brother);
  await button(papa, "New group").click();
  await papa.getByLabel("Group name").fill(family);
  for (const name of names.slice(1)) await papa.getByRole("checkbox", { name }).check();
  await button(papa, "Create group").click();
  await contact(brother, family).click();
  await button(papa, "Call").click();
  await button(mama, "Answer").click();
  await button(brother, "Decline").click();
  for (const page of [papa, mama]) await button(page, "Turn on camera").click();
  for (const page of [papa, mama]) await expect(film(page)).toHaveCount(2);
  await button(brother, "Join the call").click();
  await expect(film(brother)).toHaveCount(2);
  await button(brother, "Turn on camera").click();
  for (const page of [papa, mama, brother]) {
    await expect(film(page)).toHaveCount(3);
    await expect.poll(() => moves(page)).toBe(true);
    await expect.poll(() => voices(page)).toBe(2);
  }
  await button(mama, "Hang up").click();
  for (const page of [papa, brother]) await expect(film(page)).toHaveCount(2);
});
