import { expect, test, type Page, type Request, type Route, type WebSocketRoute } from "@playwright/test";
import { aliceAndBob, allowCamera, button, call, everybodyLeaves, face, field, fresh, heard, line, look, openDocument, pair, screen, sent, show, three, voices } from "./people";

test.afterEach(everybodyLeaves);

/** The latest frame that arrived, as a data URL. */
const frame = (page: Page, of?: string) =>
  screen(page, of).evaluate((video: HTMLVideoElement) => {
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

test("a document can be read on the other side", async ({ browser }) => {
  const blank = await (await fresh(browser)).newPage();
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
});

const endings: [string, (alice: Page, letter: Page) => Promise<void>][] = [
  ["stopping", (alice) => button(alice, "Stop showing").click()],
  ["closing the window", (_, letter) => letter.close()],
  ["hanging up", (alice) => button(alice, "Hang up").click()],
];
for (const [name, end] of endings) {
  test(`${name} clears the other side, and showing works again`, async ({ browser }) => {
    const [alice, bob] = await pair(browser);
    const letter = await openDocument(alice);
    await show(alice);
    await expect(screen(bob)).toBeVisible();

    await end(alice, letter);
    await expect(screen(bob)).toHaveCount(0);

    if (name === "hanging up") await call(alice, bob);
    await expect(button(bob, "Show my screen")).toBeVisible();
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

test("a window chosen after the call is released at once", async ({ browser }) => {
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
  await button(alice, "Hang up").click();
  await alice.evaluate(() => (window as any).choose());
  await expect.poll(capture).toBe("ended");
  await expect(screen(bob)).toHaveCount(0);
});

test("a browser that cannot capture explains it", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await button(bob, "Hang up").click();
  await bob.addInitScript(() => Reflect.deleteProperty(MediaDevices.prototype, "getDisplayMedia"));
  await bob.reload();
  await call(alice, bob);
  await expect(bob.getByText("You can view shared screens here.")).toBeVisible();
  await expect(button(bob, "Show my screen")).toHaveCount(0);
});

/** Remembers the captures that the page began. */
const watchCaptures = (page: Page) => page.evaluate(() => {
  const all: MediaStreamTrack[] = ((window as any).captures = []);
  const devices = navigator.mediaDevices;
  const pick = devices.getDisplayMedia.bind(devices);
  devices.getDisplayMedia = async (options) => {
    const stream = await pick(options);
    all.push(...stream.getTracks());
    return stream;
  };
});
const captures = (page: Page) => page.evaluate(() => (window as any).captures.map((track: MediaStreamTrack) => track.readyState));
const sharing = (page: Page) => page.getByText("You’re sharing your screen");

/** The account that has the turn, and the last screen that was shown, as the server knows them. */
const presenter = (page: Page) => page.evaluate(async () => (await (await fetch("/api/home")).json()).call.presenter);
const latest = (page: Page) => page.evaluate(async () => (await (await fetch("/api/home")).json()).call.show);

/** Holds the page's requests for a turn, or the answers to them, until the returned function is called. */
async function hold(page: Page, what: "requests" | "answers") {
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let arrived = () => {};
  const held = new Promise<void>((resolve) => (arrived = resolve));
  let done = () => {};
  const handled = new Promise<void>((resolve) => (done = resolve));
  const handler = async (route: Route) => {
    if (!route.request().postDataJSON().to) return route.continue(); // it gives the turn back
    const response = what === "answers" ? await route.fetch() : undefined;
    arrived();
    await released;
    await (response ? route.fulfill({ response }) : route.continue());
    done();
  };
  await page.route("**/api/calls/*/show", handler);
  return { held, release: async () => {
    release();
    await handled;
    await page.unroute("**/api/calls/*/show", handler);
  } };
}

/** Before a call: LiveKit can be made to hear late what the page says, for example that a screen is gone. */
async function slowLiveKit(page: Page) {
  const waiting: (string | Buffer)[] = [];
  let late = false;
  let send = (_: string | Buffer) => {};
  await page.routeWebSocket(/\/rtc/, (socket) => {
    const server = socket.connectToServer();
    send = (message) => server.send(message);
    socket.onMessage((message) => late ? void waiting.push(message) : send(message));
  });
  return {
    wait: () => void (late = true),
    goOn: () => {
      late = false;
      for (const message of waiting.splice(0)) send(message);
    },
  };
}

test("two people take turns", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await openDocument(alice);
  for (const page of [alice, bob]) await watchCaptures(page);
  await show(alice);
  await expect(screen(bob)).toBeVisible();

  await show(bob);
  await expect(screen(alice, "Bob")).toBeVisible();
  await expect(sharing(alice)).toHaveCount(0);
  await expect(sharing(bob)).toBeVisible();
  await expect(screen(bob)).toHaveCount(0);
  expect(await captures(alice)).toEqual(["ended"]);

  // She opens the picker and closes it again: nothing changes.
  await alice.evaluate(() => {
    const devices = navigator.mediaDevices;
    const pick = devices.getDisplayMedia;
    devices.getDisplayMedia = () => {
      devices.getDisplayMedia = pick;
      return Promise.reject(new DOMException("Permission denied", "NotAllowedError"));
    };
  });
  await show(alice);
  await expect(screen(alice, "Bob")).toBeVisible();
  await expect(sharing(bob)).toBeVisible();

  await show(alice);
  await expect(screen(bob)).toBeVisible();
  expect(await captures(bob)).toEqual(["ended"]);
  await button(alice, "Stop showing").click();
  for (const [page, of] of [[alice, "Bob"], [bob, "Alice"]] as const) {
    await expect(screen(page, of)).toHaveCount(0);
    await expect(sharing(page)).toHaveCount(0);
    await expect(button(page, "Show my screen")).toBeVisible();
  }
  expect(await captures(alice)).toEqual(["ended", "ended"]);
});

test("if both begin at the same moment, one screen is shown", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await openDocument(alice);
  for (const page of [alice, bob]) await watchCaptures(page);
  for (let round = 1; round <= 3; round++) {
    const both = [await hold(alice, "requests"), await hold(bob, "requests")];
    for (const page of [alice, bob]) await show(page);
    await Promise.all(both.map(({ held }) => held));
    await Promise.all(both.map(({ release }) => release()));
    const live = async () => (await Promise.all([alice, bob].map(captures))).map((all) => all.at(-1) === "live");
    await expect.poll(async () => (await live()).filter(Boolean).length).toBe(1);
    const [winner, loser, name] = (await live())[0] ? [alice, bob, "Alice"] : [bob, alice, "Bob"];
    await expect(screen(loser, name)).toBeVisible();
    await expect(sharing(winner)).toBeVisible();
    await expect(sharing(loser)).toHaveCount(0);
    await button(winner, "Stop showing").click();
    await expect(screen(loser, name)).toHaveCount(0);
    expect(await captures(winner)).toHaveLength(round);
  }
});

test("an answer that comes late does not bring an old screen back", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await openDocument(alice);
  await watchCaptures(alice);
  // Alice has the turn and does not hear of it, nor that Bob took it from her.
  await alice.route("**/api/home", (route) => route.abort());
  const answers = await hold(alice, "answers");
  // Bob has to know of her turn, or he began too early and does not get his.
  const told = bob.waitForResponse(async (response) => response.url().endsWith("/api/home") && !!(await response.json()).call?.show);
  await show(alice);
  await answers.held;
  await told;
  await show(bob);
  await expect(sharing(bob)).toBeVisible();
  await alice.unroute("**/api/home");
  await answers.release();
  await expect.poll(() => captures(alice)).toEqual(["ended"]);
  await expect(screen(alice, "Bob")).toBeVisible();
  await expect(sharing(bob)).toBeVisible();
});

test("an old screen that LiveKit still has is not taken for the new one", async ({ browser }) => {
  const [alice, bob] = await aliceAndBob(browser);
  const livekit = await slowLiveKit(alice);
  await call(alice, bob);
  await openDocument(alice);
  await show(alice);
  await expect(screen(bob)).toBeVisible();
  livekit.wait(); // that the first screen is gone, and that there is a second one
  await button(alice, "Stop showing").click();
  await expect(screen(bob)).toHaveCount(0);
  await show(alice);
  await expect(sharing(alice)).toBeVisible();
  await bob.waitForTimeout(1000);
  await expect(screen(bob)).toHaveCount(0);
  livekit.goOn();
  await expect(screen(bob)).toBeVisible();
});

test("a screen that was replaced does not come back", async ({ browser }) => {
  const [alice, bob] = await aliceAndBob(browser);
  const livekit = await slowLiveKit(alice);
  await call(alice, bob);
  await openDocument(alice);
  await show(alice);
  await expect(screen(bob)).toBeVisible();
  livekit.wait(); // that her screen is gone

  // Bob hears late what was true before he took over, and nothing after that.
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let homes = 0;
  await bob.route("**/api/home", async (route) => {
    if (homes++) return route.abort();
    const response = await route.fetch();
    await released;
    await route.fulfill({ response });
  });
  await look(bob);
  await expect.poll(() => homes).toBe(1);
  await show(bob);
  await expect(sharing(bob)).toBeVisible();
  await button(bob, "Stop showing").click();
  await expect(sharing(bob)).toHaveCount(0);
  await expect(screen(bob)).toHaveCount(0);
  release();
  await expect.poll(() => homes).toBeGreaterThan(1);
  await bob.waitForTimeout(500);
  await expect(screen(bob)).toHaveCount(0);
  await show(bob); // his page still knows whose screen was the last one
  await expect(sharing(bob)).toBeVisible();
});

for (const how of ["the window closes", "the person stops"]) {
  test(`if ${how} before the server gives the turn, nobody has it`, async ({ browser }) => {
    const [alice, bob] = await aliceAndBob(browser);
    const livekit = await slowLiveKit(bob);
    await call(alice, bob);
    const letter = await openDocument(alice);
    await watchCaptures(alice);
    await show(bob);
    await expect(screen(alice, "Bob")).toBeVisible();
    const before = await latest(bob);
    // Every change of who speaks draws the page again and would hide a mistake. The quality of the connection does it, too.
    for (const page of [alice, bob]) await button(page, "Mute").click();
    await expect(alice.locator(".roster .muted")).toHaveCount(2);
    await expect(alice.locator(".roster [aria-current]")).toHaveCount(0);
    livekit.wait(); // that his screen is gone
    // Only the answer to her request can tell her that the server gave her the turn.
    await alice.route("**/api/home", (route) => route.abort());
    const requests = await hold(alice, "requests");
    await show(alice);
    await requests.held;
    await expect(sharing(alice)).toHaveCount(0);
    if (how === "the person stops") await button(alice, "Stop showing").click();
    else await letter.close();
    await expect.poll(() => captures(alice)).toEqual(["ended"]);
    await expect(button(alice, "Show my screen")).toBeVisible();
    await expect(screen(alice, "Bob")).toBeVisible();
    await requests.release();
    await expect.poll(() => latest(bob)).not.toBe(before);
    await expect(screen(alice, "Bob")).toHaveCount(0, { timeout: 1000 });
    await expect.poll(() => presenter(bob)).toBeUndefined();
    await expect(screen(bob)).toHaveCount(0);
    await expect(sharing(alice)).toHaveCount(0);
  });
}

test("a request that reaches the server after the page gave up leaves nobody with the turn", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await openDocument(alice);
  let request: Request | undefined;
  await alice.route("**/api/calls/*/show", (route) => {
    request = route.request();
    return route.abort();
  }, { times: 1 });
  await show(alice);
  await expect(alice.getByText("Couldn’t show your screen")).toBeVisible();
  expect((await alice.request.fetch(request!)).status()).toBe(200);
  await expect.poll(() => latest(bob)).toMatch(/./);
  await expect.poll(() => presenter(bob)).toBeUndefined();
});

