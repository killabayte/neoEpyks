import { expect, test, type Browser, type BrowserContextOptions, type CDPSession, type Page, type Worker } from "@playwright/test";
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
  const bytes = (key: string) => Uint8Array.from(atob(key.replaceAll("-", "+").replaceAll("_", "/")), (letter) => letter.charCodeAt(0)).buffer;
  const current = (): PushSubscription | null => {
    const { endpoint, key } = JSON.parse(localStorage.getItem("subscription") ?? "{}");
    if (!endpoint) return null;
    const keys = {
      p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
      auth: "BTBZMqHH6r4Tts7J_aSIgg",
    };
    return {
      endpoint, options: { applicationServerKey: bytes(key) }, toJSON: () => ({ endpoint, keys, expirationTime: null }),
      unsubscribe: async () => (localStorage.removeItem("subscription"), true),
    } as unknown as PushSubscription;
  };
  PushManager.prototype.getSubscription = async () => current();
  PushManager.prototype.subscribe = async (options) => {
    const key = options!.applicationServerKey as string;
    if (localStorage.getItem("down")) throw new DOMException("no push service", "AbortError");
    if (current()) throw new DOMException("there is one", "InvalidStateError"); // the page looks first
    const endpoint = `https://${localStorage.getItem("service") ?? "fcm.googleapis.com"}/fcm/send/${crypto.randomUUID()}`;
    localStorage.setItem("subscription", JSON.stringify({ endpoint, key }));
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
      const read = async () => (await navigator.serviceWorker.getRegistration())!.getNotifications();
      const all: Notification[] = await navigator.locks.request("notifications", read);
      return all.map(({ title, body, silent, requireInteraction: stays, actions }: any) => ({ title, body, silent, stays, actions: actions.length }));
    }),
    send,
    /** Sends a word and waits until the worker has done with it. If the worker fails at it, so does the test. */
    async deliver(word: Word) {
      await session.send("ServiceWorker.startWorker", { scopeURL: `${site}/` });
      const worker = await running();
      await worker.evaluate(`{
        self.original ??= inOrder;
        self.step = undefined;
        inOrder = (...what) => (self.step = original(...what));
      }`);
      await send(word);
      await worker.evaluate(`(async () => {
        while (!self.step) await new Promise((resolve) => setTimeout(resolve, 5));
        await self.step;
      })()`);
    },
    /** The browser ends the worker whenever it likes. */
    kill: async () => {
      await session.send("ServiceWorker.stopAllWorkers");
      await expect.poll(() => worker).toBe("stopped");
    },
    /**
     * Presses the notification or one of its buttons. Chrome lets only a real press open or show a window, and only once, so the
     * test does that part. gone: the window that shall come to the front has just been closed.
     */
    async press(action = "", gone = false) {
      await (await running()).evaluate(async ([action, gone]) => {
        const worker = self as any;
        const all = async (): Promise<any[]> => (await worker.clients.matchAll({ type: "window", includeUncontrolled: true }))
          .filter(({ url }: { url: string }) => new URL(url).pathname === "/");
        const before = (await all()).map(({ id }) => id);
        worker.opened = undefined;
        let used = false;
        const once = () => {
          if (used) throw new DOMException("one press, one window", "InvalidAccessError");
          used = true;
        };
        worker.clients.openWindow = async (url: string) => {
          once();
          worker.opened = url;
          for (;; await new Promise((resolve) => setTimeout(resolve, 5))) {
            const page = (await all()).find(({ id }) => !before.includes(id));
            if (page) return page;
          }
        };
        worker.WindowClient.prototype.focus = async function () {
          once();
          if (gone) throw new TypeError("no such window");
          return this;
        };
        const shown: Notification[] = await worker.registration.getNotifications();
        const notification = shown.find(({ data }) => data.until) ?? shown[0];
        worker.dispatchEvent(new worker.NotificationEvent("notificationclick", { notification, action }));
      }, [action, gone] as const);
    },
    /** Which address the last press opened. */
    opened: async () => (await running()).evaluate(() => (self as any).opened),
  };
}

/** What this browser keeps: whose notifications are on, and where the push service reaches it. */
const kept = (page: Page) => page.evaluate(async () => [await (await caches.match("/choice"))?.text() ?? null, localStorage.getItem("subscription")]);

/** From now on the microphone of the page opens only when the test says so. */
const slowMicrophone = async (page: Page) => {
  await page.addInitScript(() => {
    if (!navigator.mediaDevices) return; // an empty page
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (options) => {
      const stream = await open(options);
      await new Promise((resolve) => ((window as any).goOn = resolve));
      return stream;
    };
  });
  return {
    opening: () => expect.poll(() => page.evaluate(() => typeof (window as any).goOn)).toBe("function"),
    goOn: () => page.evaluate(() => (window as any).goOn()),
  };
};

/** What the page asks the server from now on, apart from its home. */
const requests = (page: Page, path: string) => {
  const all: string[] = [];
  page.on("request", (request) => request.url().endsWith(path) && all.push(`${request.method()} ${request.postDataJSON()?.language ?? ""}`.trim()));
  return all;
};

/** The browser keeps the page silent until somebody touches it. */
const silent = (page: Page) => page.addInitScript(() => {
  let touched = false;
  addEventListener("click", () => (touched = true), true);
  Object.defineProperty(navigator, "userActivation", { value: { get hasBeenActive() { return touched; } } });
  const resume = AudioContext.prototype.resume;
  AudioContext.prototype.resume = function () {
    return touched ? resume.call(this) : new Promise(() => {});
  };
});

/** The answer of the server about a call takes a while, as a whole or only its text. left: what it says. Notes what the worker shows. */
const slowly = async (worker: Worker, part: "fetch" | "json", left?: number) => worker.evaluate(([part, left]) => {
  const worker = self as any;
  const ask = worker.ask0 ??= fetch;
  const show = worker.show0 ??= worker.registration.showNotification.bind(worker.registration);
  worker.rang = [];
  worker.goOn = undefined;
  worker.registration.showNotification = (title: string, options: NotificationOptions) => {
    worker.rang.push([title, options.silent]);
    return show(title, options);
  };
  const wait = () => new Promise((resolve) => (worker.goOn = resolve));
  worker.fetch = async (...request: Parameters<typeof fetch>) => {
    const answer = await ask(...request);
    if (part === "fetch") await wait();
    const now = await answer.json();
    answer.json = async () => {
      if (part === "json") await wait();
      return left === undefined ? now : { ...now, left };
    };
    return answer;
  };
}, [part, left] as const);
const waits = (worker: Worker) => expect.poll(() => worker.evaluate(() => typeof (self as any).goOn)).toBe("function");
const goesOn = (worker: Worker) => worker.evaluate(() => (self as any).goOn());

const home = (page: Page): Promise<any> => page.evaluate(() => fetch("/api/home").then((response) => response.json()));

/** Whoever used this browser is gone. A home that is on its way would bring them back, so none may be. */
async function forgets(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((held) => {
    void navigator.locks.request("session", () => {
      held();
      return new Promise<void>((resolve) => ((window as any).release = resolve));
    });
  }));
  await page.context().clearCookies();
  await page.evaluate(() => (window as any).release());
}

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

/** What the browser tells the worker about that. A page of this browser is never out of its sight. */
const sight = (worker: Worker, sight: DocumentVisibilityState) => worker.evaluate((sight) => {
  Object.defineProperty((self as any).WindowClient.prototype, "visibilityState", { value: sight, configurable: true });
}, sight);

