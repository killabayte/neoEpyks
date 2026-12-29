import { expect, test, type Browser, type BrowserContextOptions, type CDPSession, type Page } from "@playwright/test";
import { aliceAndBob, button, contact, enter, everybodyLeaves, heard, household, invite, line, look, messages, microphones, neod, three, voices } from "./people";
import { args, db, site } from "../playwright.config";

// Chrome shows the notifications itself, so they do not appear on the screen of whoever runs the tests, and the system hides none.
test.use({ launchOptions: { args: [...args, "--disable-features=SystemNotifications"] } });
test.afterEach(everybodyLeaves);

/** What the server sends. */
interface Word {
  kind: "ring" | "answered" | "declined" | "missed";
  call: string;
  device: string;
  language: string;
}

const status = (page: Page) => page.getByRole("region", { name: "Call alerts" }).getByRole("status");
const both: BrowserContextOptions = { permissions: ["microphone", "notifications"] };

/**
 * Chrome does not subscribe anybody in a test, as that would ask a server of Google. Everything else about the notifications is
 * real. A subscription survives a reload.
 */
const subscribes = (page: Page) => page.context().addInitScript(() => {
  const current = (): PushSubscription | null => {
    const { endpoint, key } = JSON.parse(localStorage.getItem("subscription") ?? "{}");
    if (!endpoint) return null;
    const keys = {
      p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
      auth: "BTBZMqHH6r4Tts7J_aSIgg",
    };
    return {
      endpoint, options: { applicationServerKey: key }, toJSON: () => ({ endpoint, keys, expirationTime: null }),
      unsubscribe: async () => (localStorage.removeItem("subscription"), true),
    } as unknown as PushSubscription;
  };
  PushManager.prototype.getSubscription = async () => current();
  PushManager.prototype.subscribe = async (options) => {
    const key = options!.applicationServerKey as string;
    const old = current();
    if (old && old.options.applicationServerKey as unknown !== key) throw new DOMException("another key", "InvalidStateError");
    if (!old) {
      const endpoint = `https://${localStorage.getItem("service") ?? "fcm.googleapis.com"}/fcm/send/${crypto.randomUUID()}`;
      localStorage.setItem("subscription", JSON.stringify({ endpoint, key }));
    }
    return current()!;
  };
});

/** Turns the notifications on in this browser and returns a hand on its screen and on what reaches it. */
async function alerts(page: Page) {
  await subscribes(page);
  await page.reload();
  await button(page, "Turn on call alerts").click();
  await expect(status(page)).toHaveText("Call alerts are on.");
  const context = page.context();
  // Not a window of neoEpyks, but it sees the same notifications.
  const desk = await context.newPage();
  await desk.goto(`${site}/icon.svg`);
  await page.bringToFront();
  const session: CDPSession = await context.newCDPSession(desk);
  const found = new Promise<string>((resolve) => session.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
    if (registrations[0]) resolve(registrations[0].registrationId);
  }));
  let worker = "";
  session.on("ServiceWorker.workerVersionUpdated", ({ versions }) => (worker = versions.at(-1)?.runningStatus ?? worker));
  await session.send("ServiceWorker.enable");
  const registrationId = await found;
  /** The worker, once it runs. */
  const running = async () => {
    await expect.poll(() => worker).toBe("running");
    return context.serviceWorkers()[0]!;
  };
  const send = (word: Word) => session.send("ServiceWorker.deliverPushMessage", { origin: site, registrationId, data: JSON.stringify(word) });
  return {
    running,
    shown: () => desk.evaluate(async () => {
      const all = await (await navigator.serviceWorker.getRegistration())!.getNotifications();
      return all.map(({ title, body, silent, actions }: any) => ({ title, body, silent, actions: actions.length }));
    }),
    send,
    /** Sends a word and waits until the worker has done with it. */
    async deliver(word: Word) {
      const step = "steps.get(call)";
      if (worker === "running") await (await running()).evaluate(`(async (call) => void (self.before = ${step}))("${word.call}")`);
      await send(word);
      await (await running()).evaluate(`(async (call) => {
        while (!${step} || ${step} === self.before) await new Promise((resolve) => setTimeout(resolve, 10));
        await ${step};
      })("${word.call}")`);
    },
    /** The browser ends the worker whenever it likes. */
    kill: async () => {
      await session.send("ServiceWorker.stopAllWorkers");
      await expect.poll(() => worker).toBe("stopped");
    },
    /** Presses the notification or one of its buttons. Chrome lets only a real press open or show a window, so the test does that part. */
    async press(action = "") {
      await (await running()).evaluate(async (action) => {
        const worker = self as any;
        const here = async () => (await worker.clients.matchAll({ type: "window", includeUncontrolled: true }))
          .find(({ url }: { url: string }) => new URL(url).pathname === "/");
        worker.clients.openWindow = async (url: string) => {
          worker.opened = url;
          for (let page; ; await new Promise((resolve) => setTimeout(resolve, 5))) if ((page = await here())) return page;
        };
        worker.WindowClient.prototype.focus = async function () { return this; };
        const all: Notification[] = await worker.registration.getNotifications();
        const notification = all.find(({ data }) => data.until) ?? all[0];
        worker.dispatchEvent(new worker.NotificationEvent("notificationclick", { notification, action }));
      }, action);
    },
    /** Which address the last press opened. */
    opened: async () => (await running()).evaluate(() => (self as any).opened),
  };
}

