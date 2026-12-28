import { Call } from "./call";
import { page, type Home, type Ring } from "./household";
import { ask } from "./messages";

export type Problem = "microphone" | "network" | "elsewhere";

/** The server stops the ringing after 30 seconds. A window that does not hear of it has lost the connection. */
const longestRing = 35_000;

interface Held {
  /** The other account. */
  person: string;
  /** Unknown until the server answered. */
  id?: string;
  /** The window that held the call when this one was asked to take it over. */
  from?: string;
  /** What the server said before this moment does not know that this window holds the call. */
  known: number;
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
  /** Why the last call ended, until the person has read it. */
  problem: { person: string; problem: Problem } | undefined;
  /** Calls that ended here, and when the server knew it. What it said before still shows them. */
  private over = new Map<string, number>();
  /** A call that rings here, and one that did so for longer than any call does. */
  private ringing: { id: string; timer: number } | undefined;
  private expired: string | undefined;
  private silence: number | undefined;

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
    const ring = await ask<Ring | null>(this.device, "/api/calls", { account: person, page });
    if (this.held !== held) {
      if (ring !== null && typeof ring === "object") void this.end(ring);
      return;
    }
    if (ring === null) return this.drop(); // busy, the conversation says so
    if (typeof ring === "string") return this.fail(held, ring === "refused" ? "elsewhere" : "network");
    held.id = ring.id;
    this.confirm(held);
    if (ring.answered) return this.join(held);
    this.wait(held);
  }

  async answer(ring: Ring): Promise<void> {
    if (this.busy()) return;
    const held = this.hold(ring.person, ring.id);
    // At once: the browser's question about the microphone can outlast the ringing.
    const answer = await ask(this.device, `/api/calls/${ring.id}/answer`, { page });
    if (this.held !== held) return;
    if (answer === "refused") return this.drop(); // too late, or another device was faster
    if (typeof answer === "string") return this.fail(held, "network");
    this.confirm(held);
    return this.join(held);
  }

  /** Brings the call into this window. */
  async take(ring: Ring): Promise<void> {
    if (this.busy()) return;
    return this.join(this.hold(ring.person, ring.id, ring.page));
  }

  /** Compares the call in this window with what the server says now. */
  follow({ call, asked }: Home): void {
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
    const { held } = this;
    if (call && call.id === held?.id) {
      const { show, presenter, person } = call;
      held.call.follow(show, !presenter ? undefined : presenter === person ? "other" : "me");
    }
    // The server gave this window a call, but the answer got lost, and perhaps the person hung up before.
    if (!held && call?.page === page && asked >= (this.over.get(call.id) ?? 0)) return void this.end(call);
    if (!held || asked < held.known) return;
    if (call?.id !== held.id || call!.page !== page) this.drop(); // over, or in another window
    else if (call!.answered) void this.join(held);
  }

  /** Whether the server answers. Without it a person cannot learn that somebody else shows a screen now. */
  hears(server: boolean): void {
    if (server) {
      clearTimeout(this.silence);
      this.silence = undefined;
    } else this.silence ??= window.setTimeout(() => this.held?.call.stopScreen(), 30_000);
  }

  hangUp(): void {
    const { held } = this;
    this.drop();
    // Without an ID the server may know the call all the same, and then follow() ends it.
    void (held?.id ? this.end({ id: held.id, page: held.from }) : this.refresh());
  }

  /**
   * If another window took the call meanwhile, it goes on and is shown again. failed: this one could not take it, and
   * the window that held it before keeps it, if it is still there.
   */
  async end({ id, page: from }: Pick<Ring, "id" | "page">, failed = false): Promise<void> {
    this.over.set(id, Infinity);
    this.changed();
    // Until the server knows it, the other person waits. To end a call twice does no harm.
    let pause = 1000;
    while (await ask(this.device, `/api/calls/${id}/end`, { page, from, failed }) === "unreachable") {
      await new Promise((resolve) => setTimeout(resolve, pause));
      pause = Math.min(2 * pause, 8000);
    }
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

  private busy = () => this.held !== undefined;

  private hold(person: string, id?: string, from?: string): Held {
    const call = new Call(this.changed, (elsewhere) => {
      if (elsewhere) void this.displaced(held);
      else this.fail(held, "network");
    }, {
      take: async (to, from) => {
        const answer = await ask(this.device, `/api/calls/${held.id}/show`, { page, from, to });
        void this.refresh();
        return typeof answer !== "string" ? "mine" : answer === "refused" ? "taken" : "unknown";
      },
      giveBack: (from) => void ask(this.device, `/api/calls/${held.id}/show`, { page, from }),
    });
    const held: Held = { person, id, from, known: Infinity, microphone: call.prepare(), muted: false, joining: false, deadline: 0, call };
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
    if (access === "refused") return this.drop(); // over meanwhile, or in another window
    if (typeof access === "string") return this.fail(held, "network");
    held.from = undefined;
    if (held.known === Infinity) this.confirm(held);
    if (!access.grant) { // it still rings
      held.joining = false;
      return this.wait(held);
    }
    if (!(await held.call.join(access.grant))) return this.fail(held, "network");
    // The way in can have taken long. Nobody may hear a window that lost the call meanwhile.
    const still = await this.access(held);
    if (this.held !== held) return;
    if (still === "refused") return this.drop();
    if (typeof still === "string" || !(await held.call.speak(held.muted))) this.fail(held, "network");
  }

  private access = ({ id, from }: Held) =>
    ask<{ grant?: string }>(this.device, `/api/calls/${id}/join`, { page, from });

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
    if (access === "refused") return this.drop();
    if (typeof access === "string") return this.fail(held, "network");
    const again = this.hold(held.person, held.id);
    again.muted = view.phase === "live" ? view.muted : held.muted;
    return this.join(again);
  }

  /** From now on the home has to show the call in this window. */
  private confirm(held: Held): void {
    held.known = performance.now();
    void this.refresh();
  }

  private wait(held: Held): void {
    held.call.ring();
    held.deadline = window.setTimeout(() => this.fail(held, "network"), longestRing);
  }

  /** A call that does not work ends for both, so nobody waits for nothing. */
  private fail(held: Held, problem: Problem): void {
    if (this.held !== held) return;
    this.drop();
    this.problem = { person: held.person, problem };
    this.changed();
    void (held.id ? this.end({ id: held.id }, true) : this.refresh());
  }

  private drop(): void {
    this.stop();
    this.changed();
  }
}