test("stopping reaches the server in the end", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await openDocument(alice);
  await show(alice);
  await expect(screen(bob)).toBeVisible();
  await alice.route("**/api/home", (route) => route.abort());
  let attempts = 0;
  await alice.route("**/api/calls/*/show", (route) => attempts++ < 2 ? route.abort() : route.continue());
  await button(alice, "Stop showing").click();
  await expect.poll(() => presenter(bob)).toBeUndefined();
  expect(attempts).toBeGreaterThanOrEqual(3); // a home from before can be a reason to say it once more
});

test("a late answer does not keep a screen that was replaced", async ({ browser }) => {
  const [alice, bob] = await aliceAndBob(browser);
  const net = await line(alice);
  await watchCaptures(alice);
  await call(alice, bob);
  await openDocument(alice);
  const answers = await hold(alice, "answers");
  await show(alice);
  await expect(sharing(alice)).toBeVisible(); // a home told her
  net.mute();
  await show(bob);
  await expect(sharing(bob)).toBeVisible();
  // She asks who shows now, but the answer to her own first request comes before the one to this, and then nothing.
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let homes = 0;
  await alice.route("**/api/home", async (route) => {
    if (homes++) return route.abort();
    const response = await route.fetch();
    await released;
    await route.fulfill({ response });
  });
  net.say("changed");
  await expect.poll(() => homes).toBe(1);
  await answers.release();
  release();
  await expect.poll(() => captures(alice)).toEqual(["ended"]);
  await expect(sharing(alice)).toHaveCount(0);
});