const home = (page: Page): Promise<any> => page.evaluate(() => fetch("/api/home").then((response) => response.json()));

/** Alice calls. Returns what the server sends to a browser of Bob while it rings. */
async function rings(alice: Page, device: string, language = "en"): Promise<Word> {
  await button(alice, "Call").click();
  await expect(alice.getByText("Calling…")).toBeVisible();
  return { kind: "ring", call: (await home(alice)).call.id, device, language };
}

/** What the browser of a page says about whether the person sees it. */
const hide = (page: Page, hidden: boolean) => page.evaluate((hidden) => {
  Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}, hidden);

const talking = async (...pages: Page[]) => {
  for (const page of pages) await expect(page.locator(".side > :not(.ringing) .people li")).toHaveCount(2);
};

const calling = (name: string, body = "Tap to answer.") => [{ title: `${name} is calling`, body, silent: false, actions: 2 }];
const quiet = (title: string, body = "") => [{ title, body, silent: true, actions: 0 }];
const nameOf = async (page: Page) => (await page.locator(".profile bdi").textContent())!;

/** Alice has the conversation open. Bob has turned the notifications on. */
async function ready(browser: Browser) {
  const [alice, bob] = await aliceAndBob(browser, both);
  const { device } = await home(bob);
  return { alice, bob, device, names: await Promise.all([alice, bob].map(nameOf)) as [string, string], screen: await alerts(bob) };
}

/** listed() knows only names of one word. */
const accountOf = (name: string) => neod("revoke", "-db", db).split("\n").find((line) => line.startsWith(name))!.slice(name.length).trim().split(/\s+/)[0]!;

/** Another browser of the same person. */
const another = async (browser: Browser, name: string, options?: BrowserContextOptions) =>
  enter(browser, invite("-account", accountOf(name)), name, options);

test("one press on the notification answers while the page is closed", async ({ browser }) => {
  const { alice, bob, device, names, screen } = await ready(browser);
  const context = bob.context();
  await bob.close();
  await screen.kill();
  const ring = await rings(alice, device);
  await screen.deliver(ring);
  expect(await screen.shown()).toEqual(calling(names[0]));
  await screen.press();
  await expect.poll(screen.opened).toBe("/");
  const opened = await context.newPage();
  await opened.goto(site);
  await talking(alice, opened);
  await expect.poll(() => heard(alice)).toBeGreaterThan(0.0001);
  await expect.poll(() => heard(opened)).toBeGreaterThan(0.0001);
  expect(await microphones(opened)).toEqual(["live"]);
  expect(await screen.shown()).toEqual([]);
  // The press is used up. Whoever comes back later only sees where they were.
  await button(opened, "Hang up").click();
  await expect(messages(opened).last()).toHaveText(/^Call · /);
  await rings(alice, device);
  await expect(button(opened, "Answer")).toBeVisible();
  await opened.reload();
  await expect(button(opened, "Answer")).toBeVisible();
  await expect(alice.getByText("Calling…")).toBeVisible();
  expect(await microphones(opened)).toEqual([]);
});

