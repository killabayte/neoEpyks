import { Call } from "./call";
import { page, patience, type Home, type Ring } from "./household";
import { ask } from "./messages";

/** "network": the call broke. "media": it never connected. "server": neod does not answer. */
export type Problem = "microphone" | "network" | "media" | "server" | "elsewhere";

/** The server stops the ringing after 30 seconds. A window that does not hear of it has lost the connection. */
const longestRing = 35_000;

interface Held {
  /** The other account. */
  person: string;
  /** Counts what this window tries. The server ignores what an earlier attempt still says after a later one began. */
  attempt: number;
  /** The call that this window did not hold when the person pressed the button. */
  beside: string | undefined;
  /** Unknown until the server answered. */
  id?: string;
  /** The window that held the call when this one was asked to take it over. */
  from?: string;
  /** What the server said before this moment does not know that this window holds the call. */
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
  /** Why the last attempt failed and when, until the person has read it or there is another call. */
  problem: { person: string; problem: Problem; beside: string | undefined; since: number } | undefined;
  /** Calls that ended here, and when the server knew it. What it said before still shows them. */
  private over = new Map<string, number>();
  /** The last call of this window did not work. Otherwise its person hung up. */
  private failed = false;
  private attempts = 0;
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
    if (!call || this.held || call.page === page || asked < (this.over.get(call.id) ?? 0)) return undefined;
    return call.answered || call.id !== this.expired ? call : undefined;
  }

  /** The three that follow must run in a click handler. */
  async dial(person: string): Promise<void> {
    if (this.busy()) return;
    const held = this.hold(person);
    // Nobody rings who cannot be heard.
    if (!(await held.microphone)) return this.fail(held, "microphone");
    if (this.held !== held) return;
    const ring = await ask<Ring | null>(this.device, "/api/calls", { account: person, page, attempt: held.attempt });
    if (this.held !== held) {
      if (ring !== null && typeof ring === "object") void this.end(ring, false, held.attempt);
      return;
    }
    if (ring === null) return this.drop(); // busy, the conversation says so
    if (typeof ring === "string") return this.fail(held, ring === "refused" ? "elsewhere" : "server");
    held.id = ring.id;
    held.answered = ring.answered;
    this.confirm(held);
    if (ring.answered) return this.join(held);
    this.wait(held);
  }

  async answer(ring: Ring): Promise<void> {
    if (this.busy()) return;
    const held = this.hold(ring.person, ring.id);
    // At once: the browser's question about the microphone can outlast the ringing.
    const answer = await ask(this.device, `/api/calls/${ring.id}/answer`, { page, attempt: held.attempt });
    if (this.held !== held) return;
    if (answer === "refused") return this.drop(); // too late, or another device was faster
    if (typeof answer === "string") return this.fail(held, "server");
    held.answered = true;
    this.confirm(held);
    return this.join(held);
  }

  /** Brings the call into this window. */
  async take(ring: Ring): Promise<void> {
    if (this.busy()) return;
    return this.join(this.hold(ring.person, ring.id, ring.page));
  }

  /** Compares the call in this window with what the server says now. */
  follow({ call, lastCall, asked }: Home): void {
    const rings = call?.incoming && !call.answered ? call.id : undefined;
    if (rings !== this.ringing?.id) {
      clearTimeout(this.ringing?.timer);
      this.ringing = rings === undefined ? undefined : {
        id: rings,
        timer: window.setTimeout(() => {
          this.expired = rings;
          this.changed();
        }, longestRing),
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
      if (call && call.id === held?.id) {
        const { show, presenter, person } = call;
        held.call.follow(show, !presenter ? undefined : presenter === person ? "other" : call.page === page ? "me" : undefined);
      }
    }
    // The server gave this window a call, but the answer got lost, and perhaps the person hung up before.
    if (!held && call?.page === page && asked >= (this.over.get(call.id) ?? 0)) return void this.end(call, this.failed);
    if (!held || asked < held.known) return;
    if (call?.id === held.id && call!.page === page) {
      if (!call!.answered) return;
      held.answered = true;
      return void this.join(held);
    }
    // Without a call the server either knows how this one ended, or it was started anew and forgot it.
    const broke = !call && (lastCall?.id === held.id ? lastCall!.interrupted && lastCall!.page === page : held.answered);
    if (broke) this.explain(held, "network", asked);
    else this.drop(); // somebody hung up, another window took it, or there is a new call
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
    void (held?.id ? this.end({ id: held.id, page: held.from }, false, held.attempt) : this.refresh());
  }

  /**
   * If another window took the call meanwhile, it goes on and is shown again. failed: this one could not take it, and
   * the window that held it before keeps it, if it is still there.
   */
  async end({ id, page: from }: Pick<Ring, "id" | "page">, failed = false, attempt = this.attempts): Promise<void> {
    this.over.set(id, Infinity);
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

  private hold(person: string, id?: string, from?: string): Held {
    const call = new Call(this.changed, (elsewhere) => {
      if (elsewhere) void this.displaced(held);
      else this.fail(held, "network");
    }, {
      take: async (to, from) => {
        const asked = performance.now();
        const answer = await ask(this.device, `/api/calls/${held.id}/show`, { page, from, to });
        // Unless a home was faster: that one knows at least as much as this answer.
        if (typeof answer !== "string" && call.latest === from) {
          held.turn = this.news = performance.now();
          this.trust(asked);
        }
        void this.refresh();
        return typeof answer !== "string" ? "mine" : answer === "refused" ? "taken" : "unknown";
      },
      giveBack: (from) => void this.insist(`/api/calls/${held.id}/show`, { page, from }, () => this.held === held),
    });
    const held: Held = { person, attempt: ++this.attempts, beside: this.beside, id, from, known: Infinity, turn: 0, answered: false, microphone: call.prepare(), muted: false, joining: false, deadline: 0, call };
    this.held = held;
    this.problem = undefined;
    this.changed();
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
    held.answered ||= access.grant !== undefined;
    if (held.known === Infinity) this.confirm(held);
    if (!access.grant) { // it still rings
      held.joining = false;
      return this.wait(held);
    }
    const joined = await held.call.join(access.grant);
    if (this.held !== held || joined === "stopped") return;
    if (joined !== "joined") return this.fail(held, joined === "media" ? "media" : "network");
    // The way in can have taken long. Nobody may hear a window that lost the call meanwhile.
    const still = await this.access(held);
    if (this.held !== held) return;
    if (still === "refused") return this.refused(held);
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
   * server decides whether this one comes in again.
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
    const again = this.hold(held.person, held.id);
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
    held.deadline = window.setTimeout(() => this.fail(held, "server"), longestRing);
  }

  /** A call that does not work ends for both, so nobody waits for nothing. */
  private fail(held: Held, problem: Problem): void {
    if (this.held !== held) return;
    this.failed = true;
    this.explain(held, problem);
    void (held.id ? this.end({ id: held.id }, true, held.attempt) : this.refresh());
  }

  private explain({ person, beside }: Held, problem: Problem, since = performance.now()): void {
    this.drop();
    this.problem = { person, problem, beside, since };
    this.changed();
  }

  private drop(): void {
    this.stop();
    this.changed();
  }
}
