import { expect, test, type Page } from "@playwright/test";
import { aliceAndBob, button, call, cameras, contact, couple, enter, everybodyLeaves, heard, household, invite, line, look, messages, microphones, moves, noWay, sent } from "./people";

test.afterEach(everybodyLeaves);

/** The page explains itself and has let go of the call. What is heard from now on comes from the next one. */
async function explained(page: Page, title: string) {
  await expect(page.getByRole("heading")).toHaveText(title);
  await expect(button(page, "Call again")).toBeVisible();
  await expect.poll(() => microphones(page)).not.toContain("live");
  // After a failed attempt LiveKit leaves one behind that never connected.
  await expect.poll(() => page.evaluate(() => (window as any).connections
    .filter(({ connectionState }: RTCPeerConnection) => !["new", "closed"].includes(connectionState)).length)).toBe(0);
  await page.evaluate(() => void ((window as any).connections.length = 0));
}
const interrupted = (page: Page) => explained(page, "The call was interrupted");
const live = (page: Page) => expect(page.locator(".side > :not(.ringing) .people li")).toHaveCount(2);
const reconnecting = (page: Page) => page.getByRole("status").getByText("Reconnecting…");
const talk = async (...pages: Page[]) => {
  for (const page of pages) await expect.poll(() => heard(page), { timeout: 25_000 }).toBeGreaterThan(0.0001);
};

