import { patience, type Home, type Visit } from "./household";
import { language } from "./texts";

/**
 * Notifications about calls while this page is closed. "starting": the server does not know yet that this browser wants them.
 * "failed": it still does not.
 */
export type AlertState = "off" | "starting" | "on" | "blocked" | "unsupported" | "failed";

const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window && "locks" in navigator && "caches" in window;
const registration = async () => (supported ? navigator.serviceWorker.getRegistration() : undefined);

/** One tab at a time, or one would turn on what another turns off. */
const alone = (act: () => Promise<void>) => navigator.locks.request("alerts", act);

/**
 * The device whose person asked for them. That the browser allows them is not enough: somebody else could have done that. The
 * worker reads it too, and it has no localStorage.
 */
const chosen = async () => (await caches.match("/choice"))?.text();
const choose = async (device: string) => (await caches.open("alerts")).put("/choice", new Response(device));

/** Nothing reaches this browser any more, and nothing about calls stays on its screen. */
async function dispose(): Promise<void> {
  const worker = await registration();
  // What the worker is about to show at this moment comes before that or not at all.
  await navigator.locks.request("notifications", async () => {
    await caches.delete("alerts");
    for (const notification of await worker?.getNotifications() ?? []) notification.close();
  });
  await (await worker?.pushManager.getSubscription())?.unsubscribe().catch(() => {});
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

  turnOff = (): Promise<void> => this.busily(() => alone(async () => {
    if (await this.tell() !== 200) return this.show({ stuck: true });
    this.told = "";
    this.show({ state: "off" });
    await dispose();
  }));

  private async busily(act: () => Promise<void>): Promise<void> {
    this.show({ busy: true, stuck: false });
    await act().catch(() => {});
    this.show({ busy: false });
  }

  /** Compares what the person wants with the browser and the server. wish: they have just said it. */
  private async check(wish = false): Promise<void> {
    if (supported) await alone(async () => this.show({ state: await this.look(wish).catch(() => "failed" as const) }));
  }

  private async look(wish: boolean): Promise<AlertState> {
    const last = await chosen();
    // Somebody else has been here, but that can also be the person after this one. The server answers only whoever is signed in
    // now, and nobody else changes anything.
    if (last !== this.device && (wish || last !== undefined)) {
      if (await this.tell() !== 200) return wish ? "failed" : "off";
      if (last !== undefined) await dispose();
    }
    if (Notification.permission === "denied") return "blocked";
    if (Notification.permission !== "granted" || !wish && last !== this.device) return "off";
    if (wish) this.show({ state: "starting" });
    await choose(this.device);
    await navigator.serviceWorker.register("/sw.js");
    const { pushManager } = await navigator.serviceWorker.ready;
    const anew = async () => {
      await (await pushManager.getSubscription())?.unsubscribe();
      return pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: this.key });
    };
    const old = await pushManager.getSubscription();
    const fits = old !== null && spelled(old.options.applicationServerKey) === this.key;
    // To get a new one takes a while and can fail, so one that works stays.
    let subscription = fits ? old : await anew();
    let status = await this.tell(subscription);
    // 409: the server knows the address from another device. 201: it did not know this old one, perhaps because the push service
    // has given it up.
    if (status === 409 || status === 201 && fits) status = await this.tell(subscription = await anew());
    if (status === 422) return "unsupported"; // it does not know the push service of this browser
    if (status === 200 || status === 201) this.told = subscription.endpoint;
    // Without an answer everything is as it was.
    else if (status !== 0 || this.told !== subscription.endpoint) return "failed";
    return "on";
  }

  /** Tells the server where it reaches this browser, or that it shall not. Returns the status of the answer, 0 without one. */
  private tell(subscription?: PushSubscription): Promise<number> {
    const body = subscription && JSON.stringify({ ...subscription.toJSON(), language });
    return fetch("/api/push", { method: body ? "PUT" : "DELETE", headers: { device: this.device }, body, signal: AbortSignal.timeout(patience) })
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
let checks: (Named & { port: MessagePort })[] = [];
/** The person pressed Answer in a notification. It counts until this moment, and only for the next home that they see. */
let press: Named & { until: number } | undefined;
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
    if (document.hidden) press = undefined; // the person went away again
  });
}

/** Calls act when the worker says something. */
export function onWord(act: () => void): void {
  heed = act;
}

/** Whether one can hear this page ring, and for which call. Then no notification has to. */
export function rung(call?: string): void {
  heard = call;
  if (call === undefined) return;
  for (const { port } of checks.filter((check) => check.call === call)) port.postMessage(true);
  checks = checks.filter((check) => check.call !== call);
  void sweep((notification) => notification.call === call);
}

/** The person has answered or declined on this page. What the worker still wants to show about that call comes too late. */
export function decided(call: string): void {
  registration().then((worker) => worker?.active?.postMessage(call)).catch(() => {});
}

/** Everything about notifications is only a help. If the browser fails at it, calls and messages go on. */
async function sweep(which: (notification: Named) => boolean, all = registration().then((worker) => worker?.getNotifications())): Promise<void> {
  for (const notification of await all.catch(() => {}) ?? []) if (which(notification.data)) notification.close();
}

/**
 * Must run before the page asks for its home, because that home knows nothing about a later call. With the home it takes away the
 * notifications that this page replaces, answers the worker, and tells whether the person just pressed Answer for the call that
 * rings.
 */
export async function notices(): Promise<(now: Visit) => boolean> {
  const shown = registration().then((worker) => worker?.getNotifications());
  const last = supported ? await chosen().catch(() => undefined) : undefined;
  await shown.catch(() => {});
  const asked = checks.splice(0);
  const pressed = press;
  return (now) => {
    // Nobody is signed in here, and whoever comes next decides anew. Somebody can have done that since.
    if ((now === "outside" || now === "signed-out") && last !== undefined) {
      alone(async () => {
        if (await chosen() === last) await dispose();
      }).catch(() => {});
    }
    const home = typeof now === "object" ? now : undefined;
    const rings = home?.call?.rings ? home.call.id : undefined;
    const seen = home !== undefined && !document.hidden;
    if (seen) void sweep(({ call }) => call !== rings || call === heard, shown);
    for (const check of asked) {
      // Until somebody touches the page, the browser keeps it silent. Otherwise it begins to ring in a moment, see rung().
      if (seen && check.call === rings && check.call !== heard && navigator.userActivation.hasBeenActive) checks.push(check);
      else check.port.postMessage(seen && (check.call !== rings || check.call === heard));
    }
    const fits = pressed !== undefined && pressed === press && pressed.call === rings && pressed.device === home!.device && Date.now() < pressed.until;
    // It waits only for the page to come to the front.
    if (pressed === press && !(fits && document.hidden)) press = undefined;
    return fits && !document.hidden;
  };
}