test("a press brings back the page that is still open", async ({ browser }) => {
  const { alice, bob, device, names, screen } = await ready(browser);
  await hide(bob, true);
  const ring = await rings(alice, device);
  await screen.deliver(ring); // the page rings as well, but nobody looks at it
  expect(await screen.shown()).toEqual(calling(names[0]));
  await screen.press("answer");
  // Android can need a moment to bring the page to the front, and nobody opens a microphone before.
  await expect(button(bob, "Answer")).toBeVisible();
  expect(await microphones(bob)).toEqual([]);
  await hide(bob, false);
  await talking(alice, bob);
  await button(alice, "Hang up").click();
  await expect(messages(bob).last()).toHaveText(/^Call · /); // the conversation of the call is open
});

test("a page in front rings itself, unless the browser keeps it silent", async ({ browser }) => {
  const { alice, bob, device, names, screen } = await ready(browser);
  const ring = await rings(alice, device);
  await screen.deliver(ring);
  expect(await screen.shown()).toEqual([]);
  await button(alice, "Hang up").click();
  await expect(contact(bob, names[0])).toHaveAccessibleName(/1$/);
  await screen.deliver({ ...ring, kind: "missed" });
  expect(await screen.shown()).toEqual([]);

  // Whoever has not touched the page since it was loaded would only see the call.
  await bob.addInitScript(() => {
    let touched = false;
    addEventListener("click", () => (touched = true), true);
    Object.defineProperty(navigator, "userActivation", { value: { get hasBeenActive() { return touched; } } });
  });
  await bob.reload();
  await expect(status(bob)).toHaveText("Call alerts are on.");
  const next = await rings(alice, device);
  await screen.deliver(next);
  await expect(button(bob, "Answer")).toBeVisible();
  expect(await screen.shown()).toEqual(calling(names[0]));
  await button(bob, "Answer").click();
  await talking(alice, bob);
  await expect.poll(screen.shown).toEqual([]);
});

test("what became of the call replaces the ringing without a sound", async ({ browser }) => {
  const { alice, bob, device, names, screen } = await ready(browser);
  await bob.goto("about:blank");
  for (const [kind, text] of [["missed", "Missed call"], ["answered", "Answered on another device"], ["declined", "Call declined"]] as const) {
    const ring = await rings(alice, device);
    await screen.deliver(ring);
    expect(await screen.shown()).toEqual(calling(names[0]));
    await button(alice, "Hang up").click();
    await screen.kill(); // nothing depends on what the worker remembers
    await screen.deliver({ ...ring, kind });
    expect(await screen.shown()).toEqual(quiet(text));
    // Chrome does not promise an order. The ringing can come last.
    await screen.kill();
    await screen.deliver(ring);
    expect(await screen.shown()).toEqual(quiet(text));
    // A press on that only opens the page, which then says more than the notification.
    await screen.press();
    await expect.poll(screen.opened).toBe("/");
    await bob.goto(site);
    await expect(contact(bob, names[0])).toBeVisible();
    expect(await microphones(bob)).toEqual([]);
    await expect.poll(screen.shown).toEqual([]);
    await bob.goto("about:blank");
  }
});

test("a call that ends while the worker asks about it does not ring afterwards", async ({ browser }) => {
  const { alice, bob, device, screen } = await ready(browser);
  await bob.goto("about:blank");
  const ring = await rings(alice, device);
  await (await screen.running()).evaluate(() => {
    const ask = fetch;
    const worker = self as any;
    worker.rang = [];
    const show = worker.registration.showNotification.bind(worker.registration);
    worker.registration.showNotification = (title: string, options: NotificationOptions) => {
      worker.rang.push([title, options.silent]);
      return show(title, options);
    };
    // The server says that it rings, but this answer takes a while.
    worker.fetch = async (...request: Parameters<typeof fetch>) => {
      const answer = await ask(...request);
      await new Promise((resolve) => (worker.goOn = resolve));
      return answer;
    };
  });
  await screen.send(ring);
  await expect.poll(async () => (await screen.running()).evaluate(() => typeof (self as any).goOn)).toBe("function");
  await button(alice, "Hang up").click();
  await screen.send({ ...ring, kind: "missed" });
  await expect.poll(async () => (await screen.running()).evaluate(`over.has("${ring.call}")`)).toBe(true);
  await (await screen.running()).evaluate(() => (self as any).goOn());
  await expect.poll(screen.shown).toEqual(quiet("Missed call"));
  expect(await (await screen.running()).evaluate(() => (self as any).rang)).toEqual([["neoEpyks", true], ["Missed call", true]]);
});

