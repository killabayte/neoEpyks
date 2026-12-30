import { Call } from "./call";
import { page, patience, type Contact, type Home, type Ring } from "./household";
import { decided } from "./alerts";
import { ask } from "./messages";

/** "network": the call broke. "media": it never connected. "server": neod does not answer. */
export type Problem = "microphone" | "network" | "media" | "server" | "elsewhere";

/** The server stops the ringing after 30 seconds. A window that does not hear of it soon after has lost the connection. */
const longestRing = 30_000;
const grace = 5000;

interface Held {
  /** The other account, or the group. */
  contact: string;
  /** Counts what this window tries. The server ignores what an earlier attempt still says after a later one began. */
  attempt: number;
  /** The call that this window did not hold when the person pressed the button. */
  beside: string | undefined;
  /** The call that this window wants or has. Unknown while a new one begins. */
  id?: string;
  /** The place of the window that held the call when this one was asked to take it over. */
  from?: string;
  /** The call runs already, and its person is not in it yet. */
  joins: boolean;
  /** The place that the server named when it let this window in, together with who else was there. */
  place?: string;
  /** What the server said last about this call. */
  ring?: Ring;
  since: number;
  /** What the server said before this moment does not know that this window holds the call. Infinity: it does not yet. */
  known: number;
  /** And what it said before this one can name a screen that this window has replaced. */
  turn: number;
  /** Somebody answered, so its end without a hang-up has to be explained. */
  answered: boolean;
  microphone: Promise<boolean>;
  muted: boolean;
  joining: boolean;
  /** Runs while it rings. */
  deadline: number;
  call: Call;
}

/**
 * The calls of this window. The server says who rings and who answered, and the home shows it. This window only holds
 * the call whose button was pressed here, so a second tab or a reloaded page does not join by itself.
 */
export class Phone {
  held: Held | undefined;
  /** After a press on a notification: it still rings, and the microphone opens. */
  private pick: { call?: Call } | undefined;
  /** Why the last attempt failed and when, until the person has read it or there is another call. */
  problem: { contact: string; problem: Problem; beside: string | undefined; since: number } | undefined;
  /** Calls that ended here, and when the server knew it. What it said before still shows them. */
  private over = new Map<string, number>();
  /** When this window gave up waiting for a word about its answer. An older home is no reason to ring again. */
  private lost = 0;
  /** The last call of this window did not work. Otherwise its person hung up. */
  private failed = false;
  private attempts = 0;
  private me = "";
  /** The call of this person in the last home. */
  private seen: Ring | null = null;
  /** The call that rings here now, or that another window holds. */
  private beside: string | undefined;
  /** A call that rings here, and one that did so for longer than any call does. */
  private ringing: { id: string; timer: number } | undefined;
  private expired: string | undefined;
  /** Since when there is something new, when this window last asked for it, and when it was last sure of what it knows. */
  private news = 0;
  private asked = 0;
  private sure = 0;
  private doubt: number | undefined;

  constructor(private device: string, private changed: () => void, private refresh: () => Promise<void>) {}

  /** A call that rings for this person, or that another window holds. */
  other({ call, asked }: Home): Ring | undefined {
    if (!call || this.held || call.page === page || asked < Math.max(this.lost, this.over.get(call.id) ?? 0)) return undefined;
    return call.rings && call.id === this.expired ? undefined : call;
  }

  /**
   * The three that follow must run in a click handler. In a group that is in a call already this comes in, and with the
   * ID of that call it never begins another one.
   */
  async dial({ id, members }: Pick<Contact, "id" | "members">, call?: string): Promise<void> {
    if (this.busy()) return;
    const held = this.hold(id, call);
    held.joins = call !== undefined;
    // Nobody rings who cannot be heard.
    if (!(await held.microphone)) return this.fail(held, "microphone");
    if (this.held !== held) return;
    const whom = members ? { room: id, call } : { account: id };
    const ring = await ask<Ring | null>(this.device, "/api/calls", { ...whom, page, attempt: held.attempt });
    if (this.held !== held) {
      if (ring !== null && typeof ring === "object") void this.end(ring, false, held.attempt); // also if it was over meanwhile
      return;
    }
    if (ring === null) return this.drop(); // busy or over, the conversation says so
    if (typeof ring === "string") return this.fail(held, ring === "refused" ? "elsewhere" : "server");
    // A home can be faster than this answer. If it knows of this place, it knows more.
    const now = this.seen?.place === ring.place ? this.seen! : ring;
    held.id = now.id;
    held.place = now.place;
    held.answered = now.answered;
    this.inform(held, now);
    this.confirm(held);
    if (now.answered) return this.join(held);
    this.wait(held);
  }