const talking = async (...pages: Page[]) => {
  for (const page of pages) await expect(page.locator(".side > :not(.ringing) .people li")).toHaveCount(2);
};

const calling = (name: string, body = "Tap to answer.") => [{ title: `${name} is calling`, body, silent: false, stays: true, actions: 2 }];
const quiet = (title: string, body = "") => [{ title, body, silent: true, stays: false, actions: 0 }];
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
  await screen.send(await rings(alice, device)); // and that starts the worker
  await expect.poll(screen.shown).toEqual(calling(names[0]));
  await screen.press();
  await expect.poll(screen.opened).toBe("/");
  const opened = await context.newPage();
  await opened.goto(site);
  await talking(alice, opened);
  await expect.poll(() => heard(alice)).toBeGreaterThan(0.0001);
  await expect.poll(() => heard(opened)).toBeGreaterThan(0.0001);
  expect(await microphones(opened)).toEqual(["live"]);
  await expect.poll(screen.shown).toEqual([]);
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

test("a page that nobody sees leaves the notification there", async ({ browser }) => {
  const { alice, bob, device, names, screen } = await ready(browser);
  // It rings only after the notification is there.
  const { mute } = await line(bob);
  await bob.getByRole("heading", { name: "Contacts" }).click();
  mute();
  await hide(bob, true);
  await screen.deliver(await rings(alice, device));
  await look(bob);
  await expect.poll(() => bob.evaluate(() => [...(window as any).ringing].map(({ state }) => state))).toEqual(["running"]);
  await bob.waitForTimeout(200);
  expect(await screen.shown()).toEqual(calling(names[0]));
  // Whoever comes back hears it there.
  await hide(bob, false);
  await expect.poll(screen.shown).toEqual([]);
  await button(alice, "Hang up").click();
  await look(bob);
  await expect(button(bob, "Answer")).toHaveCount(0);

  // The person goes away while the page begins to ring.
  await bob.evaluate(() => {
    const resume = AudioContext.prototype.resume;
    AudioContext.prototype.resume = async function () {
      await new Promise((resolve) => ((window as any).goOn = resolve));
      return resume.call(this);
    };
  });
  const begins = async () => {
    await expect.poll(() => bob.evaluate(() => typeof (window as any).goOn)).toBe("function");
    return () => bob.evaluate(() => {
      (window as any).goOn();
      (window as any).goOn = undefined;
    });
  };
  // The page tells the worker so, which would otherwise wait.
  await (await screen.running()).evaluate(() => {
    const wait = setTimeout;
    (self as any).setTimeout = (act: () => void, time: number, ...rest: any[]) => wait(act, time === 2000 ? 60_000 : time, ...rest);
  });
  await screen.send(await rings(alice, device));
  const second = await begins();
  await hide(bob, true);
  await second();
  await expect.poll(screen.shown).toEqual(calling(names[0]));
  await bob.waitForTimeout(200);
  expect(await screen.shown()).toEqual(calling(names[0]));
  await button(alice, "Hang up").click();
  await hide(bob, false);
  await expect.poll(screen.shown).toEqual([]);

  // Or while it asks what is shown.
  await hide(bob, true);
  await screen.deliver(await rings(alice, device));
  await look(bob);
  const third = await begins();
  const visit = bob.waitForResponse("**/api/home");
  await hide(bob, false);
  await visit;
  await bob.evaluate(() => {
    const read = ServiceWorkerRegistration.prototype.getNotifications;
    ServiceWorkerRegistration.prototype.getNotifications = async function (...what) {
      const all = await read.apply(this, what);
      await new Promise((resolve) => ((window as any).goOn = resolve));
      return all;
    };
  });
  await third();
  const list = await begins();
  await hide(bob, true);
  await list();
  await bob.waitForTimeout(200);
  expect(await screen.shown()).toEqual(calling(names[0]));
});

test("a push message is not over before its notification is really there", async ({ browser }) => {
  const { alice, bob, device, names, screen } = await ready(browser);
  await bob.close();
  await (await screen.running()).evaluate(() => {
    const worker = self as any;
    const wait = worker.ExtendableEvent.prototype.waitUntil;
    worker.ExtendableEvent.prototype.waitUntil = function (what: Promise<unknown>) {
      worker.over = what.then(() => performance.now());
      return wait.call(this, what);
    };
    const show = worker.registration.showNotification.bind(worker.registration);
    worker.registration.showNotification = async (...what: any[]) => {
      await show(...what);
      worker.there = performance.now();
    };
  });
  await screen.deliver(await rings(alice, device));
  expect(await screen.shown()).toEqual(calling(names[0]));
  expect(await (await screen.running()).evaluate(async () => (await (self as any).over) - (self as any).there)).toBeGreaterThan(900);
});

test("nobody reads the list while a notification begins to show", async ({ browser }) => {
  // Chrome can lose the notification then. It happened when a page heard of the call at the same moment.
  const { alice, bob, device, names, screen } = await ready(browser);
  await silent(bob);
  const { mute } = await line(bob);
  await expect(status(bob)).toHaveText("Call alerts are on.");
  mute();
  const worker = await screen.running();
  const reads = (where: Page | Worker): Promise<number> => (where as Page).evaluate(() => (self as any).reads);
  for (const where of [bob, worker]) {
    await (where as Page).evaluate(() => {
      const read = ServiceWorkerRegistration.prototype.getNotifications;
      (self as any).reads = 0;
      ServiceWorkerRegistration.prototype.getNotifications = function (...what) {
        (self as any).reads++;
        return read.apply(this, what);
      };
    });
  }
  await worker.evaluate(() => {
    const worker = self as any;
    const show = worker.registration.showNotification.bind(worker.registration);
    worker.registration.showNotification = async (...what: any[]) => {
      await new Promise((resolve) => (worker.goOn = resolve));
      return show(...what);
    };
  });
  const ring = await rings(alice, device);
  await screen.send(ring);
  await waits(worker);
  const before = [await reads(bob), await reads(worker)];
  await hide(bob, true);
  await screen.send({ ...ring, call: "ANOTHER" });
  await expect.poll(() => worker.evaluate("steps.size")).toBe(2);
  const visit = bob.waitForRequest("**/api/home");
  await hide(bob, false);
  await visit; // that does not wait for the notifications
  expect([await reads(bob), await reads(worker)]).toEqual(before);
  await goesOn(worker);
  await expect.poll(() => reads(worker)).toBe(before[1]! + 1);
  await waits(worker);
  await goesOn(worker);
  await expect.poll(screen.shown).toEqual(expect.arrayContaining(calling(names[0])));
});

