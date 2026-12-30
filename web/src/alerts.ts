import { patience, type Home, type Press, type Visit } from "./household";
import { language } from "./texts";

/**
 * Notifications about calls while this page is closed. "starting": the server does not know yet that this browser wants them.
 * "failed": it still does not.
 */
export type AlertState = "off" | "starting" | "on" | "blocked" | "unsupported" | "failed";

const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window && "locks" in navigator && "caches" in window;
const registration = async () => (supported ? navigator.serviceWorker.getRegistration() : undefined);

/** One tab at a time, or one would turn on what another turns off. */
const alone = <T>(act: () => Promise<T>): Promise<T> => navigator.locks.request("alerts", act);

/**
 * The device whose person asked for them. That the browser allows them is not enough: somebody else could have done that. The
 * worker reads it too, and it has no localStorage.
 */
const chosen = async () => (await caches.match("/choice"))?.text();
const choose = async (device: string) => (await caches.open("alerts")).put("/choice", new Response(device));

/** What the browser says within a second. Otherwise undefined: nobody waits longer for that. */
function soon<T>(ask: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
  const signal = AbortSignal.timeout(1000);
  const late = new Promise<undefined>((resolve) => signal.addEventListener("abort", () => resolve(undefined)));
  return Promise.race([ask(signal).catch(() => undefined), late]);
}

/**
 * What is shown now. Chrome can lose a notification when somebody asks for the list in the moment that it begins to show it, so the
 * worker and the pages take turns.
 */
const notifications = () => soon(async (signal) => {
  const worker = await registration();
  return worker ? navigator.locks.request("notifications", { signal }, () => worker.getNotifications()) : [];
});

/** Nobody wants them here any more. If the worker is just showing something, that comes before. */
const dispose = async () => clear(await navigator.locks.request("choice", async () => {
  await caches.delete("alerts");
  return Date.now();
}));

/** Nothing reaches this browser any more, and nothing about calls that was shown until then stays on its screen. */
async function clear(since: number): Promise<void> {
  const found = registration();
  await Promise.all([
    // Also if that takes long. But then somebody can have turned them on again, and what came after that stays.
    soon(async () => {
      const worker = await found;
      await navigator.locks.request("notifications", async () => {
        for (const notification of await worker?.getNotifications() ?? []) if (notification.data.at <= since) notification.close();
      });
    }),
    soon(async (signal) => {
      const old = await (await found)?.pushManager.getSubscription();
      if (!signal.aborted) await old?.unsubscribe();
    }),
  ]);
}

export class Alerts {
  state: AlertState;
  busy = false;
  /** It did not work to turn them off. */
  stuck = false;
  private run = "";
  private key = "";
  /** Since when a new home is a reason to compare everything again. */
  private due = Infinity;
  /** The address that the server has. */
  private told = "";

  constructor(private device: string, private changed: () => void) {
    const permission = supported && Notification.permission;
    this.state = !permission ? "unsupported" : permission === "denied" ? "blocked" : permission === "granted" ? "starting" : "off";
  }

  /** While the page was out of sight, everything can have changed. */
  returned = (): void => void (this.due = performance.now());

  /** After a start the server can be one from a backup, which does not know this browser. */
  follow({ run, pushKey, asked }: Home): void {
    if (run === this.run && asked < this.due) return;
    if (run !== this.run) this.told = "";
    this.run = run;
    this.key = pushKey;
    this.due = Infinity;
    void this.check();
  }

  /** Must run in a click handler, because the browser asks the person. */
  turnOn = (): Promise<void> => this.busily(async () => {
    await Notification.requestPermission();
    await this.check(true);
  });

  turnOff = (): Promise<void> => this.busily(async () => {
    const done = await alone(async () => {
      // As a whole or not at all: while the server is asked, the worker shows nothing.
      const since = await navigator.locks.request("choice", { signal: AbortSignal.timeout(1000) }, async () => {
        const last = await chosen();
        if (last !== undefined && last !== this.device) return undefined; // somebody else uses this browser now
        await caches.delete("alerts");
        if (await this.tell() === 200) return Date.now();
        if (last !== undefined) await choose(last);
        return undefined;
      });
      if (since === undefined) return false;
      this.told = "";
      await clear(since);
      return true;
    }).catch(() => false);
    this.show(done ? { state: "off" } : { stuck: true });
  });

  private async busily(act: () => Promise<void>): Promise<void> {
    this.show({ busy: true, stuck: false });
    await act().catch(() => {});
    this.show({ busy: false });
  }

  /** Compares what the person wants with the browser and the server. wish: they have just said it. */
  private async check(wish = false): Promise<void> {
    if (supported) await alone(async () => {
      const state = await this.look(wish).catch(() => "failed" as const);
      this.show({ state, stuck: this.stuck && state === "on" }); // another tab can have turned them off
    });
  }