  async answer(ring: Ring): Promise<void> {
    if (this.busy()) return;
    // At once: the browser's question about the microphone can outlast the ringing.
    return this.claim(this.hold(ring.contact, ring.id), ring, (held) => this.fail(held, "server"));
  }

  /**
   * After a press on the notification of a call. Here the microphone comes first, and it keeps ringing until that is ready. If
   * the browser would ask, or it does not work, the person still has the green button, and their other devices the call. The
   * press counts until a moment of Date.now().
   */
  async pickUp(ring: Ring, until: number): Promise<void> {
    this.forgo();
    const pick: { call?: Call } = this.pick = {};
    document.addEventListener("visibilitychange", this.away);
    // Meanwhile it can stop, and the person can press a button here.
    const rings = () => !this.busy() && !document.hidden && Date.now() < until && this.seen?.id === ring.id && this.seen.rings
      && !this.over.has(ring.id);
    const allowed = await microphoneAllowed();
    if (this.pick !== pick) return;
    if (!allowed || !rings()) return this.forgo();
    const held = this.attempt(ring.contact, ring.id);
    pick.call = held.call;
    const ready = await held.microphone;
    if (this.pick !== pick) return;
    if (!ready || !rings()) return this.forgo();
    pick.call = undefined; // from now on it is a call like others
    this.forgo();
    this.begin(held);
    // Without an answer the next home says whether this window has the call. If not, it still rings everywhere. But without a
    // home nobody knows, and the microphone does not stay open for that: 15 seconds for the answer, and as many for a home.
    return this.claim(held, ring, (held) => {
      held.deadline = window.setTimeout(() => {
        this.failed = true;
        this.lost = performance.now();
        this.explain(held, "server");
      }, patience);
      this.confirm(held);
    });
  }

  private forgo(): void {
    document.removeEventListener("visibilitychange", this.away);
    this.pick?.call?.leave();
    this.pick = undefined;
  }

  /** Whoever goes away takes the press back, also if they return at once. */
  private away = () => {
    if (document.hidden) this.forgo();
  };

  private async claim(held: Held, ring: Ring, unreachable: (held: Held) => void): Promise<void> {
    this.inform(held, ring);
    decided(ring.id);
    const answer = await ask(this.device, `/api/calls/${ring.id}/answer`, { page, attempt: held.attempt });
    if (this.held !== held) return;
    if (answer === "refused") return this.drop(); // too late, or another device was faster
    if (typeof answer === "string") return unreachable(held);
    held.answered = true;
    this.confirm(held);
    return this.join(held);
  }

  /** Brings the call into this window. */
  async take(ring: Ring): Promise<void> {
    if (this.busy()) return;
    const held = this.hold(ring.contact, ring.id, ring.place);
    this.inform(held, ring);
    return this.join(held);
  }

  /** Compares the call in this window with what the server says now. */
  follow({ me, people, call, lastCall, asked }: Home): void {
    this.me = me.id;
    this.seen = call;
    const rings = call?.rings ? call.id : undefined;
    if (rings !== this.ringing?.id) {
      clearTimeout(this.ringing?.timer);
      this.ringing = rings === undefined ? undefined : {
        id: rings,
        timer: window.setTimeout(() => {
          this.expired = rings;
          this.changed();
        }, (call!.left ?? 0) + grace),
      };
    }
    this.beside = call && call.page !== page ? call.id : undefined;
    // A new call matters more than the reason why the last one ended. An older home can still show that last one as new.
    const { problem, beside } = this;
    if (problem && beside && beside !== problem.beside && asked >= problem.since) this.read();
    const { held } = this;
    if (asked >= (held?.turn ?? 0)) {
      this.asked = asked;
      this.trust(asked);
      // A home from before this window came in knows less than the word that let it in.
      const old = held?.place !== undefined && held.place !== call?.place && asked < held.known;
      if (call && call.id === held?.id && !old) this.inform(held, call);
    }
    // The server gave this window a call, but the answer got lost, and perhaps the person hung up before.
    if (!held && call?.page === page && asked >= (this.over.get(call.id) ?? 0)) return void this.end(call, this.failed);
    // The person still thinks about the microphone, or the request is on its way. Meanwhile what they pressed the button for
    // can be gone: the call that runs, or the place in it that this window wants to take over.
    if (held?.id && held.known === Infinity && asked >= held.since) {
      const mine = call?.id === held.id && (call!.page === page || call!.place === held.from);
      const runs = held.joins && !call && people.some((contact) => contact.members && contact.call?.id === held.id);
      if (!mine && !runs) return this.drop();
    }
    if (!held) return;
    if (asked < held.known) {
      // Too old to say whether this window has the place. But the server has confirmed that, and an answer stays an answer.
      // In a group somebody else can have answered, while it rings here.
      if (held.known === Infinity || call?.id !== held.id || !call!.answered || call!.rings) return;
      held.answered = true;
      return void this.join(held);
    }
    if (call?.id === held.id && call!.page === page) {
      if (!call!.answered) return;
      held.answered = true;
      return void this.join(held);
    }
    // Without a call the server either knows how this one ended, or it was started anew and forgot it.
    const broke = !call && (lastCall?.id === held.id ? lastCall!.interrupted && lastCall!.page === page : held.answered);
    if (broke) this.explain(held, "network", asked);
    else this.drop(); // it is over, another window took it, or there is a new call
  }

