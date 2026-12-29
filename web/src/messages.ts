import { patience, random, type Contact } from "./household";

/** A message in its place in the conversation. */
export interface Event {
  seq: number;
  id: string;
  /** Account of the sender. */
  from: string;
  version: number;
  /** Only clients look inside. */
  payload: string;
  at: number;
  /** Not a message: what became of a call from that account, as the server wrote it down. */
  call?: "ended" | "declined" | "cancelled" | "missed" | "busy";
  seconds?: number;
}

/** "refused": the same request will never succeed. "unreachable": it may, later. */
export type Failure = "refused" | "unreachable" | "signed-out";

/**
 * The device says for whom this page was opened. The server answers only as long as that is who is signed in.
 * keepalive: the browser sends it even if the page is closed at this moment. Only for small bodies.
 */
export async function ask<T>(device: string, path: string, body?: unknown, keepalive = false): Promise<T | Failure> {
  try {
    const post = body === undefined ? {} : { method: "POST", body: JSON.stringify(body), keepalive };
    // Everything can be repeated, so a request that hangs must not hold up the next one.
    const response = await fetch(path, { headers: { device }, signal: AbortSignal.timeout(patience), ...post });
    if (response.ok) return await response.json();
    if ([401, 410].includes(response.status)) return "signed-out";
    if (response.status < 500 && ![408, 425, 429].includes(response.status)) return "refused";
  } catch {
    // No connection.
  }
  return "unreachable";
}

/** What a person wrote, or undefined if a newer client sent something that this one cannot read. */
export function textOf({ version, payload }: { version: number; payload: string }): string | undefined {
  try {
    const { text } = JSON.parse(payload);
    if (version === 1 && typeof text === "string") return text;
  } catch {
    // Not for this version.
  }
  return undefined;
}

export interface Pending {
  id: string;
  /** Account of the other person, or a group. */
  to: string;
  /** Kept with the message: it must never go to a person instead, whatever the server knows when it is sent. */
  group?: boolean;
  version: number;
  payload: string;
  at: number;
  account: string;
  device: string;
  /** Place in the conversation, once it is sent. */
  seq?: number;
  state: "pending" | "sent" | "refused";
}

/** Whether this event is that message. The ID alone does not say it: the server refuses an ID with other content. */
export const isSame = (event: Event, message: Pending) => event.id === message.id && event.from === message.account &&
  event.version === message.version && event.payload === message.payload;

/** A page from before there were groups can still be open. It would ask for a person with the ID of the group, so it must not find these. */
const prefixes = ["message:", "group:"] as const;
const keyOf = ({ id, group }: Pending) => prefixes[group ? 1 : 0] + id;

/**
 * Messages on their way to the server. Each has its own entry in the storage of the browser, so they survive a reload
 * and a second tab does not disturb them. Whatever is sent twice arrives once, because the ID stays the same.
 */
export class Outbox {
  /** The last attempt did not get through. */
  stuck = false;
  /** Half-written messages by contact, gone with the page. */
  readonly drafts = new Map<string, string>();
  private sent: Pending[] = [];
  private run = "";
  private busy = false;
  private timer = 0;

  constructor(private account: string, private device: string, private changed: () => void, private arrived: () => void) {
    for (const message of this.stored()) {
      if (message.account !== account) localStorage.removeItem(keyOf(message));
      // The server would not recognise a repetition from another device. The person decides.
      else if (message.device !== device) this.store({ ...message, state: "refused" });
    }
  }

  /** After a start of the server only its history says what has arrived. */
  follow(run: string): void {
    if (run !== this.run) this.sent = [];
    this.run = run;
  }

  /** The messages to a contact that the history may not contain yet, the oldest first. */
  to(person: Contact): Pending[] {
    return [...this.sent, ...this.stored()].filter(({ to, account }) => to === person.id && account === this.account);
  }

  /** What the history contains has arrived, whatever became of the answer, and is no longer kept here. */
  settle(person: Contact, history: Event[], run: string): void {
    if (run !== this.run) return;
    const last = history.at(-1)?.seq ?? 0;
    this.sent = this.sent.filter(({ to, seq }) => to !== person.id || seq! > last);
    for (const message of this.to(person)) {
      if (history.some((event) => isSame(event, message))) localStorage.removeItem(keyOf(message));
    }
  }

  write(person: Contact, text: string): void {
    this.store({
      id: random(16), to: person.id, group: person.members !== undefined, version: 1, payload: JSON.stringify({ text }), at: Date.now(),
      account: this.account, device: this.device, state: "pending",
    });
    this.changed();
    void this.flush();
  }

  discard(message: Pending): void {
    localStorage.removeItem(keyOf(message));
    this.changed();
  }

  /** Sends what waits, one after another, and tries again until everything is through. */
  async flush(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    clearTimeout(this.timer);
    let news = false;
    for (;;) {
      const message = this.stored().find(({ state, device }) => state === "pending" && device === this.device);
      if (!message) {
        this.stuck = false;
        break;
      }
      const { run } = this;
      const answer = await this.send(message);
      if (run !== this.run) continue; // this one may not know the message
      if (answer === "unreachable" && !localStorage.getItem(keyOf(message))) continue; // the history had it already
      this.stuck = answer === "unreachable";
      if (answer === "unreachable") {
        this.timer = window.setTimeout(() => this.flush(), 5000);
        break;
      }
      if (answer === "signed-out") {
        news = true; // the window has to notice
        break;
      }
      if (answer === "refused") {
        // Unless somebody deleted it meanwhile, or signed in here instead.
        if (localStorage.getItem(keyOf(message))) this.store({ ...message, state: "refused" });
      } else {
        localStorage.removeItem(keyOf(message));
        this.sent.push({ ...message, at: answer.at, seq: answer.seq, state: "sent" });
        news = true;
      }
      this.changed();
    }
    this.busy = false;
    this.changed();
    if (news) this.arrived();
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  private async send(message: Pending, again = true): Promise<Event | Failure> {
    const { id, to, group, version, payload } = message;
    // The first message to a person starts the conversation.
    const direct = group ? { room: to } : await ask<{ room: string }>(this.device, "/api/direct", { account: to });
    if (typeof direct === "string") return direct;
    const answer = await ask<Event>(this.device, `/api/rooms/${direct.room}/events`, { id, version, payload });
    // Between the two requests a restored server can have started that does not know this conversation.
    return answer === "refused" && again && !group ? this.send(message, false) : answer;
  }

  private store(message: Pending): void {
    localStorage.setItem(keyOf(message), JSON.stringify(message));
  }

  private stored(): Pending[] {
    return Object.keys(localStorage).filter((key) => prefixes.some((prefix) => key.startsWith(prefix)))
      .map((key) => JSON.parse(localStorage.getItem(key)!) as Pending)
      .sort((a, b) => a.at - b.at);
  }
}
