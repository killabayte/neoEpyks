import { expect, test, type Page } from "@playwright/test";
import { aliceAndBob, button, call, contact, enter, everybodyLeaves, heard, household, line, look, messages } from "./people";

test.afterEach(everybodyLeaves);

const interrupted = (page: Page) => expect(page.getByRole("heading")).toHaveText("The call was interrupted");
const reconnecting = (page: Page) => page.getByRole("status").getByText("Reconnecting…");
const talk = async (...pages: Page[]) => {
  for (const page of pages) await expect.poll(() => heard(page), { timeout: 25_000 }).toBeGreaterThan(0.0001);
};

/** Holds requests back until it is opened. */
async function hold(page: Page, path: string) {
  let open = () => {};
  let asked = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  const waiting = new Promise<void>((resolve) => (asked = resolve));
  await page.route(path, async (route) => {
    asked();
    await opened;
    await route.continue();
  });
  return { open, waiting };
}

/** From now on the page gets no microphone. */
const noMicrophone = (page: Page) => page.evaluate(() => {
  navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("", "NotAllowedError"));
});

test("a short failure of LiveKit heals, and after a long one both can call again", async ({ browser }) => {
  test.slow();
  const home = household(18082, 17890);
  let stopMedia = await home.startMedia();
  const stop = await home.start();
  try {
    const alice = await enter(browser, home.invite(), "Alice");
    const bob = await enter(browser, home.invite(), "Bob");
    await look(alice);
    await contact(alice, "Bob").click();
    await alice.clock.install();
    await call(alice, bob);

    await stopMedia();
    for (const page of [alice, bob]) await expect(reconnecting(page)).toBeVisible();
    stopMedia = await home.startMedia();
    await talk(alice, bob);
    for (const page of [alice, bob]) await expect(reconnecting(page)).toHaveCount(0);

    await stopMedia();
    await expect(reconnecting(alice)).toBeVisible();
    // Only Alice's page runs through its attempts, Bob hears of it from neod.
    await expect(async () => {
      await alice.clock.runFor(3_000);
      await expect(button(alice, "Call again")).toBeVisible({ timeout: 100 });
    }).toPass();
    for (const page of [alice, bob]) await interrupted(page);
    stopMedia = await home.startMedia();
    await button(bob, "Call again").click();
    await button(alice, "Answer").click();
    await talk(alice, bob);
  } finally {
    await stop();
    await stopMedia();
  }
});

test("a restart of neod ends the call, and one press begins the next", async ({ browser }) => {
  test.slow();
  const home = household(18083);
  let stop = await home.start();
  const restart = async () => {
    await stop();
    stop = await home.start();
  };
  try {
    const alice = await enter(browser, home.invite(), "Alice");
    const bob = await enter(browser, home.invite(), "Bob");
    await look(alice);
    await contact(alice, "Bob").click();
    await call(alice, bob);

    await restart();
    for (const page of [alice, bob]) await interrupted(page);
    // Both press the button at the same moment.
    const news = await Promise.all([alice, bob].map((page) => hold(page, "**/api/home")));
    await Promise.all([alice, bob].map((page) => button(page, "Call again").click()));
    for (const { open } of news) open();
    await talk(alice, bob);

    // Bob is faster: Alice hears of his next call before she hears that the last one is over.
    const late = await hold(alice, "**/api/home");
    await restart();
    await interrupted(bob);
    await button(bob, "Call again").click();
    await expect(bob.getByText("Calling…")).toBeVisible();
    late.open();
    await expect(alice.getByText("Incoming call")).toBeVisible();
    await button(alice, "Decline").click();
    // Nothing is left to explain.
    await expect(messages(alice).last()).toHaveText(/^Declined/);
    await expect(messages(bob).last()).toHaveText(/^Declined/);
    await call(bob, alice);

    // Bob hangs up while nobody answers. He knows why the call is over, Alice does not.
    await stop();
    await button(bob, "Hang up").click();
    await expect(messages(bob)).not.toHaveCount(0);
    await expect(button(alice, "Hang up")).toBeVisible();
    stop = await home.start();
    await interrupted(alice);
    await expect(contact(bob, "Alice")).toBeVisible();
    await button(alice, "Back to the conversation").click();
    await expect(contact(alice, "Bob")).toBeVisible();
  } finally {
    await stop();
  }
});