test("a lost answer does not matter", async ({ browser }) => {
  const [alice, bob] = await pair(browser);
  await openDocument(alice);
  await alice.route("**/api/calls/*/show", async (route) => {
    await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.abort();
  }, { times: 1 });
  await show(alice);
  await expect(screen(bob)).toBeVisible();
  await alice.waitForTimeout(1500);
  await expect(screen(bob)).toBeVisible();
  await expect(sharing(alice)).toBeVisible();
});

test("a broken connection and a reload end the showing for good", async ({ browser }) => {
  const [alice, bob] = await aliceAndBob(browser);
  let livekit: WebSocketRoute | undefined;
  await alice.routeWebSocket(/\/rtc/, (socket) => {
    livekit = socket;
    socket.connectToServer();
  });
  await call(alice, bob);
  await openDocument(alice);
  await watchCaptures(alice);
  await show(alice);
  await expect(screen(bob)).toBeVisible();
  // What LiveKit says when a page has to connect anew: SignalResponse { leave { action: RECONNECT } }.
  livekit!.send(Buffer.from("42021802", "hex"));
  await expect.poll(() => captures(alice)).toEqual(["ended"]);
  await expect(screen(bob)).toHaveCount(0);
  await expect(alice.getByText("Reconnecting")).toHaveCount(0);
  await expect.poll(() => heard(bob)).toBeGreaterThan(0.0001); // she can still be heard
  expect(await captures(alice)).toEqual(["ended"]);

  await show(alice);
  await expect(screen(bob)).toBeVisible();
  await alice.reload();
  await watchCaptures(alice);
  await button(alice, "Return to the call").click();
  await expect(screen(bob)).toHaveCount(0);
  await expect(button(alice, "Show my screen")).toBeVisible();
  await expect.poll(() => heard(bob)).toBeGreaterThan(0.0001);
  await expect(screen(bob)).toHaveCount(0);
  expect(await captures(alice)).toEqual([]);
});