test("a browser that does not say what it shows keeps nobody waiting", async ({ browser }) => {
  const { alice, bob, device, names, screen } = await ready(browser);
  await silent(bob);
  const { mute } = await line(bob);
  await expect(status(bob)).toHaveText("Call alerts are on.");
  mute();
  const breaks = (part: "getRegistration" | "getNotifications") => bob.evaluate((part) => {
    const all: any = part === "getRegistration" ? ServiceWorkerContainer.prototype : ServiceWorkerRegistration.prototype;
    const read = all[part];
    (window as any).goOn = () => {};
    all[part] = async function (...what: any[]) {
      await new Promise<void>((resolve) => ((window as any).goOn = resolve));
      all[part] = read;
      return read.apply(this, what);
    };
  }, part);
  // The page rings, and the worker shows it meanwhile.
  await breaks("getRegistration");
  const ring = await rings(alice, device);
  await screen.deliver(ring);
  expect(await screen.shown()).toEqual(calling(names[0]));
  await expect(button(bob, "Answer")).toBeVisible();
  await bob.evaluate(() => (window as any).goOn());

  // It ends. The page sees that, but not that a notification still says that it rings.
  await breaks("getNotifications");
  await button(alice, "Hang up").click();
  await screen.send({ ...ring, kind: "missed" });
  await expect(button(bob, "Answer")).toHaveCount(0);
  await bob.evaluate(() => (window as any).goOn());
  await expect.poll(screen.shown).toEqual(quiet("Missed call"));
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

  // The question of the worker can be the first that the page hears of a call.
  const { mute } = await line(bob);
  await bob.getByRole("heading", { name: "Contacts" }).click();
  mute();
  await screen.deliver(await rings(alice, device));
  expect(await screen.shown()).toEqual([]);
  await expect(button(bob, "Answer")).toBeVisible();
  await button(alice, "Hang up").click();

  // Whoever has not touched the page since it was loaded would only see the call.
  await silent(bob);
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
  const worker = await screen.running();
  const rang = () => worker.evaluate(() => (self as any).rang);
  for (const part of ["fetch", "json"] as const) {
    const ring = await rings(alice, device);
    await slowly(worker, part);
    await screen.send(ring);
    await waits(worker);
    await button(alice, "Hang up").click();
    await screen.send({ ...ring, kind: "missed" });
    await expect.poll(() => worker.evaluate(`over.has("${ring.call}")`)).toBe(true);
    await goesOn(worker);
    await expect.poll(rang).toEqual([["Missed call", true]]);
    await expect.poll(() => worker.evaluate("[steps.size, over.size]")).toEqual([0, 0]); // nothing is left to remember
  }

  // The word that it is over can come late or never.
  const ring0 = await rings(alice, device);
  await slowly(worker, "json", 300);
  await screen.send(ring0);
  await waits(worker);
  await bob.waitForTimeout(400);
  await goesOn(worker);
  await expect.poll(rang).toEqual([["neoEpyks", true]]);
  expect((await screen.shown()).filter(({ actions }) => actions)).toEqual([]);
  await button(alice, "Hang up").click();

  // Whoever answers on the page needs no notification either, and the server tells only their other devices.
  await silent(bob);
  await bob.goto(site);
  await expect(status(bob)).toHaveText("Call alerts are on.");
  const ring = await rings(alice, device);
  await slowly(worker, "json");
  await screen.send(ring);
  await waits(worker);
  await button(bob, "Answer").click();
  await talking(alice, bob);
  await goesOn(worker);
  await expect.poll(() => worker.evaluate("steps.size")).toBe(0);
  expect(await rang()).toEqual([]);
});