  /** Tells the call which screen is shown, and in a group who is in it. */
  private inform(held: Held, ring: Ring): void {
    held.ring = ring;
    const { show, presenter, people } = ring;
    held.call.follow(show, presenter !== this.me ? presenter : ring.page === page ? "me" : undefined,
      people?.filter(({ id }) => id !== this.me));
  }

  /** A word of the server. "alive" also says that nothing changed, unless this window still has to ask what did. */
  hears(word: string): void {
    if (word === "changed") this.news = performance.now();
    else if (this.asked >= this.news) this.trust(performance.now());
  }

  /** What this window knew at this moment was true. If that is long ago, somebody else may show a screen by now. */
  private trust(moment: number): void {
    if (moment < this.sure) return;
    this.sure = moment;
    clearTimeout(this.doubt);
    this.doubt = window.setTimeout(() => this.held?.call.stopScreen(), moment + 30_000 - performance.now());
  }

  hangUp(): void {
    const { held } = this;
    this.failed = false;
    this.drop();
    // Without an ID the server may know the call all the same, and then follow() ends it.
    void (held?.id ? this.end({ id: held.id, place: held.from }, false, held.attempt) : this.refresh());
  }

  /**
   * If another window took the call meanwhile, it goes on and is shown again. failed: this one could not take it, and
   * the window that held it before keeps it, if it is still there.
   */
  async end({ id, place: from }: Pick<Ring, "id" | "place">, failed = false, attempt = this.attempts): Promise<void> {
    this.over.set(id, Infinity);
    decided(id);
    this.changed();
    // Until the server knows it, the other person waits. To end a call twice does no harm.
    await this.insist(`/api/calls/${id}/end`, { page, from, failed, attempt });
    this.over.set(id, performance.now());
    await this.refresh();
  }

  read(): void {
    this.problem = undefined;
    this.changed();
  }

  stop(): void {
    this.forgo();
    clearTimeout(this.held?.deadline);
    this.held?.call.leave();
    this.held = undefined;
  }

  /** Asks again and again until there is an answer, or nobody needs it any more. */
  private async insist(path: string, body: unknown, needed = () => true): Promise<void> {
    let pause = 1000;
    // People hang up and close the page at once.
    while (needed() && await ask(this.device, path, body, true) === "unreachable") {
      await new Promise((resolve) => setTimeout(resolve, pause));
      pause = Math.min(2 * pause, 8000);
    }
  }

  private busy = () => this.held !== undefined;

  private hold(contact: string, id?: string, from?: string): Held {
    return this.begin(this.attempt(contact, id, from));
  }

  /** From now on this window is busy with it. */
  private begin(held: Held): Held {
    this.held = held;
    this.problem = undefined;
    this.changed();
    return held;
  }

