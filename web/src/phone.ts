import { Call } from "./call";
import { page, type Home, type Ring } from "./household";
import { ask } from "./messages";

export type Problem = "microphone" | "network" | "elsewhere";

interface Held {
  /** The other account. */
  person: string;
  /** Unknown until the server answered. */
  id?: string;
  /** What the server said before this moment does not know that this window holds the call. */
  known: number;
  microphone: Promise<boolean>;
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
  /** Calls that ended here. The home may still show them for a moment. */
  private over = new Set<string>();

  constructor(private device: string, private changed: () => void, private refresh: () => Promise<void>) {}

  /** A call that rings for this person, or that another window holds. */
  other({ call }: Home): Ring | undefined {
    return call && !this.held && !this.over.has(call.id) ? call : undefined;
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
      if (ring !== null && typeof ring === "object") void this.end(ring.id);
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
    return this.join(this.hold(ring.person, ring.id));
  }

  /** Compares the call in this window with what the server says now. */
  follow({ call, asked }: Home): void {
    const { held } = this;
    if (!held || asked < held.known) return;
    if (call?.id !== held.id || call!.page !== page) this.drop(); // over, or in another window
    else if (call!.answered) void this.join(held);
  }

  hangUp(): void {
    const id = this.held?.id;
    this.drop();
    if (id) void this.end(id);
  }

  /** With a page it goes on if another open window holds it, and is shown again. */
  async end(id: string, page?: string): Promise<void> {
    this.over.add(id);
    this.changed();
    // If that fails, the call is shown again, and with it the button to end it.
    if (await ask(this.device, `/api/calls/${id}/end`, { page }) === "unreachable") this.over.delete(id);
    await this.refresh();
    if (!page) return;
    this.over.delete(id);
    this.changed();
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

  private hold(person: string, id?: string): Held {
    const call = new Call(this.changed, (elsewhere) => {
      if (elsewhere) this.drop();
      else this.fail(held, "network");
    });
    const held: Held = { person, id, known: Infinity, microphone: call.prepare(), joining: false, deadline: 0, call };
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
    const access = await ask<{ grant?: string }>(this.device, `/api/calls/${held.id}/join`, { page });
    if (this.held !== held) return;
    if (access === "refused") return this.drop(); // over meanwhile
    if (typeof access === "string") return this.fail(held, "network");
    if (held.known === Infinity) this.confirm(held);
    if (!access.grant) { // it still rings
      held.joining = false;
      return this.wait(held);
    }
    if (!(await held.call.join(access.grant))) this.fail(held, "network");
  }

  /** From now on the home has to show the call in this window. */
  private confirm(held: Held): void {
    held.known = performance.now();
    void this.refresh();
  }

  /** The server stops the ringing after 30 seconds. Whoever does not hear of it has lost the connection. */
  private wait(held: Held): void {
    held.call.ring();
    held.deadline = window.setTimeout(() => this.fail(held, "network"), 35_000);
  }

  /** A call that does not work ends for both, so nobody waits for nothing. */
  private fail(held: Held, problem: Problem): void {
    if (this.held !== held) return;
    this.drop();
    this.problem = { person: held.person, problem };
    this.changed();
    void (held.id ? this.end(held.id, page) : this.refresh());
  }

  private drop(): void {
    this.stop();
    this.changed();
  }
}
