/** Where a hand is on a shared screen, from 0 to 1 of the picture. */
export interface Cursor {
  /** The ID of a person in the call, or "me". */
  who: string;
  x: number;
  y: number;
  /** When it came to this place. */
  since: number;
  /** The line that it draws or has just drawn, until it does something else. */
  stroke?: Stroke;
}

/** A line that somebody draws on it. done: the hand is up, and the line fades. */
export interface Stroke {
  id: string;
  who: string;
  points: [number, number][];
  done: boolean;
}

/** The place of a hand; without x and y it has gone. */
type Move = { x?: number; y?: number };
/** A part of a line, and the hand is at its end. at: how many of its points came before. */
type Draw = { stroke: number; at: number; points: [number, number][]; end?: boolean };
/** n grows with every message of a page. Some get lost or come after a newer one. */
type Message = { show: string; n: number } & (Move | Draw);
type Timer = ReturnType<typeof setTimeout>;

/** How long a hand that rests, and a finished line, can be seen. The styles know the second one too. */
const rests = 4000;
const fades = 4000;
/** So long the presenter's small window stays with a hand that rests, when another one moves. */
const keeps = 750;
/** How often a page tells the others about its hand. */
const every = 50;
/** A longer line goes on as another one. No page needs more lines at once than this. */
const longest = 2000;
const most = 100;

/**
 * The hands of the people on the screen that is shown now, and what they draw there. Nothing of it stays: a hand that rests and a
 * finished line disappear by themselves. It changes many times a second, so it has its own listeners and is no part of CallView.
 */
export class Board {
  readonly cursors = new Map<string, Cursor>();
  strokes: Stroke[] = [];
  /** Whom the presenter's small window follows. Two hands at once must not pull it to and fro. */
  lead: string | undefined;
  #show: string | undefined;
  #listeners = new Set<() => void>();
  #numbers = new Map<string, number>();
  #timers = new Map<string, Timer>();

  // What my own hand does, and what of it the others do not know yet.
  #n = 0;
  #seen = false;
  #mine: { x: number; y: number } | undefined;
  #sending: Timer | undefined;
  #resting: Timer | undefined;
  #line: { stroke: number; at: number; points: [number, number][] } | undefined;

  constructor(private readonly send: (message: Message, reliable: boolean) => void) {}

  listen(changed: () => void): () => void {
    this.#listeners.add(changed);
    return () => void this.#listeners.delete(changed);
  }

