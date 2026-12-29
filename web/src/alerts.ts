import { patience, type Home, type Visit } from "./household";
import { language } from "./texts";

/**
 * Notifications about calls while this page is closed. "starting": the server does not know yet that this browser wants them.
 * "failed": it still does not.
 */
export type AlertState = "off" | "starting" | "on" | "blocked" | "unsupported" | "failed";

/**
 * The device whose person asked for them. That the browser allows them is not enough: somebody else could have done that.
 */
const choice = "alerts";

const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const registration = async () => (supported ? navigator.serviceWorker.getRegistration() : undefined);

/** One tab at a time, or one would turn on what another turns off. */
const alone = (act: () => Promise<void>) => navigator.locks.request("alerts", act);

/** Nothing reaches this browser any more, and nothing about calls stays on its screen. */
async function dispose(): Promise<void> {
  localStorage.removeItem(choice);
  const worker = await registration();
  await (await worker?.pushManager.getSubscription())?.unsubscribe().catch(() => {});
  for (const notification of await worker?.getNotifications() ?? []) notification.close();
}

/** Nobody is signed in here. Whoever comes next decides anew. */
export const forget = async () => {
  if (supported) await alone(dispose);
};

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
    this.state = !supported ? "unsupported" : Notification.permission === "denied" ? "blocked" : this.wanted() ? "starting" : "off";
  }

  private wanted = () => localStorage.getItem(choice) === this.device && Notification.permission === "granted";

  /** While the page was out of sight, everything can have changed. */
  returned = (): void => void (this.due = performance.now());

  /**
   * After a start the server can be one from a backup, which does not know this browser. Only a new home is a reason to act: it
   * says that still the same person is signed in, and an old tab must not turn off what somebody else has turned on.
   */
  follow({ run, pushKey, asked }: Home): void {
    if (run === this.run && asked < this.due) return;
    this.run = run;
    this.key = pushKey;
    this.due = Infinity;
    void this.check();
  }

  /** Must run in a click handler, because the browser asks the person. */
  async turnOn(): Promise<void> {
    this.show({ busy: true });
    if (await Notification.requestPermission() === "granted") localStorage.setItem(choice, this.device);
    if (this.wanted()) this.show({ state: "starting" });
    await this.check();
    this.show({ busy: false });
  }

  async turnOff(): Promise<void> {
    this.show({ busy: true, stuck: false });
    await alone(async () => {
      if (await this.tell() !== 200) return this.show({ stuck: true });
      this.show({ state: "off" });
      await dispose();
    });
    this.show({ busy: false });
  }

  /** Compares what the person wants with the browser and the server. */
  private async check(): Promise<void> {
    if (supported) await alone(async () => this.show({ state: await this.look() }));
  }

  private async look(): Promise<AlertState> {
    if (localStorage.getItem(choice) !== this.device) await dispose();
    if (Notification.permission === "denied") return "blocked";
    if (!this.wanted()) return "off";
    try {
      await navigator.serviceWorker.register("/sw.js");
      const { pushManager } = await navigator.serviceWorker.ready;
      // The browser gives the subscription that it has, unless that one belongs to another key.
      const subscribe = () => pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: this.key });
      const anew = async () => {
        await (await pushManager.getSubscription())?.unsubscribe();
        return subscribe();
      };
      let subscription = await subscribe().catch(anew);
      let status = await this.tell(subscription);
      if (status === 409) status = await this.tell(subscription = await anew()); // the server knows the address from another device
      if (status === 422) return "unsupported"; // it does not know the push service of this browser
      if (status === 200) this.told = subscription.endpoint;
      // Without an answer everything is as it was.
      return status === 200 || status === 0 && this.told === subscription.endpoint ? "on" : "failed";
    } catch {
      return "failed";
    }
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

/** What the worker says about a call. With a port it asks whether this page tells enough, without one the person pressed Answer. */
interface Word {
  call: string;
  device: string;
  port?: MessagePort;
}

const words: Word[] = [];
let heed = () => {};

// From the first moment, as the first home comes later than the word for which the browser opened this page.
navigator.serviceWorker?.addEventListener("message", ({ data: { call, device }, ports: [port] }) => {
  if (port && document.hidden) return port.postMessage(false);
  words.push({ call, device, port });
  heed();
});

/** Calls act when the worker says something. */
export function onWord(act: () => void): void {
  heed = act;
}

/**
 * Must run before the page asks for its home, because that home knows nothing about a later call. With the home it takes away the
 * notifications that this page replaces, answers the worker, and tells whether the person just pressed Answer for the call that
 * rings. A press counts once, for the first home after it that they see.
 */
export async function notices(): Promise<(now: Visit) => boolean> {
  const shown = document.hidden ? [] : await (await registration())?.getNotifications() ?? [];
  const asked = document.hidden ? [] : words.splice(0);
  return (now) => {
    const home = typeof now === "object" ? now : undefined;
    const rings = home?.call?.rings ? home.call.id : undefined;
    // Until somebody touches the page, the browser keeps it silent. Then only the notification can be heard.
    const enough = ({ call }: Word) => home !== undefined && !document.hidden && (call !== rings || navigator.userActivation.hasBeenActive);
    for (const notification of shown) if (enough(notification.data)) notification.close();
    for (const word of asked) word.port?.postMessage(enough(word));
    return !document.hidden && asked.some(({ call, device, port }) => !port && call === rings && device === home!.device);
  };
}