test("a presenter whom LiveKit lost leaves no still picture", async ({ browser }) => {
  const [alice, bob] = await aliceAndBob(browser);
  let sid = "";
  await alice.routeWebSocket(/\/rtc/, (socket) => {
    const server = socket.connectToServer();
    server.onMessage((message) => {
      sid ||= /PA_\w{12}/.exec(message.toString("latin1"))?.[0] ?? ""; // her own comes first
      socket.send(message);
    });
  });
  let livekit: WebSocketRoute | undefined;
  await bob.routeWebSocket(/\/rtc/, (socket) => {
    livekit = socket;
    socket.connectToServer();
  });
  await call(alice, bob);
  await openDocument(alice);
  await show(alice);
  await expect(screen(bob)).toBeVisible();
  await bob.bringToFront();
  await button(bob, "Draw on the shared screen").click();
  const { x, y } = (await screen(bob).boundingBox())!;
  await bob.mouse.move(x + 50, y + 50);
  await bob.mouse.down();
  await bob.mouse.move(x + 150, y + 50);
  // What Alice has on top of her document: how many lines, how many are ready, and which cursors she can see.
  const onTop = () => alice.evaluate(() => {
    const { document, innerWidth, innerHeight } = documentPictureInPicture.window;
    const [lines, ready] = [".trace", ".trace.done"].map((what) => document.querySelectorAll(what).length);
    const visible = [...document.querySelectorAll(".cursor")].map((cursor) => {
      const { x, y } = cursor.getBoundingClientRect();
      return x >= 0 && x <= innerWidth && y >= 0 && y <= innerHeight;
    });
    return { lines, ready, visible };
  });
  await expect(bob.locator(".trace")).toHaveCount(1);
  await expect.poll(onTop).toEqual({ lines: 1, ready: 0, visible: [true] });
  // SignalResponse { connection_quality { updates { participant_sid, quality } } }
  const quality = (value: string) =>
    livekit!.send(Buffer.concat([Buffer.from("62150a130a0f", "hex"), Buffer.from(sid), Buffer.from(value, "hex")]));
  quality("1003"); // lost
  await expect(screen(bob)).toHaveCount(0);
  await expect(bob.getByText("Reconnecting…")).toBeVisible();
  await expect(button(bob, "Show my screen")).toBeVisible();
  await expect.poll(onTop).toMatchObject({ ready: 1, visible: [] }); // his hand has let go of it
  quality("1002"); // excellent
  await expect(screen(bob)).toBeVisible();
  await expect(bob.locator(".trace")).toHaveCount(0); // that line went with the picture
  await bob.mouse.up();
  const { width, height } = (await screen(bob).boundingBox())!;
  await bob.mouse.move(x + width - 20, y + height - 20);
  await expect.poll(async () => (await onTop()).visible).toEqual([true]);
  await expect(bob.getByText("Reconnecting…")).toHaveCount(0);
});