test("a notification declines without opening the page, but never the call that somebody has", async ({ browser }) => {
  const { alice, bob, device, names, screen } = await ready(browser);
  await bob.goto("about:blank");
  let ring = await rings(alice, device);
  await screen.deliver(ring);
  // The network comes back only after a moment.
  await (await screen.running()).evaluate(() => {
    const ask = fetch;
    (self as any).fetch = (...request: Parameters<typeof fetch>) => {
      (self as any).fetch = ask;
      return Promise.reject(new TypeError(`no network for ${request[0]}`));
    };
  });
  await screen.press("decline");
  await expect(messages(alice).last()).toHaveText(/^Declined/);
  expect(await screen.shown()).toEqual([]);
  expect(await screen.opened()).toBeUndefined();

  const tablet = await another(browser, names[1]);
  ring = await rings(alice, device);
  await screen.deliver(ring);
  await button(tablet, "Answer").click();
  await talking(alice, tablet);
  const answered = bob.context().waitForEvent("response", (response) => response.url().endsWith("/end"));
  await screen.press("decline"); // it still rings on this phone
  expect((await answered).status()).toBe(200);
  await tablet.waitForTimeout(500);
  await talking(alice, tablet);
});

test("a press answers only the call that rang", async ({ browser }) => {
  const { alice, bob, device, names, screen } = await ready(browser);
  await bob.goto("about:blank");
  const first = await rings(alice, device);
  await screen.deliver(first);
  await button(alice, "Hang up").click();
  await expect(messages(alice).last()).toHaveText(/^You cancelled/);
  await rings(alice, device); // and this browser did not hear of the end
  await screen.press();
  await bob.goto(site);
  await expect(bob.getByRole("heading")).toHaveText(names[0]);
  await expect(button(bob, "Answer")).toBeVisible();
  await bob.waitForTimeout(500);
  expect(await microphones(bob)).toEqual([]);
  await expect(alice.getByText("Calling…")).toBeVisible();
  await button(bob, "Answer").click();
  await talking(alice, bob);
});

test("without a microphone that is ready the call goes on ringing", async ({ browser }) => {
  const { alice, bob, device, names, screen } = await ready(browser);
  const tablet = await another(browser, names[1]);
  await bob.goto("about:blank");
  await bob.addInitScript(() => {
    (window as any).tries = 0;
    if (!navigator.mediaDevices) return; // an empty page
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (options) => {
      (window as any).tries++;
      return localStorage.getItem("broken") ? Promise.reject(new DOMException("in use", "NotReadableError")) : open(options);
    };
  });
  const tries = () => bob.evaluate(() => (window as any).tries);
  // The browser would ask first.
  await bob.context().clearPermissions();
  await bob.context().grantPermissions(["notifications"], { origin: site });
  await screen.deliver(await rings(alice, device));
  await screen.press();
  await bob.goto(site);
  await expect(button(bob, "Answer")).toBeVisible();
  await bob.waitForTimeout(500);
  expect(await tries()).toBe(0);
  await expect(button(tablet, "Answer")).toBeVisible();

  // It is allowed, but does not work.
  await bob.evaluate(() => localStorage.setItem("broken", "yes"));
  await bob.goto("about:blank");
  await bob.context().grantPermissions(["notifications", "microphone"], { origin: site });
  await button(alice, "Hang up").click();
  await screen.deliver(await rings(alice, device));
  await screen.press();
  await bob.goto(site);
  await expect.poll(tries).toBe(1);
  await bob.waitForTimeout(500);
  for (const page of [bob, tablet]) await expect(button(page, "Answer")).toBeVisible();
  await button(tablet, "Answer").click();
  await talking(alice, tablet);
});

test("whoever answers first has the call", async ({ browser }) => {
  const { alice, bob, device, names, screen } = await ready(browser);
  const tablet = await another(browser, names[1]);
  await bob.goto("about:blank");
  await screen.deliver(await rings(alice, device));
  // The microphone of the phone needs a while.
  await bob.addInitScript(() => {
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (options) => {
      const stream = await open(options);
      await new Promise((resolve) => ((window as any).goOn = resolve));
      return stream;
    };
  });
  await screen.press();
  await bob.goto(site);
  await expect.poll(() => bob.evaluate(() => typeof (window as any).goOn)).toBe("function");
  await expect(button(bob, "Answer")).toBeVisible(); // nobody has the call yet
  await button(tablet, "Answer").click();
  await talking(alice, tablet);
  await bob.evaluate(() => (window as any).goOn());
  await expect.poll(() => microphones(bob)).toEqual(["ended"]);
  await expect(button(bob, "Return to the call")).toHaveCount(0);
  await talking(alice, tablet);
});