  private async look(wish: boolean): Promise<AlertState> {
    const last = await chosen();
    // Somebody else has been here, but that can also be the person after this one. Or the page was closed while it turned them off.
    // The server answers only whoever is signed in now, and nobody else changes anything.
    const rest = last !== undefined
      || !wish && await soon(async () => (await registration())?.pushManager.getSubscription());
    if (last !== this.device && (wish || rest)) {
      if (await this.tell() !== 200) return wish ? "failed" : "off";
      if (rest) await dispose();
    }
    if (Notification.permission === "denied") return "blocked";
    if (Notification.permission !== "granted" || !wish && last !== this.device) return "off";
    if (wish) this.show({ state: "starting" });
    await choose(this.device);
    await navigator.serviceWorker.register("/sw.js");
    const { pushManager } = await navigator.serviceWorker.ready;
    const anew = async (old: PushSubscription | null) => {
      await old?.unsubscribe();
      const subscription = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: this.key });
      if (subscription.endpoint === old?.endpoint) throw new Error("the browser keeps its old address");
      return subscription;
    };
    const old = await pushManager.getSubscription();
    const kept = old !== null && spelled(old.options.applicationServerKey) === this.key;
    // To get a new one takes a while and can fail, so one that works stays.
    let subscription = kept ? old : await anew(old);
    let status = await this.tell(subscription, kept);
    // The server knows the address from another device, or not any more: the push service can have given it up.
    if (status === 409) status = await this.tell(subscription = await anew(subscription));
    if (status === 422) return "unsupported"; // it does not know the push service of this browser
    if (status === 200) this.told = subscription.endpoint;
    // Without an answer everything is as it was.
    else if (status !== 0 || this.told !== subscription.endpoint) return "failed";
    return "on";
  }

  /**
   * Tells the server where it reaches this browser, or that it shall not. kept: only if it knows that address already. Returns the
   * status of the answer, 0 without one.
   */
  private tell(subscription?: PushSubscription, kept = false): Promise<number> {
    const body = subscription && JSON.stringify({ ...subscription.toJSON(), language, kept });
    return fetch("/api/push", { method: body ? "PUT" : "DELETE", headers: { device: this.device }, body, keepalive: true, signal: AbortSignal.timeout(patience) })
      .then(({ status }) => status, () => 0);
  }

  private show(now: Partial<Pick<Alerts, "state" | "busy" | "stuck">>): void {
    Object.assign(this, now);
    this.changed();
  }
}

/** A key as the server writes it. */
const spelled = (key: ArrayBuffer | null) =>
  key && btoa(String.fromCharCode(...new Uint8Array(key))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

interface Named {
  call: string;
  device: string;
}

/** The worker asks whether this page tells the person enough about a call. */
const checks: (Named & { port: MessagePort })[] = [];
/** The person pressed Answer in a notification. That counts only for the next home that they see. */
let press: Named & Press | undefined;
/** When the person last went away from this page. */
let away = 0;
/** Whoever goes away takes back what they pressed, also if they return at once, or this page hears of it only later. */
export const stands = ({ at, until }: Press): boolean => at > away && Date.now() < until;
/** The call for which one can hear this page ring. */
let heard: string | undefined;
let heed = () => {};

// From the first moment, as the first home comes later than the word for which the browser opened this page.
if (supported) {
  navigator.serviceWorker.addEventListener("message", ({ data: { kind, ...word }, ports: [port] }) => {
    if (kind === "here") return port!.postMessage(true);
    if (kind === "check" && document.hidden) return port!.postMessage(false);
    if (kind === "check") checks.push({ ...word, port: port! });
    if (kind === "answer") press = word;
    heed();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) return;
    away = Date.now();
    for (const { port } of checks.splice(0)) port.postMessage(false);
  });
}

/** Calls act when the worker says something. */
export function onWord(act: () => void): void {
  heed = act;
}

/**
 * Whether one can hear this page ring, and for which call. Then no notification has to. But a page that nobody sees leaves it
 * there, because the person needs it to answer.
 */
export function rung(call?: string): void {
  heard = call;
  if (call === undefined || document.hidden) return;
  for (const check of checks.splice(0)) {
    if (check.call === call) check.port.postMessage(true);
    else checks.push(check);
  }
  void notifications().then((all) => sweep(all, (notification) => notification.call === call));
}

/** The person has answered or declined on this page. What the worker still wants to show about that call comes too late. */
export function decided(call: string): void {
  registration().then((worker) => worker?.active?.postMessage(call)).catch(() => {});
}

function sweep(all: Notification[] | undefined, which: (notification: Named) => boolean): void {
  if (document.hidden) return; // without the page in sight the person needs them
  for (const notification of all ?? []) if (which(notification.data)) notification.close();
}

/**
 * Must run before the page asks for its home, because that home knows nothing about a later call. With the home it takes away the
 * notifications that this page replaces, answers the worker, and tells if the person just pressed Answer for the call that rings. All this is only a help. If the browser fails at it, calls and messages go on.
 */
export async function notices(): Promise<(now: Visit) => Press | undefined> {
  const shown = document.hidden ? undefined : await notifications();
  const asked = checks.splice(0);
  const pressed = press;
  return (now) => {
    // Nobody is signed in here, and whoever comes next decides anew. That is later than this, see inTurn().
    if (supported && (now === "outside" || now === "signed-out")) alone(dispose).catch(() => {});
    const home = typeof now === "object" ? now : undefined;
    const rings = home?.call?.rings ? home.call.id : undefined;
    const seen = home !== undefined && !document.hidden;
    if (seen) sweep(shown, ({ call }) => call !== rings || call === heard);
    for (const check of asked) {
      // Until somebody touches the page, the browser keeps it silent. Otherwise it begins to ring in a moment, see rung().
      if (seen && check.call === rings && check.call !== heard && navigator.userActivation.hasBeenActive) checks.push(check);
      // The notification of a call that is over can still say that it rings. If the page could not look, the worker replaces it.
      else check.port.postMessage(seen && (check.call === rings ? check.call === heard : shown !== undefined));
    }
    const fits = pressed !== undefined && pressed === press && pressed.call === rings && pressed.device === home!.device && stands(pressed);
    // It waits only for the page to come to the front.
    if (pressed === press && !(fits && document.hidden)) press = undefined;
    return fits && !document.hidden ? pressed : undefined;
  };
}