for (const how of ["a broken line", "a silent line", "no answers"]) test(`with ${how} a screen is not shown for long`, async ({ browser }) => {
  const [alice, bob] = await aliceAndBob(browser);
  await alice.clock.install();
  const net = await line(alice);
  await watchCaptures(alice);
  await call(alice, bob);
  await openDocument(alice);
  await show(alice);
  await expect(screen(bob)).toBeVisible();
  net.mute();
  // In small steps: LiveKit has a clock of its own, and takes a big one for a broken connection.
  const pass = async (seconds: number) => {
    for (let i = 0; i < seconds; i += 5) {
      await alice.clock.fastForward(5000);
      await alice.waitForTimeout(100);
    }
  };
  const alive = async () => {
    net.say("alive");
    await alice.waitForTimeout(200);
  };
  // As long as the server says that nothing changed, all is well.
  for (let i = 0; i < 3; i++) {
    await pass(20);
    await alive();
  }
  if (how === "a broken line") await net.disconnect();
  if (how === "no answers") {
    await alice.route("**/api/home", (route) => route.abort());
    net.say("changed");
  }
  await pass(20);
  if (how === "no answers") await alive();
  expect(await captures(alice)).toEqual(["live"]);
  await pass(15);
  await expect.poll(() => captures(alice)).toEqual(["ended"]);
  await expect(screen(bob)).toHaveCount(0);
  if (how !== "no answers") return;
  await show(alice); // the server gives her the turn, and then she hears nothing again
  await expect(sharing(alice)).toBeVisible();
  await pass(20);
  expect(await captures(alice)).toEqual(["ended", "live"]);
  await pass(15);
  await expect.poll(() => captures(alice)).toEqual(["ended", "ended"]);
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

test("a document can be read next to cameras", async ({ browser }) => {
  test.slow();
  const blank = await (await fresh(browser)).newPage();
  const [alice, bob] = await pair(browser);
  await allowCamera(alice, bob);
  for (const page of [alice, bob]) await button(page, "Turn on camera").click();
  for (const page of [alice, bob]) await expect(page.locator(".film")).toHaveCount(2);
  for (const page of [alice, bob]) {
    await expect.poll(() => face(page), { timeout: 20_000 }).toBeGreaterThanOrEqual(640);
    await expect.poll(() => sent(page)).toEqual([320, 640, 1280]);
  }

  const letter = await openDocument(alice);
  const original = `data:image/png;base64,${(await letter.screenshot()).toString("base64")}`;
  await show(alice);
  await expect(screen(bob)).toBeVisible();
  await expect.poll(async () => blur(blank, await frame(bob), original)).toBeLessThan(0.7);
  // The faces get smaller for the document, on both sides, and the voices stay.
  // Not only the way to the reader has to be free, but above all the one from the person who shows the document.
  for (const page of [alice, bob]) {
    await expect.poll(() => face(page)).toBe(320);
    await expect.poll(() => sent(page), { timeout: 20_000 }).toEqual([320]);
  }
  for (const page of [alice, bob]) expect(await heard(page)).toBeGreaterThan(0.0001);
  await bob.bringToFront();
  await button(bob, "Turn off camera").click();
  await button(bob, "Turn on camera").click(); // a new one is small as well
  await expect.poll(() => face(alice)).toBe(320);
  await expect(screen(bob)).toBeVisible();

  await alice.bringToFront();
  await button(alice, "Stop showing").click();
  await expect(screen(bob)).toHaveCount(0);
  for (const page of [alice, bob]) {
    await expect.poll(() => face(page), { timeout: 20_000 }).toBeGreaterThanOrEqual(640);
    await expect.poll(() => sent(page)).toEqual([320, 640, 1280]);
  }
});

test("two people read a document, and one of them has no camera", async ({ browser }) => {
  test.slow();
  const blank = await (await fresh(browser)).newPage();
  const [[papa, mama, brother], names, family] = await three(browser);
  await allowCamera(papa, mama);
  await button(papa, "New group").click();
  await papa.getByLabel("Group name").fill(family);
  for (const name of names.slice(1)) await papa.getByRole("checkbox", { name }).check();
  await button(papa, "Create group").click();
  await button(papa, "Call").click();
  for (const page of [mama, brother]) await button(page, "Answer").click();
  for (const page of [papa, mama, brother]) await button(page, "Turn on camera").click();
  await expect(brother.getByText("The camera is not available")).toBeVisible();
  for (const page of [papa, mama, brother]) await expect(page.locator(".film")).toHaveCount(2);

  const letter = await openDocument(papa);
  const original = `data:image/png;base64,${(await letter.screenshot()).toString("base64")}`;
  await show(papa);
  for (const page of [mama, brother]) {
    await expect(screen(page, "Papa")).toBeVisible();
    await expect.poll(async () => blur(blank, await frame(page, "Papa"), original)).toBeLessThan(0.7);
    await expect(page.locator(".film")).toHaveCount(2);
  }
  for (const page of [papa, mama]) await expect.poll(() => sent(page), { timeout: 20_000 }).toEqual([320]);
  for (const page of [papa, mama, brother]) await expect.poll(() => voices(page)).toBe(2);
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
  await button(bob, "Hang up").click();
  await expect.poll(full).toBe(false);
});

for (const [where, viewport] of [
  ["computer", { width: 1366, height: 768 }], ["upright tablet", { width: 800, height: 1280 }], ["phone", { width: 390, height: 844 }],
] as const) test(`on a ${where} the enlarged document stays as it is when the conversation opens and closes`, async ({ browser }) => {
  const [alice, bob] = await pair(browser, { viewport });
  const letter = await openDocument(alice);
  await show(alice);
  await expect.poll(() => screen(bob).evaluate((video: HTMLVideoElement) => video.videoWidth)).toBe(1920);
  const video = await screen(bob).elementHandle();
  const scale = async () => (await view(bob)).scale;
  const rests = (at: { x: number; y: number }) => expect.poll(async () => {
    const { x, y } = await view(bob);
    return Math.hypot(x - at.x, y - at.y);
  }).toBeLessThan(0.01);
  const open = async () => {
    await button(bob, "Messages").click();
    await expect(field(bob)).toBeVisible();
  };
  const close = async () => {
    await bob.goBack();
    await expect(field(bob)).toHaveCount(0);
  };
  await button(bob, "Larger").click();
  await button(bob, "Larger").click();
  const before = await view(bob);
  expect(before.whole).toBe(false);
  await open();
  await expect.poll(scale).toBeCloseTo(before.scale, 2);
  await close();
  await expect.poll(scale).toBeCloseTo(before.scale, 2);
  await expect.poll(async () => (await view(bob)).x).toBeCloseTo(before.x, 1);

  // Beside the conversation the largest is not as large. It comes back.
  while (await button(bob, "Larger").isEnabled()) await button(bob, "Larger").click();
  const largest = await scale();
  const beginning = await view(bob);
  await open();
  if (where !== "phone") await expect.poll(scale).toBeLessThan(largest * 0.9);
  await close();
  await expect.poll(scale).toBeCloseTo(largest, 2);
  await rests(beginning);

  // Whoever moves the page beside the conversation stays where they went.
  await open();
  if (where !== "phone") {
    await bob.locator(".frame").hover();
    await bob.mouse.wheel(0, 900);
    await expect.poll(async () => (await view(bob)).y).toBeGreaterThan(beginning.y + 0.1);
    await bob.waitForTimeout(300); // until it has come to rest
  }
  const moved = await view(bob);
  await close();
  await rests(moved);

  // What is a little larger there is less than the whole page here, and is there again.
  if (where === "upright tablet") {
    await button(bob, "Whole page").click();
    await open();
    const whole = await scale();
    await button(bob, "Larger").click();
    const larger = await scale();
    const there = await view(bob);
    expect(larger).toBeGreaterThan(whole * 1.1);
    await close();
    await expect.poll(async () => (await view(bob)).whole).toBe(true);
    await open();
    await expect.poll(scale).toBeCloseTo(larger, 2);
    await rests(there);
  }
  // The one who presents makes the window narrower. That is the size from then on.
  if (where === "computer") {
    while ((await scale()) > 1) await button(bob, "Smaller").click();
    await letter.setViewportSize({ width: 1080, height: 1080 });
    await expect.poll(() => screen(bob).evaluate((video: HTMLVideoElement) => video.videoWidth / video.videoHeight)).toBeCloseTo(1, 1);
    const narrower = await scale();
    await open();
    await bob.waitForTimeout(300); // nothing may happen
    expect(await scale()).toBeCloseTo(narrower, 2);
    await close();
  }
  expect(await screen(bob).evaluate((now, then) => now === then && !(now as HTMLVideoElement).paused, video)).toBe(true);
  expect(await heard(bob)).toBeGreaterThan(0.0001);
});