test("somebody else in the same browser learns nothing and answers nothing", async ({ browser }) => {
  const { alice, bob, device, screen } = await ready(browser);
  const ring = await rings(alice, device);
  await hide(bob, true);
  await screen.deliver(ring);
  // The browser gets another person while it rings.
  await bob.goto("about:blank");
  await bob.context().clearCookies();
  await screen.deliver({ ...ring, call: "SOMEOTHERCALL" });
  expect(await screen.shown()).toContainEqual(quiet("neoEpyks", "Open neoEpyks to check your calls.")[0]);
  await screen.press();
  await bob.goto(invite());
  await bob.getByLabel("Your name").fill("Stranger");
  await button(bob, "Accept the invitation").click();
  await expect(status(bob)).toHaveText("Keep this page open for calls.");
  await expect.poll(screen.shown).toEqual([]);
  expect(await microphones(bob)).toEqual([]);
  expect(await bob.evaluate(() => [localStorage.getItem("alerts"), localStorage.getItem("subscription")])).toEqual([null, null]);
  await expect(alice.getByText("Calling…")).toBeVisible();
  // A last word for the first person can still come.
  await hide(bob, true);
  await screen.deliver({ ...ring, kind: "missed" });
  expect(await screen.shown()).toEqual(quiet("Missed call"));
  await hide(bob, false);
  await expect.poll(screen.shown).toEqual([]);
});

test("an answer that gets lost on the way takes the call from nobody", async ({ browser }) => {
  const { alice, bob, device, names, screen } = await ready(browser);
  const tablet = await another(browser, names[1]);
  await bob.goto("about:blank");
  await screen.deliver(await rings(alice, device));
  let lost = 0;
  await bob.route("**/answer", (route) => {
    lost++;
    return route.abort();
  });
  await screen.press();
  await bob.goto(site);
  await expect.poll(() => lost).toBe(1);
  await expect.poll(() => microphones(bob)).toEqual(["ended"]);
  await bob.waitForTimeout(500);
  for (const page of [bob, tablet]) await expect(button(page, "Answer")).toBeVisible();
  expect(lost).toBe(1);

  // This time only the word that it worked gets lost.
  await bob.unroute("**/answer");
  await bob.goto("about:blank");
  await bob.route("**/answer", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await button(alice, "Hang up").click();
  await screen.deliver(await rings(alice, device));
  await screen.press();
  await bob.goto(site);
  await talking(alice, bob);
});

test("a press without a connection is not kept for later", async ({ browser }) => {
  const { alice, bob, device, screen } = await ready(browser);
  await hide(bob, true);
  await screen.deliver(await rings(alice, device));
  let asked = 0;
  await bob.route("**/api/home", (route) => {
    asked++;
    return route.abort();
  });
  await bob.evaluate(() => navigator.serviceWorker.addEventListener("message", () => ((window as any).arrived = true)));
  await screen.press();
  await expect.poll(() => bob.evaluate(() => (window as any).arrived)).toBe(true); // but nobody sees the page yet
  await expect.poll(() => asked).toBeGreaterThan(0);
  await bob.waitForTimeout(300);
  asked = 0;
  await hide(bob, false);
  await expect.poll(() => asked).toBeGreaterThan(0);
  await bob.unroute("**/api/home");
  await look(bob);
  await bob.waitForTimeout(500);
  await expect(button(bob, "Answer")).toBeVisible();
  expect(await microphones(bob)).toEqual([]);
});

test("a notification says who calls which group, in the language of the person", async ({ browser }) => {
  const [[papa, mama, brother], names, family] = await three(browser);
  await mama.context().grantPermissions(["microphone", "notifications"], { origin: site });
  const screen = await alerts(mama);
  const { device } = await home(mama);
  const people = [names[1], names[2]];
  for (const [name, body] of [[family, `${family} · Tap to answer.`], ["", "Group call · Tap to answer."]] as const) {
    await button(papa, "New group").click();
    await papa.getByRole("textbox").fill(name);
    for (const person of people) await papa.getByRole("checkbox", { name: person }).check();
    await button(papa, "Create group").click();
    await mama.goto("about:blank");
    const ring = await rings(papa, device);
    await screen.deliver(ring);
    expect(await screen.shown()).toEqual(calling(names[0], body));
    // Somebody else of the group answers, and it goes on ringing here.
    if (name) {
      await button(brother, "Answer").click();
      await screen.press();
      await mama.goto(site);
      for (const page of [papa, mama, brother]) await expect(page.locator(".gallery > li:not(.rings, .connecting)")).toHaveCount(3);
      for (const page of [mama, papa]) await button(page, "Hang up").click(); // nobody is left alone in a call
    } else {
      await screen.deliver({ ...ring, language: "ru" });
      expect(await screen.shown()).toEqual([{ ...calling("")[0], title: `Звонит ${names[0]}`, body: "Групповой звонок · Нажмите, чтобы ответить." }]);
    }
  }
});

test("without a word from the server the notification only leads to the page", async ({ browser }) => {
  const { alice, bob, device, screen } = await ready(browser);
  await bob.goto("about:blank");
  const ring = await rings(alice, device);
  await (await screen.running()).evaluate(() => void ((self as any).fetch = () => Promise.reject(new TypeError("no network"))));
  await screen.deliver(ring);
  expect(await screen.shown()).toEqual(quiet("neoEpyks", "Open neoEpyks to check your calls."));
  await screen.press();
  await bob.goto(site);
  await expect(button(bob, "Answer")).toBeVisible();
  await bob.waitForTimeout(500);
  expect(await microphones(bob)).toEqual([]);
});

test("the browser plays the others after the first press", async ({ browser }) => {
  const { alice, bob, device, screen } = await ready(browser);
  await bob.goto("about:blank");
  await bob.addInitScript(() => {
    let touched = false;
    addEventListener("click", ({ isTrusted }) => (touched ||= isTrusted), true);
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (touched || this.muted) return play.call(this);
      this.pause();
      return Promise.reject(new DOMException("nobody touched the page", "NotAllowedError"));
    };
  });
  await screen.deliver(await rings(alice, device));
  await screen.press();
  await bob.goto(site);
  await talking(alice, bob);
  await expect(button(bob, "Turn on sound")).toBeVisible();
  expect(await voices(bob)).toBe(0);
  await button(bob, "Turn on sound").click();
  await expect(button(bob, "Turn on sound")).toHaveCount(0);
  expect(await voices(bob)).toBe(1);
  await expect(button(alice, "Turn on sound")).toHaveCount(0);
});