test("a notification declines without opening the page, but never the call that somebody has", async ({ browser }) => {
  const { alice, bob, device, names, screen } = await ready(browser);
  await bob.goto("about:blank");
  let ring = await rings(alice, device);
  await screen.deliver(ring);
  // The network comes back only after a moment, and then the server has too much to do.
  await (await screen.running()).evaluate(() => {
    const ask = fetch;
    const answers = [Promise.reject(new TypeError("no network")), Promise.resolve(new Response(null, { status: 429 }))];
    (self as any).fetch = (...request: Parameters<typeof fetch>) => answers.shift() ?? ask(...request);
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
  const microphone = await slowMicrophone(bob);
  await screen.press();
  await bob.goto(site);
  await microphone.opening();
  await expect(button(bob, "Answer")).toBeVisible(); // nobody has the call yet
  await button(tablet, "Answer").click();
  await talking(alice, tablet);
  await microphone.goOn();
  await expect.poll(() => microphones(bob)).toEqual(["ended"]);
  await expect(button(bob, "Return to the call")).toHaveCount(0);
  await talking(alice, tablet);
});

test("a microphone that opens too late closes again", async ({ browser }) => {
  const { alice, bob, device, screen } = await ready(browser);
  const microphone = await slowMicrophone(bob);
  await bob.goto("about:blank");
  const answers = requests(bob, "/answer");
  const presses = async () => {
    await screen.deliver(await rings(alice, device));
    await screen.press();
    await bob.goto(site);
    await microphone.opening();
  };
  const closes = async () => {
    await expect.poll(() => microphones(bob)).toEqual(["ended"]);
    await expect(button(bob, "Answer")).toBeVisible();
    await expect(alice.getByText("Calling…")).toBeVisible();
    await button(alice, "Hang up").click();
    await bob.goto("about:blank");
  };
  // The person looks at something else, and perhaps is back before the microphone is ready.
  for (const back of [false, true]) {
    await presses();
    await hide(bob, true);
    if (back) await hide(bob, false);
    await microphone.goOn();
    await expect.poll(() => microphones(bob)).toEqual(["ended"]);
    await hide(bob, false);
    await closes();
  }
  // Or before the worker has given the press to the page.
  const worker = await screen.running();
  await bob.goto(site);
  await expect(status(bob)).toHaveText("Call alerts are on.");
  await hide(bob, true);
  await bob.evaluate(() => {
    const say = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (word: unknown) {
      if (word) (window as any).goOn = () => say.call(this, word);
      else say.call(this, word);
    };
  });
  await screen.deliver(await rings(alice, device));
  await sight(worker, "hidden");
  await screen.press();
  await microphone.opening(); // it says that it is here
  await hide(bob, false);
  await hide(bob, true);
  await microphone.goOn();
  await expect.poll(async () => (await screen.shown()).filter(({ actions }) => actions)).toEqual([]);
  await bob.waitForTimeout(200);
  await hide(bob, false);
  await expect(button(bob, "Answer")).toBeVisible();
  await bob.waitForTimeout(300);
  expect(await microphones(bob)).toEqual([]);
  expect(answers).toEqual([]);
  await button(alice, "Hang up").click();
  await bob.goto("about:blank");
  // Or in the moment between the home that says that it rings and what the page does about that.
  await bob.context().addInitScript(() => {
    if (origin === "null" || !sessionStorage.getItem("leaves")) return; // an empty page has none
    let rings = false;
    const read = Response.prototype.json;
    Response.prototype.json = async function () {
      const now = await read.call(this);
      rings ||= now.call?.rings;
      return now;
    };
    const paint = requestAnimationFrame;
    window.requestAnimationFrame = (act) => {
      if (rings) for (const hidden of [true, false]) {
        Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
      }
      (window as any).left ||= rings;
      return paint(act);
    };
  });
  await bob.goto(`${site}/icon.svg`);
  await bob.evaluate(() => sessionStorage.setItem("leaves", "yes"));
  await sight(worker, "visible");
  await screen.deliver(await rings(alice, device));
  await screen.press();
  await bob.goto(site);
  await expect(button(bob, "Answer")).toBeVisible();
  expect(await bob.evaluate(() => (window as any).left)).toBe(true);
  await bob.waitForTimeout(500);
  expect(await microphones(bob)).toEqual([]);
  await bob.evaluate(() => sessionStorage.removeItem("leaves"));
  await button(alice, "Hang up").click();
  await bob.goto("about:blank");
  // The press counts as long as the server has said that it rings.
  await slowly(worker, "json", 2000);
  const ring = await rings(alice, device);
  await screen.send(ring);
  await waits(worker);
  await goesOn(worker);
  await expect.poll(screen.shown).toContainEqual(expect.objectContaining({ actions: 2 }));
  await screen.press();
  await bob.goto(site);
  await microphone.opening();
  await bob.waitForTimeout(2000);
  await microphone.goOn();
  await closes();
  await worker.evaluate(() => void ((self as any).fetch = (self as any).ask0));

  // Somebody else signs in, in another tab of this browser.
  await presses();
  await forgets(bob);
  const page = await bob.context().newPage();
  await page.goto(invite());
  await page.getByLabel("Your name").fill("Successor");
  await button(page, "Accept the invitation").click();
  await expect(page.locator(".profile")).toHaveText(/Successor$/);
  await look(bob);
  await expect(bob.locator(".profile")).toHaveText(/Successor$/);
  await microphone.goOn();
  await expect.poll(() => microphones(bob)).toEqual(["ended"]);
  expect(answers).toEqual([]);
  await expect(alice.getByText("Calling…")).toBeVisible();
});

test("somebody else in the same browser learns nothing and answers nothing", async ({ browser }) => {
  const { alice, bob, device, screen } = await ready(browser);
  const unnamed = quiet("neoEpyks", "Open neoEpyks to check your calls.");
  const ring = await rings(alice, device);
  await bob.goto("about:blank");
  await screen.deliver(ring);
  // The server has just said who calls, when the browser gets another person.
  const worker = await screen.running();
  await slowly(worker, "json");
  await screen.send(ring);
  await waits(worker);
  await screen.press();
  await bob.goto(`${site}/icon.svg`);
  await forgets(bob);
  await bob.goto(invite());
  await bob.getByLabel("Your name").fill("Stranger");
  await button(bob, "Accept the invitation").click();
  await expect(status(bob)).toHaveText("Keep this page open for calls.");
  await expect.poll(screen.shown).toEqual([]);
  expect(await kept(bob)).toEqual([null, null]);
  await hide(bob, true);
  await goesOn(worker);
  await expect.poll(screen.shown).toEqual(unnamed);
  // A last word for the first person can still come.
  await screen.deliver({ ...ring, kind: "missed" });
  expect(await screen.shown()).toEqual(unnamed);
  await hide(bob, false);
  await expect.poll(screen.shown).toEqual([]);
  expect(await microphones(bob)).toEqual([]);
  await expect(alice.getByText("Calling…")).toBeVisible();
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

test("in a group the answer of somebody else is not the own one", async ({ browser }) => {
  const [[papa, mama, brother], names, family] = await three(browser);
  await mama.context().grantPermissions(["microphone", "notifications"], { origin: site });
  const { device } = await home(mama);
  const screen = await alerts(mama);
  await button(papa, "New group").click();
  await papa.getByLabel("Group name").fill(family);
  for (const name of names.slice(1)) await papa.getByRole("checkbox", { name }).check();
  await button(papa, "Create group").click();
  await mama.goto("about:blank");
  const ring = await rings(papa, device);
  await button(brother, "Answer").click();
  await screen.deliver(ring);
  // When the answer gets lost, a home is on its way that says that somebody has answered.
  await mama.route("**/answer", async (route) => {
    const asked = mama.waitForRequest("**/api/home");
    await mama.route("**/api/home", async (route) => {
      const response = await route.fetch();
      await lost;
      await mama.waitForTimeout(100);
      await route.fulfill({ response });
    }, { times: 1 });
    await look(mama);
    await asked;
    await route.abort();
    gone();
  });
  let gone = () => {};
  const lost = new Promise<void>((resolve) => (gone = resolve));
  const joins = requests(mama, "/join");
  await screen.press();
  await mama.goto(site);
  await expect.poll(() => microphones(mama)).toEqual(["ended"]);
  await expect(button(mama, "Answer")).toBeVisible(); // it still rings here
  expect(joins).toEqual([]);
  await expect(papa.locator(".gallery > li:not(.rings, .connecting)")).toHaveCount(2);
});

test("without a connection nobody waits with an open microphone", async ({ browser }) => {
  const { alice, bob, device, screen } = await ready(browser);
  (await line(bob)).mute(); // it asks only when the test wants it
  await bob.goto("about:blank");
  await screen.deliver(await rings(alice, device));
  await bob.addInitScript(() => {
    const wait = setTimeout;
    window.setTimeout = ((act: () => void, time: number) => wait(act, time === 15_000 ? 1500 : time)) as typeof setTimeout;
  });
  await bob.route("**/answer", async (route) => {
    await bob.route("**/api/**", (route) => route.abort());
    await route.abort();
  });
  await screen.press();
  await bob.goto(site);
  await expect(bob.getByText("Connecting…")).toBeVisible();
  await expect.poll(() => microphones(bob)).toEqual(["ended"]);
  await expect(bob.getByText("No connection to neoEpyks")).toBeVisible();
  await expect(button(bob, "Answer")).toHaveCount(0);
  await expect(alice.getByText("Calling…")).toBeVisible(); // it rings on, here too as soon as the page knows
  await bob.unrouteAll({ behavior: "ignoreErrors" });
  await look(bob);
  await expect(button(bob, "Answer")).toBeVisible();

  // The page hears only after it has closed the microphone that the server has given it the call, or that somebody else calls.
  await button(alice, "Hang up").click();
  for (const another of [false, true]) {
    await bob.goto("about:blank");
    let goOn = () => {};
    const late = new Promise<void>((resolve) => (goOn = resolve));
    await bob.route("**/answer", async (route) => {
      await route.fetch();
      await bob.route("**/api/home", async (route) => {
        const response = await route.fetch();
        const now = await response.json();
        const { id } = now.people.find((person: any) => !person.members && person.id !== now.call.contact);
        if (another) now.call = { id: "ANOTHER", contact: id, caller: id, rings: true, left: 20_000, answered: false, show: "" };
        await late;
        await route.fulfill({ response, json: now });
      }, { times: 1 });
      await route.abort();
    }, { times: 1 });
    await screen.deliver(await rings(alice, device));
    await screen.press();
    await bob.goto(site);
    await expect(bob.getByText("No connection to neoEpyks")).toBeVisible();
    expect(await microphones(bob)).toEqual(["ended"]);
    const ends = requests(bob, "/end");
    goOn();
    if (another) {
      await expect(button(bob, "Answer")).toBeVisible();
      // It stops, and nobody shall call back the wrong person.
      await look(bob);
      await expect(button(bob, "Answer")).toHaveCount(0);
      await expect(button(bob, "Call again")).toHaveCount(0);
      await expect(bob.getByText("No connection to neoEpyks")).toHaveCount(0);
    } else {
      await expect.poll(() => ends).toEqual(["POST"]);
      await button(alice, "Back to the conversation").click(); // she does not wait for nobody
    }
  }
});

test("a press without a connection is not kept for later", async ({ browser }) => {
  const { alice, bob, device, screen } = await ready(browser);
  const { mute } = await line(bob);
  mute(); // nobody but this test makes the page ask
  await bob.evaluate(() => {
    const page = window as any;
    const ask = fetch;
    page.visits = 0;
    page.fetch = (path: string, options?: RequestInit) => {
      if (path !== "/api/home") return ask(path, options);
      page.visits++;
      return page.offline ? Promise.reject(new TypeError("no network")) : ask(path, options);
    };
  });
  const offline = (now: boolean) => bob.evaluate((now) => void ((window as any).offline = now), now);
  /** The page asks for its home because of that, and is through with it: one visit begins only after the one before. */
  const visits = async (act: () => Promise<unknown>) => {
    const count = () => bob.evaluate(() => (window as any).visits);
    const before = await count();
    await act();
    await expect.poll(count).toBeGreaterThan(before);
    const during = await count();
    await look(bob);
    await expect.poll(count).toBeGreaterThan(during);
  };
  const answers = requests(bob, "/answer");
  const ringsOn = async () => {
    await visits(() => look(bob));
    await expect(button(bob, "Answer")).toBeVisible();
    expect(await microphones(bob)).toEqual([]);
    expect(answers).toEqual([]);
  };

  // The connection is gone when the press arrives, and comes back before the person sees the page.
  await hide(bob, true);
  await screen.deliver(await rings(alice, device));
  await offline(true);
  await visits(() => screen.press());
  await offline(false);
  await visits(() => hide(bob, false));
  await ringsOn();
  await button(alice, "Hang up").click();

  // Or it goes away in between.
  await hide(bob, true);
  await screen.deliver(await rings(alice, device));
  await visits(() => screen.press());
  await offline(true);
  await visits(() => hide(bob, false));
  await offline(false);
  await ringsOn();
  await button(alice, "Hang up").click();

  // Or the person looks at the page, but goes away before it knows anything.
  await hide(bob, true);
  await screen.deliver(await rings(alice, device));
  await visits(() => screen.press());
  await bob.evaluate(() => {
    for (const hidden of [false, true]) {
      Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }
  });
  await visits(() => hide(bob, false));
  await ringsOn();
});

test("a page that does not ring leaves that to the notification", async ({ browser }) => {
  const { alice, bob, device, names, screen } = await ready(browser);
  // Bob is about to call somebody, and the browser still opens the microphone.
  const microphone = await slowMicrophone(bob);
  await bob.reload();
  await contact(bob, names[0]).click();
  await button(bob, "Call").click();
  await microphone.opening();
  await screen.deliver(await rings(alice, device));
  expect(await screen.shown()).toEqual(calling(names[0]));
  await button(alice, "Hang up").click();

  // The browser lets the page make no sound, whatever it says about the person.
  await bob.addInitScript(() => (AudioContext.prototype.resume = () => new Promise(() => {})));
  await bob.reload();
  await bob.getByRole("heading", { name: "Contacts" }).click();
  await screen.deliver(await rings(alice, device));
  await expect(button(bob, "Answer")).toBeVisible();
  expect(await screen.shown()).toEqual(expect.arrayContaining(calling(names[0])));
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

test("a notification that names nobody never answers", async ({ browser }) => {
  const { alice, bob, device, screen } = await ready(browser);
  const unnamed = quiet("neoEpyks", "Open neoEpyks to check your calls.");
  const worker = await screen.running();
  // Bob turns the notifications off while the worker still asks who calls, and the page has not heard of the call yet. He stays
  // signed in, and it still rings.
  const { mute } = await line(bob);
  await expect(status(bob)).toHaveText("Call alerts are on.");
  mute();
  const ring = await rings(alice, device);
  await hide(bob, true);
  await slowly(worker, "json");
  await screen.send(ring);
  await waits(worker);
  await button(bob, "Turn off").click();
  await expect(status(bob)).toHaveText("Keep this page open for calls.");
  await goesOn(worker);
  await expect.poll(screen.shown).toEqual(unnamed);
  await screen.press();
  await expect.poll(screen.shown).toEqual([]); // the page is here
  await hide(bob, false);
  await look(bob);
  await expect(button(bob, "Answer")).toBeVisible();
  await bob.waitForTimeout(500);
  expect(await microphones(bob)).toEqual([]);
  await button(alice, "Hang up").click();

  // The browser does not say whose notifications are on, or what is shown.
  await bob.goto("about:blank");
  await worker.evaluate(() => {
    const worker = self as any;
    const fails = () => Promise.reject(new DOMException("broken", "UnknownError"));
    worker.fetch = worker.ask0;
    worker.caches.match = fails;
    worker.registration.getNotifications = fails;
  });
  await screen.deliver(await rings(alice, device));
  expect(await screen.shown()).toEqual(unnamed);
});

test("nobody reads a name after the notifications are off", async ({ browser }) => {
  const { alice, bob, device, names, screen } = await ready(browser);
  const { mute } = await line(bob);
  await expect(status(bob)).toHaveText("Call alerts are on.");
  mute();
  await hide(bob, true);
  // The worker has found the choice, but to read it takes a while.
  const worker = await screen.running();
  await worker.evaluate(() => {
    const read = Response.prototype.text;
    Response.prototype.text = async function () {
      const text = await read.call(this);
      await new Promise((resolve) => ((self as any).goOn = resolve));
      return text;
    };
  });
  await screen.send(await rings(alice, device));
  await waits(worker);
  const asks = requests(bob, "/api/push");
  await button(bob, "Turn off").click();
  await expect(bob.getByRole("alert")).toHaveText("Couldn’t turn off call alerts. Try again.");
  await expect(button(bob, "Turn off")).toBeEnabled();
  expect(asks).toEqual([]); // so they are really on
  await goesOn(worker);
  await expect.poll(screen.shown).toEqual(calling(names[0]));
  await button(bob, "Turn off").click();
  await expect(status(bob)).toHaveText("Keep this page open for calls.");
  expect(await screen.shown()).toEqual([]);
  expect(asks).toEqual(["DELETE"]);

  // Nobody waits for it when the page hears that Bob is signed out, but his caller goes as well.
  await button(bob, "Turn on call alerts").click();
  await expect(status(bob)).toHaveText("Call alerts are on.");
  await button(alice, "Hang up").click();
  await worker.evaluate(() => void ((self as any).goOn = undefined));
  await screen.send(await rings(alice, device));
  await waits(worker);
  await bob.route("**/api/home", (route) => route.fulfill({ status: 410 }));
  await look(bob);
  await expect(bob.getByRole("heading", { name: "You are signed out on this browser" })).toBeVisible();
  await bob.waitForTimeout(1500);
  await goesOn(worker);
  await expect.poll(() => kept(bob)).toEqual([null, null]);
  await expect.poll(screen.shown).toEqual([]);
});

test("the browser plays the others after the first press", async ({ browser }) => {
  const { alice, bob, device, screen } = await ready(browser);
  await bob.goto("about:blank");
  await bob.addInitScript(() => {
    let touched = 0;
    addEventListener("click", ({ isTrusted }) => (touched += Number(isTrusted)), true);
    // Who listens to a press anywhere on the page.
    const listeners = ((window as any).listeners = new Set());
    const { addEventListener: add, removeEventListener: remove } = window;
    window.addEventListener = (type: string, act: any, ...rest: any[]) => (type === "click" && listeners.add(act), add.call(window, type, act, ...rest));
    window.removeEventListener = (type: string, act: any, ...rest: any[]) => (type === "click" && listeners.delete(act), remove.call(window, type, act, ...rest));
    // LiveKit looks at this as well.
    Object.defineProperty(AudioContext.prototype, "state", { get: () => (touched > 1 ? "running" : "suspended") });
    const play = HTMLMediaElement.prototype.play;
    (window as any).tries = 0;
    HTMLMediaElement.prototype.play = function () {
      (window as any).tries++;
      if (touched > 1 || this.muted) return play.call(this); // the first press comes at a bad moment
      this.pause();
      return Promise.reject(new DOMException("nobody touched the page", "NotAllowedError"));
    };
  });
  await screen.deliver(await rings(alice, device));
  await screen.press();
  await bob.goto(site);
  await talking(alice, bob);
  await expect(button(bob, "Turn on sound")).toBeVisible();
  const tries = () => bob.evaluate(() => (window as any).tries);
  const listeners = () => bob.evaluate(() => (window as any).listeners.size);
  expect(await listeners()).toBe(1);
  const before = await tries();
  await button(bob, "Turn on sound").click();
  await expect.poll(tries).toBeGreaterThan(before);
  await expect(button(bob, "Turn on sound")).toBeVisible();
  expect(await voices(bob)).toBe(0);
  await button(bob, "Turn on sound").click();
  await expect(button(bob, "Turn on sound")).toHaveCount(0);
  expect(await listeners()).toBe(0);
  expect(await voices(bob)).toBe(1);
  await expect(button(alice, "Turn on sound")).toHaveCount(0);

  // After the call no press has to do with it.
  await button(alice, "Hang up").click();
  await expect(messages(bob).last()).toHaveText(/^Call · /);
  await bob.goto("about:blank");
  await screen.deliver(await rings(alice, device));
  await screen.press();
  await bob.goto(site);
  await expect(button(bob, "Turn on sound")).toBeVisible();
  expect(await listeners()).toBe(1);
  await button(alice, "Hang up").click();
  await expect(messages(bob).last()).toHaveText(/^Call · /);
  expect(await listeners()).toBe(0);
  const last = await tries();
  await bob.locator(".profile").click();
  await bob.waitForTimeout(200);
  expect(await tries()).toBe(last);
});

test("a page rings for every call, and for as long as the call does", async ({ browser }) => {
  const [alice, bob] = await aliceAndBob(browser);
  await bob.addInitScript(() => {
    // When every note ends, by the clock of the page.
    const notes = ((window as any).notes = []) as number[];
    const stop = OscillatorNode.prototype.stop;
    OscillatorNode.prototype.stop = function (at) {
      notes.push(performance.now() + (at! - this.context.currentTime) * 1000);
      stop.call(this, at);
    };
    const ask = fetch;
    window.fetch = (what, ...rest) => {
      if (what === "/api/home") (window as any).asked = performance.now();
      return ask(what, ...rest);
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
  let left = 1000;
  await bob.route("**/api/home", async (route) => {
    const response = await route.fetch();
    const now = await response.json();
    if (now.call) now.call.left = left;
    await route.fulfill({ response, json: now });
  });
  const last = () => bob.evaluate(() => Math.max(...(window as any).notes) - (window as any).asked);
  await bob.reload();
  await expect(button(bob, "Answer")).toBeVisible();
  await expect.poll(notes).toBeGreaterThan(0);
  expect(await notes()).toBeLessThanOrEqual(5);
  expect(await last()).toBeLessThanOrEqual(1010); // the two clocks differ a little
  await expect(button(bob, "Answer")).toHaveCount(0); // it hears of no end, but there must have been one

  // The browser can keep the page silent for a while, and the clock of the sound stands still. What is over then does not come.
  await bob.addInitScript(() => {
    const resume = AudioContext.prototype.resume;
    // What the page does to the notifications when one can hear it.
    const look = ServiceWorkerContainer.prototype.getRegistration;
    (window as any).looks = 0;
    ServiceWorkerContainer.prototype.getRegistration = function (...what) {
      (window as any).looks++;
      return look.apply(this, what);
    };
    AudioContext.prototype.resume = async function () {
      await this.suspend();
      await new Promise((resolve) => ((window as any).goOn = resolve));
      return resume.call(this);
    };
  });
  for (const [all, wait] of [[4000, 2000], [1000, 1500]] as const) {
    left = all;
    await bob.reload();
    await expect(button(bob, "Answer")).toBeVisible();
    await expect.poll(() => bob.evaluate(() => typeof (window as any).goOn)).toBe("function");
    await bob.waitForTimeout(wait);
    expect(await notes()).toBe(0);
    const looks = () => bob.evaluate(() => (window as any).looks);
    const before = await looks();
    await bob.evaluate(() => (window as any).goOn());
    if (wait < all) {
      await expect.poll(notes).toBeGreaterThan(0);
      expect(await last()).toBeLessThanOrEqual(all + 10);
      expect(await looks()).toBe(before + 1);
    } else {
      await expect.poll(() => bob.evaluate(() => [...(window as any).ringing].length)).toBe(0);
      await bob.waitForTimeout(200);
      expect(await notes()).toBe(0);
      expect(await looks()).toBe(before);
    }
  }
});

test("notifications are turned on and off in each browser", async ({ browser }) => {
  const bob = await enter(browser, invite(), "Settings", both);
  await subscribes(bob);
  const asks = requests(bob, "/api/push");
  const answers = (status: number) => bob.route("**/api/push", (route) => status ? route.fulfill({ status, json: {} }) : route.abort());
  const wanted = async () => (await kept(bob)).map((it) => it !== null);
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
  await expect(bob.getByRole("alert")).toHaveText("Couldn’t turn off call alerts. Try again.");
  await expect(status(bob)).toHaveText("Call alerts are on.");
  expect(await wanted()).toEqual([true, true]);
  await bob.unroute("**/api/push");
  // It works in another tab, and this one stops to complain.
  const tab = await bob.context().newPage();
  await tab.goto(site);
  await button(tab, "Turn off").click();
  await expect(status(tab)).toHaveText("Keep this page open for calls.");
  await tab.close();
  await look(bob);
  await expect(status(bob)).toHaveText("Keep this page open for calls.");
  await expect(bob.getByRole("alert")).toHaveCount(0);
  expect(await wanted()).toEqual([false, false]);
  // The page can be closed after it has forgotten the choice and before the server has heard of it.
  await button(bob, "Turn on call alerts").click();
  await expect(status(bob)).toHaveText("Call alerts are on.");
  asks.length = 0;
  const closed = bob.waitForRequest((request) => request.url().endsWith("/api/push") && request.method() === "DELETE");
  await bob.route("**/api/push", () => {});
  await button(bob, "Turn off").click();
  await closed;
  await bob.goto("about:blank");
  await bob.unrouteAll({ behavior: "ignoreErrors" });
  await bob.goto(site);
  await expect(status(bob)).toHaveText("Keep this page open for calls.");
  await expect.poll(wanted).toEqual([false, false]);
  expect(asks).toEqual(["DELETE", "DELETE"]);
  asks.length = 0;
  // What another person wanted in this browser does not count.
  await bob.evaluate(async () => {
    await (await caches.open("alerts")).put("/choice", new Response("SOMEBODY"));
    localStorage.setItem("subscription", JSON.stringify({ endpoint: "https://fcm.googleapis.com/fcm/send/old", key: "old" }));
  });
  await bob.reload();
  await expect(status(bob)).toHaveText("Keep this page open for calls.");
  await expect(button(bob, "Turn on call alerts")).toBeEnabled();
  await expect.poll(wanted).toEqual([false, false]);
  expect(asks).toEqual(["DELETE"]); // the server says who is here now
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

    // As long as it works, nobody gets a new one, which can take long or fail.
    await bob.evaluate(() => localStorage.setItem("down", "yes"));
    const again = bob.waitForResponse("**/api/push");
    await bob.reload();
    expect((await again).status()).toBe(200);
    await expect(status(bob)).toHaveText("Call alerts are on.");
    expect(await subscription()).toBe(first);
    await bob.evaluate(() => localStorage.removeItem("down"));

    // The household of a backup does not know who listens. The page that is open tells it. For the server that looks as if the
    // push service had given the address up, so the page gets a new one.
    const copy = `${own.file}.copy`;
    const restored = `${own.file}.restored`;
    neod("backup", "-db", own.file, copy);
    await stop();
    neod("restore", "-db", restored, copy);
    // But not at once, and until then they are not on.
    await bob.route("**/api/push", (route) => route.abort());
    stop = await own.start(restored);
    await expect(status(bob)).toHaveText("Couldn’t turn on call alerts. Try again.", { timeout: 20_000 });
    expect(await subscription()).toBe(first);
    await bob.unroute("**/api/push");
    // The server says so, but that gets lost. It says the same again.
    let lost = 0;
    await bob.route("**/api/push", async (route) => {
      lost = (await route.fetch()).status();
      await route.abort();
    });
    await look(bob);
    await expect.poll(() => lost).toBe(409);
    await expect(status(bob)).toHaveText("Couldn’t turn on call alerts. Try again.");
    await bob.unroute("**/api/push");
    const answers: number[] = [];
    bob.on("response", (response) => response.url().endsWith("/api/push") && answers.push(response.status()));
    await look(bob);
    await expect(status(bob)).toHaveText("Call alerts are on.");
    expect(answers).toEqual([409, 200]);
    expect(await subscription()).not.toBe(first);

    // The browser has given it up.
    await bob.evaluate(() => localStorage.removeItem("subscription"));
    await look(bob);
    await expect.poll(subscription).not.toBeNull();
    // It belongs to another key.
    const second = await subscription();
    await bob.evaluate(() => localStorage.setItem("subscription", JSON.stringify({ ...JSON.parse(localStorage.getItem("subscription")!), key: "b2xk" })));
    await look(bob);
    await expect.poll(async () => JSON.parse((await subscription()) ?? "{}").key).not.toBe("b2xk");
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
    await expect.poll(() => kept(bob)).toEqual([null, null]);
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

  // If the word about the end of a call gets lost, its notification stays only until the next call.
  await (await screen.running()).evaluate(() => (self as any).registration.showNotification("Somebody is calling", { tag: "lost", data: { until: Date.now() - 1 } }));
  await button(alice, "Hang up").click();
  await screen.deliver(await rings(alice, device));
  expect((await screen.shown()).map(({ title }) => title)).not.toContain("Somebody is calling");
});

test("a page that says nothing does not keep the notification away", async ({ browser }) => {
  const { alice, bob, device, names, screen } = await ready(browser);
  // It is in front, but it can be from before an update, or its connection hangs.
  await bob.route(`${site}/`, (route) => route.fulfill({ contentType: "text/html", body: "<p>old" }));
  await bob.reload();
  await screen.deliver(await rings(alice, device));
  expect(await screen.shown()).toEqual(calling(names[0]));
  // It would not answer either.
  await screen.press();
  await expect.poll(screen.opened).toBe("/");
  const page = await bob.context().newPage();
  await page.goto(site);
  await talking(alice, page);
  await button(page, "Hang up").click();
  await expect(messages(page).last()).toHaveText(/^Call · /);

  // A window can be closed at the moment of the press, and the browser allows only one. The next press opens another.
  await hide(page, true);
  await screen.deliver(await rings(alice, device));
  const ringing = async () => (await screen.shown()).filter(({ actions }) => actions);
  await screen.press("", true);
  await page.close();
  await page.context().pages()[1]!.waitForTimeout(300);
  expect(await screen.opened()).toBeUndefined();
  expect(await ringing()).toEqual(calling(names[0]));
  // One that is out of sight comes to the front, but it is the old one, which does not answer.
  const worker = await screen.running();
  await worker.evaluate(() => {
    const worker = self as any;
    const wait = setTimeout;
    worker.waited = 0;
    worker.setTimeout = (act: (...what: any[]) => void, time: number, ...rest: any[]) =>
      wait((...what) => (worker.waited = time, act(...what)), time === 30_000 ? 500 : time, ...rest);
  });
  await sight(worker, "hidden");
  await screen.press();
  await expect.poll(() => worker.evaluate(() => (self as any).waited)).toBe(30_000);
  await bob.waitForTimeout(200);
  expect(await screen.opened()).toBeUndefined();
  expect(await ringing()).toEqual(calling(names[0]));
  // Now it is in sight.
  await sight(worker, "visible");
  await screen.press();
  await expect.poll(screen.opened).toBe("/");
  const next = await bob.context().newPage();
  await next.goto(site);
  await talking(alice, next);
});

test("whoever turns the notifications off gets none, even if the browser fails at it", async ({ browser }) => {
  const bob = await enter(browser, invite(), "Broken", both);
  await subscribes(bob);
  await bob.addInitScript(() => {
    const fails = (part: string, all: any, name: string) => {
      const act = all[name];
      all[name] = function (...what: any[]) {
        return (window as any).broken === part ? Promise.reject(new DOMException("broken", "UnknownError")) : act.apply(this, what);
      };
    };
    fails("worker", ServiceWorkerContainer.prototype, "getRegistration");
    fails("choice", CacheStorage.prototype, "delete");
  });
  const breaks = (part?: string) => bob.evaluate((part) => void ((window as any).broken = part), part);
  await bob.reload();
  await button(bob, "Turn on call alerts").click();
  await expect(status(bob)).toHaveText("Call alerts are on.");
  // As long as the browser remembers the choice, a page would turn them on again.
  await breaks("choice");
  const deletions = requests(bob, "/api/push");
  await button(bob, "Turn off").click();
  await expect(bob.getByRole("alert")).toHaveText("Couldn’t turn off call alerts. Try again.");
  await expect(status(bob)).toHaveText("Call alerts are on.");
  expect(deletions).toEqual([]);
  await breaks("worker");
  await button(bob, "Turn off").click();
  await expect(status(bob)).toHaveText("Keep this page open for calls.");
  await expect(bob.getByRole("alert")).toHaveCount(0);
  await breaks();
  const asks = requests(bob, "/api/push");
  await look(bob);
  await bob.waitForTimeout(300);
  await bob.reload();
  await expect(button(bob, "Turn on call alerts")).toBeEnabled();
  await bob.waitForTimeout(300);
  await expect(status(bob)).toHaveText("Keep this page open for calls.");
  // The subscription could not go then, so it goes now.
  await expect.poll(() => kept(bob)).toEqual([null, null]);
  expect(asks).toEqual(["DELETE"]);

  // Or if it takes long to find what is shown. That goes later, but not what came after they were turned on again.
  const shown = () => bob.evaluate(async () => (await (await navigator.serviceWorker.getRegistration())!.getNotifications()).map(({ title }) => title));
  for (const part of ["getRegistration", "getNotifications"] as const) {
    await bob.reload();
    await button(bob, "Turn on call alerts").click();
    await expect(status(bob)).toHaveText("Call alerts are on.");
    await hide(bob, true); // a page in front takes away whatever does not ring
    await bob.evaluate(async (part) => {
      const worker = (await navigator.serviceWorker.getRegistration())!;
      const show = (window as any).show = (title: string) => worker.showNotification(title, { tag: title, data: { call: title, at: Date.now() } });
      await navigator.locks.request("notifications", () => show("First"));
      const all: any = part === "getRegistration" ? ServiceWorkerContainer.prototype : ServiceWorkerRegistration.prototype;
      const read = all[part];
      const late = new Promise<void>((resolve) => ((window as any).goOn = resolve));
      all[part] = async function (...what: any[]) {
        await late;
        return read.apply(this, what);
      };
    }, part);
    await button(bob, "Turn off").click();
    await expect(status(bob)).toHaveText("Keep this page open for calls.");
    await expect(button(bob, "Turn on call alerts")).toBeEnabled();
    await bob.evaluate(async () => {
      await (window as any).show("Second");
      (window as any).goOn();
    });
    await expect.poll(shown).toEqual(["Second"]);
    await bob.evaluate(async () => {
      for (const notification of await (await navigator.serviceWorker.getRegistration())!.getNotifications()) notification.close();
    });
  }
});

test("calls and messages do not depend on the notifications", async ({ browser }) => {
  const [alice, bob] = await aliceAndBob(browser, both);
  await bob.addInitScript(() => {
    const fails = () => Promise.reject(new DOMException("broken", "UnknownError"));
    ServiceWorkerContainer.prototype.getRegistration = fails;
    CacheStorage.prototype.match = fails;
    CacheStorage.prototype.open = fails;
  });
  await bob.reload();
  await expect(status(bob)).toHaveText("Couldn’t turn on call alerts. Try again.");
  await button(bob, "Try again").click();
  await expect(button(bob, "Try again")).toBeEnabled();
  await button(alice, "Call").click();
  await button(bob, "Answer").click();
  await talking(alice, bob);
});

test("a tab of somebody who was here before turns nothing off", async ({ browser }) => {
  // This tab still asks the server when somebody else gets the browser. Either the whole answer takes long, or only its text.
  for (const late of ["home", "text", "signed out"]) {
    const old = await enter(browser, invite(), "Before", both);
    await subscribes(old);
    await old.reload();
    await button(old, "Turn on call alerts").click();
    await expect(status(old)).toHaveText("Call alerts are on.");
    (await line(old)).mute(); // it asks only when the test wants it
    await expect(status(old)).toHaveText("Call alerts are on.");
    let goOn: (() => void) | undefined;
    if (late === "text") {
      await old.evaluate(() => {
        const read = Response.prototype.json;
        Response.prototype.json = async function () {
          Response.prototype.json = read;
          await new Promise((resolve) => ((window as any).goOn = resolve));
          return read.call(this);
        };
      });
    } else {
      await old.route("**/api/home", async (route) => {
        const response = await route.fetch();
        await new Promise<void>((resolve) => (goOn = resolve));
        await (late === "home" ? route.fulfill({ response }) : route.fulfill({ status: 410 }));
      }, { times: 1 });
    }
    await look(old);
    if (late === "text") await expect.poll(() => old.evaluate(() => typeof (window as any).goOn)).toBe("function");
    else await expect.poll(() => goOn).toBeDefined();
    await old.context().clearCookies(); // somebody else gets this browser
    const page = await old.context().newPage();
    await page.goto(invite());
    await page.getByLabel("Your name").fill("After");
    await button(page, "Accept the invitation").click();
    // The late answer brings back the cookie of the person before, so nobody signs in until it is there.
    await page.waitForTimeout(300);
    await expect(page.locator(".profile")).toHaveCount(late === "text" ? 1 : 0);
    goOn?.();
    await expect(page.locator(".profile")).toHaveText(/After$/);
    await button(page, "Turn on call alerts").click();
    await expect(status(page)).toHaveText("Call alerts are on.");
    const before = await kept(page);
    expect(before).toEqual([(await home(page)).device, expect.any(String)]);
    const answers: number[] = [];
    old.on("response", (response) => response.url().endsWith("/api/push") && answers.push(response.status()));
    if (late === "text") {
      await old.evaluate(() => (window as any).goOn());
      await expect.poll(() => answers[0]).toBe(410); // that is not the person who is here now
    }
    await look(old);
    await expect(old.locator(".profile")).toHaveText(/After$/);
    await expect(status(old)).toHaveText("Call alerts are on.");
    await page.evaluate(() => navigator.locks.request("alerts", () => {})); // nobody is still at it
    expect(await kept(page)).toEqual(before);
  }
});

test("a tab that still shows somebody else cannot turn the notifications off", async ({ browser }) => {
  const old = await enter(browser, invite(), "Earlier", both);
  await subscribes(old);
  await old.reload();
  await button(old, "Turn on call alerts").click();
  await expect(status(old)).toHaveText("Call alerts are on.");
  (await line(old)).mute(); // it hears of nothing
  await expect(status(old)).toHaveText("Call alerts are on.");
  await forgets(old); // somebody else gets this browser
  const page = await old.context().newPage();
  await page.goto(invite());
  await page.getByLabel("Your name").fill("Later");
  await button(page, "Accept the invitation").click();
  await expect(page.locator(".profile")).toHaveText(/Later$/);
  await button(page, "Turn on call alerts").click();
  await expect(status(page)).toHaveText("Call alerts are on.");
  const before = await kept(page);
  expect(before).toEqual([(await home(page)).device, expect.any(String)]);

  await expect(old.locator(".profile")).toHaveText(/Earlier$/);
  const asks = requests(old, "/api/push");
  await button(old, "Turn off").click();
  await expect(old.getByRole("alert")).toHaveText("Couldn’t turn off call alerts. Try again.");
  expect(asks).toEqual([]); // had it asked, the choice would be gone until the answer
  expect(await kept(page)).toEqual(before);
});

test("whoever accepts an invitation does not wait long for another tab", async ({ browser }) => {
  const old = await enter(browser, invite(), "Waiting");
  (await line(old)).mute();
  let goOn = () => {};
  const late = new Promise<void>((resolve) => (goOn = resolve));
  const asked = old.waitForRequest("**/api/home");
  await old.route("**/api/home", async (route) => {
    await late;
    await route.fulfill({ status: 410 });
  }, { times: 1 });
  await look(old);
  await asked;
  await old.context().clearCookies();
  const page = await old.context().newPage();
  await page.addInitScript(() => {
    const wait = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (time) => wait(time === 15_000 ? 1500 : time);
  });
  await page.goto(invite());
  await page.getByLabel("Your name").fill("Newcomer");
  const joins = requests(page, "/api/join");
  await button(page, "Accept the invitation").click();
  await expect(page.getByText("That did not work. Check the internet connection and try again.")).toBeVisible();
  const answered = old.waitForResponse((response) => response.status() === 410);
  goOn();
  await answered;
  await page.waitForTimeout(200);
  expect(joins).toEqual([]); // it does not come later by itself
  await button(page, "Accept the invitation").click();
  await expect(page.locator(".profile")).toHaveText(/Newcomer$/);
});

test("whoever allows the notifications too late turns nothing on", async ({ browser }) => {
  const old = await enter(browser, invite(), "Slow", both);
  await subscribes(old);
  await old.evaluate(() => localStorage.setItem("asks", "yes"));
  await old.addInitScript(() => {
    if (!localStorage.getItem("asks")) return;
    Notification.requestPermission = () => new Promise((resolve) => ((window as any).allow = () => resolve("granted")));
  });
  await old.reload();
  await button(old, "Turn on call alerts").click();
  await expect.poll(() => old.evaluate(() => typeof (window as any).allow)).toBe("function");
  await old.route("**/api/home", (route) => route.abort());
  await old.evaluate(() => localStorage.removeItem("asks"));
  await forgets(old);
  const page = await old.context().newPage();
  await page.goto(invite());
  await page.getByLabel("Your name").fill("Quick");
  await button(page, "Accept the invitation").click();
  await button(page, "Turn on call alerts").click();
  await expect(status(page)).toHaveText("Call alerts are on.");
  const before = await kept(page);
  await old.evaluate(() => (window as any).allow());
  await expect(status(old)).toHaveText("Couldn’t turn on call alerts. Try again.");
  expect(await kept(page)).toEqual(before);
});