  private attempt(contact: string, id?: string, from?: string): Held {
    const call = new Call(this.changed, (elsewhere) => {
      if (elsewhere) void this.displaced(held);
      else this.fail(held, "network");
    }, {
      take: async (to, from) => {
        const asked = performance.now();
        const answer = await ask(this.device, `/api/calls/${held.id}/show`, { page, from, to, attempt: held.attempt });
        // Unless a home was faster: that one knows at least as much as this answer.
        if (typeof answer !== "string" && call.latest === from) {
          held.turn = this.news = performance.now();
          this.trust(asked);
        }
        void this.refresh();
        return typeof answer !== "string" ? "mine" : answer === "refused" ? "taken" : "unknown";
      },
      giveBack: (from) => void this.insist(`/api/calls/${held.id}/show`, { page, from, attempt: held.attempt }, () => this.held === held),
    });
    const held: Held = { contact, attempt: ++this.attempts, beside: this.beside, id, from, joins: false, since: performance.now(), known: Infinity, turn: 0, answered: false, microphone: call.prepare(), muted: false, joining: false, deadline: 0, call };
    return held;
  }

  private async join(held: Held): Promise<void> {
    if (held.joining) return;
    held.joining = true;
    if (!(await held.microphone)) return this.fail(held, "microphone");
    if (this.held !== held) return;
    clearTimeout(held.deadline);
    const access = await this.access(held);
    if (this.held !== held) return;
    if (access === "refused") return this.refused(held);
    if (typeof access === "string") return this.fail(held, "server");
    held.from = undefined;
    // A home can have been faster here as well, and nobody takes back that they answered.
    held.answered ||= access.grant !== undefined || this.seen?.id === held.id && this.seen!.answered;
    if (held.known === Infinity) this.confirm(held);
    if (!access.grant) { // it rang when the server wrote this
      held.joining = false;
      return held.answered ? this.join(held) : this.wait(held);
    }
    const joined = await held.call.join(access.grant);
    if (this.held !== held || joined === "stopped") return;
    // The way in can have taken long. A window that lost the call meanwhile does not get in, and nobody may hear it.
    const still = await this.access(held);
    if (this.held !== held) return;
    if (still === "refused") return this.refused(held);
    if (joined !== "joined") return this.fail(held, joined === "media" ? "media" : "network");
    if (typeof still === "string") return this.fail(held, "server");
    if (!(await held.call.speak(held.muted))) this.fail(held, "network");
  }

  private access = ({ id, from, attempt }: Held) =>
    ask<{ grant?: string }>(this.device, `/api/calls/${id}/join`, { page, from, attempt });

  /** The call is over or in another window. If this one held it, the next home says which of the two. */
  private refused(held: Held): void {
    if (held.known === Infinity) return this.drop();
    held.call.leave();
    clearTimeout(held.deadline); // two requests can be refused
    held.deadline = window.setTimeout(() => this.held === held && this.explain(held, "server"), patience);
    void this.refresh();
  }

  /**
   * LiveKit keeps the window of a browser that came in last. That can be one that lost the call meanwhile, so the
   * server decides whether this one comes in again. From the call of a group the server itself throws a window out.
   */
  private async displaced(held: Held): Promise<void> {
    if (this.held !== held) return;
    const { view } = held.call;
    held.call.leave();
    held.from = undefined;
    const access = await this.access(held);
    if (this.held !== held) return;
    if (access === "refused") return this.refused(held);
    if (typeof access === "string") return this.fail(held, "server");
    const again = this.hold(held.contact, held.id);
    if (held.ring) this.inform(again, held.ring);
    again.place = held.place;
    again.muted = view.phase === "live" ? view.muted : held.muted;
    again.answered = true;
    this.confirm(again);
    return this.join(again);
  }

  /** From now on the home has to show the call in this window. */
  private confirm(held: Held): void {
    held.known = performance.now();
    void this.refresh();
  }

  private wait(held: Held): void {
    held.call.ring();
    held.deadline = window.setTimeout(() => this.fail(held, "server"), longestRing + grace);
  }

  /** Whoever cannot be in the call leaves it, so nobody waits for nothing. */
  private fail(held: Held, problem: Problem): void {
    if (this.held !== held) return;
    this.failed = true;
    this.explain(held, problem);
    void (held.id ? this.end({ id: held.id, place: held.from }, true, held.attempt) : this.refresh());
  }

  private explain({ contact, beside }: Held, problem: Problem, since = performance.now()): void {
    this.drop();
    this.problem = { contact, problem, beside, since };
    this.changed();
  }

  private drop(): void {
    this.stop();
    this.changed();
  }
}

/** Whether the browser opens the microphone without a question. Not every one tells. */
const microphoneAllowed = () =>
  navigator.permissions.query({ name: "microphone" }).then(({ state }) => state === "granted", () => false);