test("a page rings for every call, and for as long as the call does", async ({ browser }) => {
  const [alice, bob] = await aliceAndBob(browser);
  await bob.addInitScript(() => {
    const notes = ((window as any).notes = []) as number[];
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (at) {
      notes.push(at!);
      start.call(this, at);
    };
  });
  const { mute } = await line(bob);
  const notes = () => bob.evaluate(() => (window as any).notes.length);
  await button(alice, "Call").click();
  await expect(button(bob, "Answer")).toBeVisible();
  await expect.poll(notes).toBe(60);
  mute();
  await button(alice, "Hang up").click();
  await expect(messages(alice).last()).toHaveText(/^You cancelled/);
  await button(alice, "Call").click();
  await expect(alice.getByText("Calling…")).toBeVisible();
  await look(bob);
  await expect.poll(notes).toBe(120);
  expect(await bob.evaluate(() => [...(window as any).ringing].map(({ state }) => state))).toEqual(["closed", "running"]);

  // Whoever opens the page late hears only the rest.
  await bob.route("**/api/home", async (route) => {
    const response = await route.fetch();
    const now = await response.json();
    if (now.call) now.call.left = 1000;
    await route.fulfill({ response, json: now });
  });
  await bob.reload();
  await expect(button(bob, "Answer")).toBeVisible();
  await expect.poll(notes).toBe(6);
  await expect(button(bob, "Answer")).toHaveCount(0); // it hears of no end, but there must have been one
});