for (const how of ["hangs up", "breaks"] as const) {
  test(`a page without a line to neod learns later that the other side ${how}`, async ({ browser }) => {
    const [alice, bob] = await aliceAndBob(browser);
    const net = await line(bob);
    await call(alice, bob);
    await net.disconnect();
    await talk(alice, bob); // the sound does not need it
    if (how === "hangs up") await button(alice, "Hang up").click();
    else {
      await alice.reload();
      await noMicrophone(alice);
      await button(alice, "Return to the call").click();
      await expect(alice.getByRole("heading")).toHaveText("The microphone is not available");
    }
    await expect(bob.getByText("Waiting for the other person…")).toBeVisible();
    await net.connect();
    if (how === "breaks") return interrupted(bob);
    await expect(messages(bob)).toHaveText(["Today", /^Call ·/]);
  });
}

test("a caller learns that the call broke before it began", async ({ browser }) => {
  const [alice, bob] = await aliceAndBob(browser);
  await noMicrophone(bob);
  await button(alice, "Call").click();
  await expect(alice.getByText("Calling…")).toBeVisible();
  // Alice never hears that somebody answered.
  const news = await hold(alice, "**/api/home");
  const over = bob.waitForResponse("**/api/calls/*/end");
  await button(bob, "Answer").click();
  await over;
  news.open();
  await interrupted(alice);
  await expect(bob.getByRole("heading")).toHaveText("The microphone is not available");

  // Whoever is called again does not need the explanation any more.
  await button(alice, "Call again").click();
  await button(bob, "Decline").click();
  await expect(bob.getByRole("heading", { name: "The microphone" })).toHaveCount(0);
  await expect(messages(alice).last()).toHaveText(/^Declined/);
});

test("a window whose way in is refused explains what happened", async ({ browser }) => {
  const [alice, bob] = await aliceAndBob(browser);
  const way = await hold(bob, "**/api/calls/*/join");
  await alice.routeWebSocket(/\/rtc/, (socket) => socket.close());
  await alice.route("**/rtc/**", (route) => route.abort());
  await button(alice, "Call").click();
  await button(bob, "Answer").click();
  await way.waiting;
  const news = await hold(bob, "**/api/home");
  await interrupted(alice);
  const refused = bob.waitForResponse("**/api/calls/*/join");
  way.open();
  expect((await refused).status()).toBe(404);
  news.open();
  await interrupted(bob);
});

test("calling again waits until the server knows the end of the last call", async ({ browser }) => {
  const [alice, bob] = await aliceAndBob(browser);
  await alice.clock.install();
  await alice.routeWebSocket(/\/rtc/, (socket) => socket.close());
  await alice.route("**/rtc/**", (route) => route.abort());
  const calls: string[] = [];
  alice.on("request", (request) => void (request.url().endsWith("/api/calls") && calls.push(request.url())));
  const end = await hold(alice, "**/api/calls/*/end");
  await button(alice, "Call").click();
  await button(bob, "Answer").click();
  await interrupted(alice);
  await end.waiting;

  await button(alice, "Call again").click();
  await expect(alice.getByText("Connecting…")).toBeVisible();
  await expect(async () => {
    await alice.clock.fastForward(5_000);
    await expect(alice.getByRole("heading")).toHaveText("No connection to neoEpyks", { timeout: 100 });
  }).toPass();
  expect(calls).toHaveLength(1);

  await alice.unroute("**/rtc/**");
  await button(alice, "Call again").click();
  await expect(alice.getByText("Connecting…")).toBeVisible();
  end.open();
  await expect(bob.getByText("Incoming call")).toBeVisible();
  await button(bob, "Decline").click();
  await expect(messages(alice).last()).toHaveText(/^Declined/);
});