/** Holds requests back until it is opened. */
async function hold(page: Page, path: string, which = () => true) {
  let open = () => {};
  let asked = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  const waiting = new Promise<void>((resolve) => (asked = resolve));
  await page.route(path, async (route) => {
    if (!which()) return route.continue();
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
    // On his phone the conversation covers the call. He learns of it there.
    await bob.setViewportSize({ width: 390, height: 844 });
    await button(bob, "Messages").click();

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

test("after a failure of LiveKit a camera is on for everybody or for nobody", async ({ browser }) => {
  test.slow();
  const home = household(18091, 17893);
  let stopMedia = await home.startMedia();
  const stop = await home.start();
  const fails = async () => {
    await stopMedia();
    await expect(reconnecting(alice)).toBeVisible();
    stopMedia = await home.startMedia();
  };
  let alice!: Page;
  try {
    const camera = { permissions: ["microphone", "camera"] };
    alice = await enter(browser, home.invite(), "Alice", camera);
    const bob = await enter(browser, home.invite(), "Bob", camera);
    // While this is closed, LiveKit's words after its first one wait in front of the page.
    let gate: { words: number; opened: Promise<void> } | undefined;
    await alice.routeWebSocket(/\/rtc/, (socket) => {
      let first = true;
      const server = socket.connectToServer();
      server.onMessage(async (word) => {
        const held = first ? undefined : gate;
        first = false;
        if (held) held.words++;
        await held?.opened;
        socket.send(word);
      });
    });
    await look(alice);
    await contact(alice, "Bob").click();
    await call(alice, bob);
    const film = bob.locator("li:not(.self) .film");
    await button(alice, "Turn on camera").click();
    await expect(film).toHaveCount(1);

    // It comes back by itself.
    await fails();
    await talk(alice, bob);
    await expect(film).toHaveCount(1);
    await expect.poll(() => moves(bob)).toBe(true);
    await expect.poll(() => sent(alice)).toEqual([320, 640, 1280]);

    // She turns it off while LiveKit publishes it anew.
    let open = () => {};
    gate = { words: 0, opened: new Promise<void>((resolve) => (open = resolve)) };
    await fails();
    await expect.poll(() => gate!.words, { timeout: 25_000 }).toBeGreaterThan(0);
    await button(alice, "Turn off camera").click();
    gate = undefined;
    open();
    await talk(alice, bob);
    expect(await cameras(alice)).toEqual(["ended"]);
    await expect.poll(() => sent(alice)).toEqual([]);
    await expect(film).toHaveCount(0);
    await button(alice, "Turn on camera").click();
    await expect(film).toHaveCount(1);
    await expect.poll(() => sent(alice)).toEqual([320, 640, 1280]);

    // LiveKit cannot publish it any more.
    await alice.evaluate(() => {
      const { addTransceiver } = RTCPeerConnection.prototype;
      RTCPeerConnection.prototype.addTransceiver = function (track, options) {
        if ((window as any).cameras.includes(track)) throw new Error("no camera any more");
        return addTransceiver.call(this, track, options);
      };
    });
    await fails();
    await expect(alice.getByText("The camera is not available")).toBeVisible({ timeout: 25_000 });
    expect(await cameras(alice)).toEqual(["ended", "ended"]);
    await talk(alice, bob);
    await expect(film).toHaveCount(0);
  } finally {
    await stop();
    await stopMedia();
  }
});

test("whoever is not heard after a failure of LiveKit learns of it", async ({ browser }) => {
  test.slow();
  const home = household(18092, 17896);
  let stopMedia = await home.startMedia();
  const stop = await home.start();
  let alice!: Page;
  /** So many times LiveKit cannot publish her microphone. */
  const refuse = (times: number) => alice.evaluate((times) => void ((window as any).refusals = times), times);
  const fails = async (times: number) => {
    await refuse(times);
    await stopMedia();
    await expect(reconnecting(alice)).toBeVisible();
    stopMedia = await home.startMedia();
  };
  /**
   * LiveKit is back, and the browser has not opened her microphone anew yet. It does when the result is called.
   * She is muted, because LiveKit itself opens only a microphone that is on, and that would come first.
   */
  const holds = async () => {
    await button(alice, "Mute").click();
    await alice.evaluate(() => {
      const { getUserMedia } = navigator.mediaDevices;
      const gate = new Promise((resolve) => ((window as any).open = resolve));
      (window as any).waits = false;
      navigator.mediaDevices.getUserMedia = (options) => {
        (window as any).waits = true;
        return gate.then(() => getUserMedia(options));
      };
    });
    await fails(1);
    await expect.poll(() => alice.evaluate(() => (window as any).waits), { timeout: 25_000 }).toBe(true);
    await expect(reconnecting(alice)).toBeVisible();
    return () => alice.evaluate(() => (window as any).open());
  };
  try {
    alice = await enter(browser, home.invite(), "Alice");
    const bob = await enter(browser, home.invite(), "Bob");
    await alice.evaluate(() => {
      const { addTransceiver } = RTCPeerConnection.prototype;
      RTCPeerConnection.prototype.addTransceiver = function (track, options) {
        if ((window as any).microphones.includes(track) && (window as any).refusals-- > 0) throw new Error("no microphone any more");
        return addTransceiver.call(this, track, options);
      };
    });
    await look(alice);
    await contact(alice, "Bob").click();
    await call(alice, bob);
    await talk(alice, bob);

    await fails(1);
    await talk(alice, bob);
    await expect(reconnecting(alice)).toHaveCount(0);
    await expect(button(alice, "Mute")).toBeVisible();

    await button(alice, "Mute").click();
    await fails(1);
    await talk(alice);
    await expect(reconnecting(alice)).toHaveCount(0);
    expect(await heard(bob)).toBeLessThan(0.0001);
    await button(alice, "Unmute").click();
    await talk(bob);

    // She presses the button while the microphone is on its way back.
    let open = await holds();
    await button(alice, "Unmute").click();
    await open();
    await expect(button(alice, "Mute")).toBeVisible();
    await expect(reconnecting(alice)).toHaveCount(0);
    await talk(bob);
    expect((await microphones(alice)).filter((state) => state === "live")).toHaveLength(1);

    await fails(1000);
    await expect(alice.getByRole("heading")).toHaveText("The call was interrupted", { timeout: 25_000 });
    await expect.poll(() => microphones(alice)).not.toContain("live");
    await refuse(0);
    await button(alice, "Call again").click();
    await button(bob, "Answer").click();
    await talk(alice, bob);

    // She hangs up while the microphone is on its way back.
    open = await holds();
    const before = (await microphones(alice)).length;
    await button(alice, "Hang up").click();
    await open();
    await expect.poll(async () => (await microphones(alice)).length).toBeGreaterThan(before);
    await expect.poll(() => microphones(alice)).not.toContain("live");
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

test("a call that finds no way through the network says so, and works in another network", async ({ browser }) => {
  test.slow();
  const [alice, bob] = await aliceAndBob(browser);
  await noWay(bob, true);
  await button(alice, "Call").click();
  await button(bob, "Answer").click();
  // LiveKit gives the connection 15 seconds.
  await expect(bob.getByRole("heading")).toHaveText("Couldn’t connect the call", { timeout: 25_000 });
  await explained(bob, "Couldn’t connect the call");
  await expect(bob.getByText("Try another network and call again.")).toBeVisible();
  await interrupted(alice);
  await expect(alice.getByText("You can call again or send a message.")).toBeVisible();

  await noWay(bob, false);
  await button(bob, "Call again").click();
  await button(alice, "Answer").click();
  await talk(alice, bob);
});

for (const news of ["comes", "does not come"]) test(`a window whose way in is refused says so when the news ${news}`, async ({ browser }) => {
  const [alice, bob] = await aliceAndBob(browser);
  await bob.clock.install();
  const way = await hold(bob, "**/api/calls/*/join");
  await alice.routeWebSocket(/\/rtc/, (socket) => socket.close());
  await alice.route("**/rtc/**", (route) => route.abort());
  await button(alice, "Call").click();
  await button(bob, "Answer").click();
  await way.waiting;
  const home = await hold(bob, "**/api/home");
  await interrupted(alice);
  const refused = bob.waitForResponse("**/api/calls/*/join");
  way.open();
  expect((await refused).status()).toBe(404);
  await expect.poll(() => microphones(bob)).toEqual(["ended"]);
  if (news === "comes") {
    home.open();
    return interrupted(bob);
  }
  await bob.clock.fastForward(16_000);
  await explained(bob, "No connection to neoEpyks");
});

test("calling again does not wait for the end of the last call", async ({ browser }) => {
  const [alice, bob] = await aliceAndBob(browser);
  await alice.routeWebSocket(/\/rtc/, (socket) => socket.close());
  await alice.route("**/rtc/**", (route) => route.abort());
  const end = await hold(alice, "**/api/calls/*/end");
  await button(alice, "Call").click();
  await button(bob, "Answer").click();
  await interrupted(alice);
  await end.waiting;
  await button(alice, "Call again").click();
  await expect(bob.getByText("Incoming call")).toBeVisible();
  // The end of the first call does not touch the second one.
  const ended = alice.waitForResponse("**/api/calls/*/end");
  end.open();
  await ended;
  await expect(alice.getByText("Calling…")).toBeVisible();
  await button(bob, "Decline").click();
  await expect(messages(alice)).toHaveText(["Today", /^Call ·/, /^Declined/]);
});

for (const then of ["calls again", "waits"]) test(`a caller who never heard that the call began ${then}`, async ({ browser }) => {
  const [alice, bob] = await aliceAndBob(browser);
  let lose = () => {};
  await alice.route("**/api/calls", async (route) => {
    await route.fetch();
    await new Promise<void>((resolve) => (lose = resolve));
    await route.abort();
  });
  const home = await hold(alice, "**/api/home");
  await button(alice, "Call").click();
  await button(bob, "Answer").click();
  await expect(bob.getByText("Waiting for the other person…")).toBeVisible();
  lose();
  await explained(alice, "No connection to neoEpyks");
  if (then === "waits") {
    home.open();
    await interrupted(bob);
    return expect(alice.getByRole("heading")).toHaveText("No connection to neoEpyks");
  }
  await alice.unroute("**/api/calls");
  await button(alice, "Call again").click();
  await button(bob, "Answer").click();
  home.open();
  await talk(alice, bob);
});

test("a call that reaches neod late does not end the one after it", async ({ browser }) => {
  const [alice, bob] = await aliceAndBob(browser);
  let asked = 0;
  const first = await hold(alice, "**/api/calls", () => ++asked === 1);
  await button(alice, "Call").click();
  await first.waiting;
  await button(alice, "Hang up").click();
  await call(alice, bob);
  const answered = alice.waitForResponse("**/api/calls");
  first.open();
  expect((await answered).status()).toBe(409);
  await talk(alice, bob);
});

test("the end of a failed answer does not end the call that came after it", async ({ browser }) => {
  const [alice, bob] = await aliceAndBob(browser);
  await contact(bob, (await alice.locator(".profile bdi").textContent())!).click();
  await bob.route("**/api/calls/*/answer", (route) => route.abort());
  const end = await hold(bob, "**/api/calls/*/end");
  await button(alice, "Call").click();
  await button(bob, "Answer").click();
  await explained(bob, "No connection to neoEpyks");
  await end.waiting;
  await button(bob, "Call again").click(); // it still rings, so this answers
  await talk(alice, bob);
  const ended = bob.waitForResponse("**/api/calls/*/end");
  end.open();
  await ended;
  await talk(alice, bob);
});

test("a window that was refused twice and took the call back keeps it", async ({ browser }) => {
  const [alice, bob] = await aliceAndBob(browser);
  await bob.clock.install();
  let joins = 0;
  const way = await hold(bob, "**/api/calls/*/join", () => ++joins > 1);
  const answers: number[] = [];
  bob.on("response", (response) => void (response.url().endsWith("/join") && answers.push(response.status())));
  await button(alice, "Call").click();
  await button(bob, "Answer").click();
  await way.waiting; // he is in the room and asks whether he may speak
  const news = await hold(bob, "**/api/home");
  const tab = await bob.context().newPage();
  await tab.goto("/");
  await button(tab, "Return to the call").click();
  await expect.poll(() => joins).toBe(3); // LiveKit threw him out, and he asks again
  way.open();
  await expect.poll(() => answers).toEqual([200, 404, 404]);
  await bob.waitForTimeout(200); // the page has read both before it hears where the call is
  expect(await microphones(bob)).toEqual(["ended"]);
  news.open();
  await button(bob, "Return to the call").click();
  await talk(alice, bob);
  for (let i = 0; i < 4; i++) await bob.clock.runFor(5_000);
  await talk(alice, bob);
  await expect(button(tab, "Return to the call")).toBeVisible();
});

test("a call that comes in meanwhile leaves nothing to explain", async ({ browser }) => {
  const [alice] = await couple(browser, "Rosalia", "Tikhon");
  const veronika = await enter(browser, invite(), "Veronika");
  await contact(veronika, "Rosalia").click();
  const late = await hold(alice, "**/api/calls");
  await button(alice, "Call").click();
  await late.waiting;
  await button(veronika, "Call").click();
  await expect(veronika.getByText("Calling…")).toBeVisible();
  const home = alice.waitForResponse("**/api/home");
  await look(alice);
  await home;
  const news = await hold(alice, "**/api/home");
  const refused = alice.waitForResponse("**/api/calls");
  late.open();
  expect((await refused).status()).toBe(409);
  await button(alice, "Decline").click();
  await expect(messages(veronika)).toHaveText(["Today", /^Declined/]);
  await expect(contact(alice, "Tikhon")).toBeVisible();
  news.open();
  await expect(contact(alice, "Tikhon")).toBeVisible();
});

// Bob's page can hear of her call while his own is on its way, or only after his attempt has failed.
for (const news of ["first", "last"]) test(`both call again, one does not come in, and the news of the other call comes ${news}`, async ({ browser }) => {
  const [alice, bob] = await aliceAndBob(browser);
  await contact(bob, (await alice.locator(".profile bdi").textContent())!).click();
  await bob.route("**/api/calls/*/join", (route) => route.abort());
  let failed = () => {};
  const over = new Promise<void>((resolve) => (failed = resolve));
  let told = () => {};
  const rings = new Promise<void>((resolve) => (told = resolve));
  await bob.route("**/api/home", async (route) => {
    const response = await route.fetch();
    const { call } = await response.json();
    if (call && !call.answered) {
      told();
      if (news === "last") await over;
    }
    await route.fulfill({ response });
  });
  const dial = await hold(bob, "**/api/calls");
  await button(bob, "Call").click();
  await dial.waiting;
  await button(alice, "Call").click();
  await rings;
  await bob.waitForTimeout(200);
  dial.open();
  await explained(bob, "No connection to neoEpyks");
  const later = bob.waitForResponse("**/api/home");
  failed();
  await look(bob);
  await later;
  await interrupted(alice);
  await bob.waitForTimeout(500);
  await bob.unroute("**/api/calls/*/join");
  await expect(bob.getByRole("heading")).toHaveText("No connection to neoEpyks");
  await button(bob, "Call again").click();
  await button(alice, "Answer").click();
  await talk(alice, bob);
});

test("a call in another window comes before the explanation of an old one", async ({ browser }) => {
  const [alice, bob] = await couple(browser, "Zinaida", "Platon");
  const tab = await alice.context().newPage();
  await tab.goto("/");
  await noMicrophone(bob);
  await button(alice, "Call").click();
  await button(bob, "Answer").click();
  await interrupted(alice);
  await contact(tab, "Platon").click();
  await button(tab, "Call").click();
  await expect(alice.getByText(/^In a call with Platon/)).toBeVisible();
  await expect(button(alice, "Call again")).toHaveCount(0);
  // Trouble with a call that is already known stays explained.
  await noMicrophone(alice);
  await button(alice, "Return to the call").click();
  await expect(alice.getByRole("heading")).toHaveText("The microphone is not available");
  await look(alice);
  await alice.waitForTimeout(500);
  await expect(alice.getByRole("heading")).toHaveText("The microphone is not available");
});

/** Somebody who comes into the room as this person. LiveKit throws the window out, and it asks whether it may come back. */
async function doubleOf(page: Page) {
  const grant: string = await page.evaluate(async () => {
    const { device, call } = await (await fetch("/api/home")).json();
    const body = JSON.stringify({ page: call.page, attempt: 1 });
    return (await (await fetch(`/api/calls/${call.id}/join`, { method: "POST", headers: { device }, body })).json()).grant;
  });
  return () => page.evaluate((grant) => {
    (window as any).double = new WebSocket(`${location.origin.replace("http", "ws")}/rtc?access_token=${grant}&protocol=15&auto_subscribe=1`);
  }, grant);
}

// No home says that somebody answered, and the next one comes from a server that knows nothing. Some pages are in the call
// by then, the others still ask for their way in.
for (const [i, how] of ["answers", "answers and waits", "calls back at once", "takes the call over", "is let in again"].entries()) {
  test(`a restart right after somebody ${how} is explained`, async ({ browser }) => {
    const home = household(18084 + i);
    let stop = await home.start();
    try {
      const alice = await enter(browser, home.invite(), "Alice");
      const bob = await enter(browser, home.invite(), "Bob");
      for (const [page, other] of [[alice, "Bob"], [bob, "Alice"]] as const) {
        await look(page);
        await contact(page, other).click();
      }
      let page = bob;
      let news: Awaited<ReturnType<typeof hold>>;
      let way: typeof news | undefined;
      if (how.startsWith("answers")) {
        await button(alice, "Call").click();
        await expect(button(bob, "Answer")).toBeVisible();
        news = await hold(bob, "**/api/home");
        if (how !== "answers") way = await hold(bob, "**/api/calls/*/join");
        await button(bob, "Answer").click();
      } else if (how === "calls back at once") {
        news = await hold(bob, "**/api/home");
        way = await hold(bob, "**/api/calls/*/join");
        await button(alice, "Call").click();
        await expect(alice.getByText("Calling…")).toBeVisible();
        await button(bob, "Call").click();
      } else {
        await call(alice, bob);
        if (how === "takes the call over") {
          page = await bob.context().newPage();
          await page.goto(home.address);
          await expect(button(page, "Return to the call")).toBeVisible();
          news = await hold(page, "**/api/home");
          await button(page, "Return to the call").click();
        } else {
          const comeIn = await doubleOf(bob);
          news = await hold(bob, "**/api/home");
          let asked = 0;
          way = await hold(bob, "**/api/calls/*/join", () => ++asked > 1);
          await comeIn();
        }
      }
      await (way ? way.waiting : live(page));
      await stop();
      stop = await home.start();
      way?.open();
      if (way) await expect.poll(() => microphones(bob)).not.toContain("live");
      news.open();
      await interrupted(page);
    } finally {
      await stop();
    }
  });
}