test("notifications are turned on and off in each browser", async ({ browser }) => {
  const bob = await enter(browser, invite(), "Settings", both);
  await subscribes(bob);
  const asks: string[] = [];
  bob.on("request", (request) => request.url().endsWith("/api/push") && asks.push(`${request.method()} ${request.postDataJSON()?.language ?? ""}`.trim()));
  const answers = (status: number) => bob.route("**/api/push", (route) => status ? route.fulfill({ status, json: {} }) : route.abort());
  const wanted = () => bob.evaluate(() => ["alerts", "subscription"].map((key) => localStorage.getItem(key) !== null));
  // The browser has allowed it, but nobody wanted it.
  await bob.reload();
  await expect(status(bob)).toHaveText("Keep this page open for calls.");
  await expect(button(bob, "Turn off")).toHaveCount(0);
  expect(asks).toEqual([]);

  await answers(0);
  await button(bob, "Turn on call alerts").click();
  await expect(status(bob)).toHaveText("Couldn’t turn on call alerts. Try again.");
  await bob.unroute("**/api/push");
  await button(bob, "Try again").click();
  await expect(status(bob)).toHaveText("Call alerts are on.");
  expect(await wanted()).toEqual([true, true]);

  // Every start tells the server anew, and with it the language.
  asks.length = 0;
  await bob.getByRole("button", { name: "Русский" }).click();
  await expect(bob.getByRole("region", { name: "Уведомления о звонках" }).getByRole("status")).toHaveText("Уведомления о звонках включены.");
  expect(asks).toEqual(["PUT ru"]);
  await bob.getByRole("button", { name: "English" }).click();
  await expect(status(bob)).toHaveText("Call alerts are on.");
  // The connection can be bad when somebody comes back, which changes nothing.
  await answers(0);
  await look(bob);
  await bob.waitForTimeout(300);
  await expect(status(bob)).toHaveText("Call alerts are on.");

  // They are on until the server has heard it.
  await button(bob, "Turn off").click();
  await expect(bob.getByRole("alert")).toHaveText("That did not work. Check the internet connection and try again.");
  await expect(status(bob)).toHaveText("Call alerts are on.");
  expect(await wanted()).toEqual([true, true]);
  await bob.unroute("**/api/push");
  await button(bob, "Turn off").click();
  await expect(status(bob)).toHaveText("Keep this page open for calls.");
  await expect(bob.getByRole("alert")).toHaveCount(0);
  expect(await wanted()).toEqual([false, false]);
  asks.length = 0;
  // What another person wanted in this browser does not count.
  await bob.evaluate(() => {
    localStorage.setItem("alerts", "SOMEBODY");
    localStorage.setItem("subscription", JSON.stringify({ endpoint: "https://fcm.googleapis.com/fcm/send/old", key: "old" }));
  });
  await bob.reload();
  await expect(button(bob, "Turn on call alerts")).toBeEnabled();
  await expect.poll(wanted).toEqual([false, false]);
  expect(asks).toEqual([]);
});

test("a browser that cannot or may not show notifications says so", async ({ browser }) => {
  const bob = await enter(browser, invite(), "Refusal", both);
  await subscribes(bob);
  await bob.addInitScript(() => {
    // "default" means that the person closed the question without an answer.
    const answer = () => localStorage.getItem("answer") as NotificationPermission | null ?? "default";
    let now = answer();
    Object.defineProperty(Notification, "permission", { get: () => now });
    Notification.requestPermission = async () => {
      localStorage.setItem("answer", localStorage.getItem("next") ?? "default");
      return (now = answer());
    };
  });
  await bob.reload();
  await button(bob, "Turn on call alerts").click();
  await expect(button(bob, "Turn on call alerts")).toBeEnabled();
  await expect(status(bob)).toHaveText("Keep this page open for calls.");
  await bob.evaluate(() => localStorage.setItem("next", "denied"));
  await button(bob, "Turn on call alerts").click();
  for (let i = 0; i < 2; i++) {
    await expect(status(bob)).toHaveText("Notifications are blocked. Allow notifications for this site in your browser settings.");
    await expect(bob.getByRole("region", { name: "Call alerts" }).getByRole("button")).toHaveCount(0);
    await bob.reload();
  }

  const unsupported = "This browser cannot show call alerts. Keep this page open for calls.";
  const other = await enter(browser, invite(), "Unknown", both);
  await subscribes(other);
  await other.evaluate(() => localStorage.setItem("service", "push.example.org")); // the server does not know it
  await other.reload();
  await button(other, "Turn on call alerts").click();
  await expect(status(other)).toHaveText(unsupported);
  const old = await enter(browser, invite(), "Without", both);
  await old.addInitScript(() => delete (window as any).PushManager);
  await old.reload();
  await expect(status(old)).toHaveText(unsupported);
  await expect(button(old, "Turn on call alerts")).toHaveCount(0);
});