  /** Another screen is shown, or none. */
  on(show: string | undefined): void {
    if (show === this.#show) return;
    // The picture may only be lost for a moment, and only here.
    this.lift();
    this.leave();
    this.#show = show;
    for (const timer of this.#timers.values()) clearTimeout(timer);
    clearTimeout(this.#sending);
    clearTimeout(this.#resting);
    this.#timers.clear();
    this.#numbers.clear();
    this.cursors.clear();
    this.strokes = [];
    this.#sending = undefined;
    this.#changed();
  }

  /** My mouse is over the picture. The others see it; I have my own cursor. */
  move(x: number, y: number): void {
    this.#mine = { x, y };
    this.#soon();
    // The last one must arrive.
    clearTimeout(this.#resting);
    this.#resting = setTimeout(() => this.#mine && this.#tell(this.#mine, true), 2 * every);
  }

  /** My finger showed a place. It leaves no cursor, so I see the same as the others. */
  tap(x: number, y: number): void {
    this.#tell({ x, y }, true);
    this.#place("me", x, y);
    this.#changed();
  }

  leave(): void {
    this.#mine = undefined;
    if (this.#seen) this.#tell({}, true);
    this.#seen = false;
  }

  /** My hand draws from here to there. The first point begins a line. */
  draw(x: number, y: number): void {
    if (this.#line && this.#line.at + this.#line.points.length >= longest) this.lift();
    if (!this.#line) {
      this.#line = { stroke: this.#next(), at: 0, points: [] };
      this.#mine = undefined; // the line itself says where the hand is
      this.cursors.delete("me");
    }
    const { stroke, at, points } = this.#line;
    points.push([x, y]);
    this.#extend("me", { stroke, at: at + points.length - 1, points: [[x, y]] });
    this.#changed();
    this.#soon();
  }

  lift(): void {
    if (!this.#line) return;
    const { stroke, at, points } = this.#line;
    this.#extend("me", { stroke, at: at + points.length, points: [], end: true });
    this.#changed();
    this.#tellLine(true);
    this.#line = undefined;
  }

  /** What the page of somebody else sent. */
  receive(who: string, data: unknown): void {
    const message = read(data);
    if (!message || message.show !== this.#show) return;
    // What comes late can still complete a line, but the hand is somewhere else already.
    const newest = message.n > (this.#numbers.get(who) ?? 0);
    if (newest) this.#numbers.set(who, message.n);
    if ("stroke" in message) this.#extend(who, message, newest);
    else if (!newest) return;
    else if (message.x === undefined || message.y === undefined) this.cursors.delete(who);
    else this.#place(who, message.x, message.y);
    this.#changed();
  }

  #soon(): void {
    this.#sending ??= setTimeout(() => {
      this.#sending = undefined;
      if (this.#line) this.#tellLine();
      else if (this.#mine) this.#tell(this.#mine, false);
    }, every);
  }

  #next(): number {
    return (this.#n = Math.max(this.#n + 1, Date.now()));
  }

  #tell(place: { x?: number; y?: number }, reliable: boolean): void {
    if (this.#show === undefined) return;
    this.#seen = true;
    this.send({ show: this.#show, n: this.#next(), ...place }, reliable);
  }

  #tellLine(end = false): void {
    const line = this.#line;
    if (!line || this.#show === undefined) return;
    this.#seen = true;
    this.send({ show: this.#show, n: this.#next(), ...line, ...(end && { end }) }, true);
    line.at += line.points.length;
    line.points = [];
  }

  #place(who: string, x: number, y: number, stroke?: Stroke): void {
    const before = this.cursors.get(who);
    const same = before?.x === x && before.y === y && before.stroke === stroke;
    this.cursors.set(who, { who, x, y, stroke, since: same ? before.since : Date.now() });
    this.#after(who, rests, () => this.cursors.delete(who));
  }

  /** newest: nothing that this hand did later is known. */
  #extend(who: string, { stroke: number, at, points, end }: Draw, newest = false): void {
    const id = `${who} ${number}`;
    let stroke = this.strokes.find((other) => other.id === id);
    if (!stroke && at === 0 && points.length && this.strokes.length < most) {
      this.strokes.push(stroke = { id, who, points: [], done: false });
    }
    // Its beginning is missing: this page came later, or the line belongs to the time before a lost connection.
    if (!stroke || stroke.done || stroke.points.length !== at) return;
    stroke.points.push(...points);
    const last = points.at(-1);
    if (last && newest) this.#place(who, ...last, stroke);
    const finish = () => {
      stroke.done = true;
      this.#after(id, fades, () => (this.strokes = this.strokes.filter((other) => other !== stroke)));
    };
    if (end) finish();
    // Whoever draws may be gone.
    else if (who !== "me") this.#after(id, 20_000, finish);
  }

  /** The hand that does something keeps the view until it has rested for a moment. Then the last one that moved gets it. */
  #choose(): void {
    const all = [...this.cursors.values()];
    const draws = ({ stroke }: Cursor) => stroke !== undefined && !stroke.done;
    const lead = all.find(({ who }) => who === this.lead);
    if (lead && draws(lead)) return;
    const next = all.find(draws) ?? all.sort((a, b) => b.since - a.since)[0];
    const time = lead && !(next && draws(next)) ? lead.since + keeps - Date.now() : 0;
    if (time <= 0) this.lead = next?.who;
    else if (next !== lead) this.#after("lead", time, () => {});
  }

  /** Does something later, instead of what was planned under this name. */
  #after(name: string, time: number, act: () => void): void {
    clearTimeout(this.#timers.get(name));
    this.#timers.set(name, setTimeout(() => {
      this.#timers.delete(name);
      act();
      this.#changed();
    }, time));
  }

  #changed(): void {
    this.#choose();
    for (const changed of this.#listeners) changed();
  }
}

function read(data: unknown): Message | undefined {
  const inside = (n: unknown): n is number => typeof n === "number" && n >= 0 && n <= 1;
  const whole = (n: unknown): n is number => Number.isSafeInteger(n) && n as number >= 0;
  if (typeof data !== "object" || data === null) return;
  const { show, n, x, y, stroke, at, points, end } = data as Record<string, unknown>;
  if (typeof show !== "string" || !whole(n)) return;
  if (stroke === undefined) {
    if (x === undefined && y === undefined) return { show, n };
    return inside(x) && inside(y) ? { show, n, x, y } : undefined;
  }
  if (!whole(stroke) || !whole(at) || !Array.isArray(points) || at + points.length > longest) return;
  if (!points.every((point) => Array.isArray(point) && point.length === 2 && point.every(inside))) return;
  return { show, n, stroke, at, points, end: end === true };
}