test("a page repairs what the server or the browser has lost", async ({ browser }) => {
  test.slow(); // servers of its own
  const own = household(18093);
  let stop = await own.start();
  try {
    const bob = await enter(browser, own.invite(), "Repair", both);
    await subscribes(bob);
    await bob.reload();
    await button(bob, "Turn on call alerts").click();
    await expect(status(bob)).toHaveText("Call alerts are on.");
    const subscription = () => bob.evaluate(() => localStorage.getItem("subscription"));
    const first = await subscription();

    // The household of a backup does not know who listens. The page that is open tells it.
    const copy = `${own.file}.copy`;
    const restored = `${own.file}.restored`;
    neod("backup", "-db", own.file, copy);
    await stop();
    neod("restore", "-db", restored, copy);
    const told = bob.waitForRequest((request) => request.url().endsWith("/api/push") && request.method() === "PUT");
    stop = await own.start(restored);
    expect(await (await (await told).response())!.status()).toBe(200);
    expect(await subscription()).toBe(first);

    // The browser has given it up.
    await bob.evaluate(() => localStorage.removeItem("subscription"));
    await look(bob);
    await expect.poll(subscription).not.toBeNull();
    // It belongs to another key.
    const second = await subscription();
    await bob.evaluate(() => localStorage.setItem("subscription", JSON.stringify({ ...JSON.parse(localStorage.getItem("subscription")!), key: "old" })));
    await look(bob);
    await expect.poll(async () => JSON.parse((await subscription()) ?? "{}").key).not.toBe("old");
    expect(await subscription()).not.toBe(second);
    // The server knows the address from somebody else.
    const third = await subscription();
    await bob.route("**/api/push", (route) => route.fulfill({ status: 409, json: {} }), { times: 1 });
    await look(bob);
    await expect.poll(async () => [third, null].includes(await subscription())).toBe(false);
    await expect(status(bob)).toHaveText("Call alerts are on.");

    // Signed out, this browser forgets that somebody wanted it.
    neod("revoke", "-db", restored, (await home(bob)).device);
    await look(bob);
    await expect(bob.getByRole("heading", { name: "You are signed out on this browser" })).toBeVisible();
    await expect.poll(() => bob.evaluate(() => ["alerts", "subscription"].map((key) => localStorage.getItem(key)))).toEqual([null, null]);
  } finally {
    await stop();
  }
});

test("the end of one call leaves the next one alone", async ({ browser }) => {
  const { alice, bob, device, names, screen } = await ready(browser);
  await bob.goto("about:blank");
  const first = await rings(alice, device);
  await screen.deliver(first);
  await button(alice, "Hang up").click();
  await expect(messages(alice).last()).toHaveText(/^You cancelled/);
  await screen.deliver(await rings(alice, device));
  await screen.deliver({ ...first, kind: "missed" });
  expect(await screen.shown()).toHaveLength(2);
  expect(await screen.shown()).toEqual(expect.arrayContaining([...calling(names[0]), ...quiet("Missed call")]));
});

test("a page that says nothing does not keep the notification away", async ({ browser }) => {
  const { alice, bob, device, names, screen } = await ready(browser);
  // It is in front, but it can be from before an update, or its connection hangs.
  await bob.route(`${site}/`, (route) => route.fulfill({ contentType: "text/html", body: "<p>old" }));
  await bob.reload();
  const ring = await rings(alice, device);
  await screen.deliver(ring);
  expect(await screen.shown()).toEqual(calling(names[0]));
});

test("a tab of somebody who was here before turns nothing off", async ({ browser }) => {
  const old = await enter(browser, invite(), "Before", both);
  await subscribes(old);
  await old.reload();
  await expect(status(old)).toHaveText("Keep this page open for calls.");
  await old.route("**/api/home", (route) => route.abort()); // every answer would bring the session back
  await old.waitForTimeout(300);
  await old.context().clearCookies(); // somebody else gets this browser
  const page = await old.context().newPage();
  await page.goto(invite());
  await page.getByLabel("Your name").fill("After");
  await button(page, "Accept the invitation").click();
  await button(page, "Turn on call alerts").click();
  await expect(status(page)).toHaveText("Call alerts are on.");
  const kept = () => page.evaluate(() => ["alerts", "subscription"].map((key) => localStorage.getItem(key)));
  const before = await kept();
  expect(before).not.toContain(null);
  await look(old);
  await old.waitForTimeout(500);
  expect(await kept()).toEqual(before);
  await old.unroute("**/api/home");
  await look(old);
  await expect(old.locator(".profile")).toHaveText(/After$/);
  await expect(status(old)).toHaveText("Call alerts are on.");
  expect(await kept()).toEqual(before);
});
