import { Fragment, type ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Contact, Home, Person } from "./household";
import { ask, isSame, textOf, type Event, type Outbox, type Pending } from "./messages";
import { Answer, Icon, Trio, initials, tint } from "./screens";
import { language, t } from "./texts";

const page = 100; // as the server

/** The conversation with one person or a group. */
export function Thread({ home, person, outbox, refresh, missed, call, head }: {
  home: Home;
  person: Contact;
  outbox: Outbox;
  refresh: () => Promise<void>;
  missed: { current: boolean };
  /** Calls, or comes into the call that runs. */
  call: (running?: string) => void;
  /** Stands above the conversation in a call. A group still says who reads along. */
  head?: ComponentChildren;
}) {
  const { room } = person;
  const { device, me } = home;
  const [events, setEvents] = useState<Event[]>([]); // no gaps
  const loaded = useRef(events);
  const turn = useRef(Promise.resolve());
  const [failed, setFailed] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const seen = useRef(0);

  const last = events.at(-1)?.seq ?? 0;
  const first = events[0]?.seq ?? 1;

  const show = (all: Event[]) => {
    outbox.settle(person, all, home.run);
    setEvents(loaded.current = all);
  };
  const request = async <T,>(path: string, body?: unknown) => {
    const answer = await ask<T>(device, `/api/rooms/${room}/${path}`, body);
    if (answer === "signed-out") void refresh();
    if (answer === "unreachable") missed.current = true;
    return answer;
  };
  // One request after another, each begins where the one before ended.
  const queue = (next: () => Promise<void>) => void (turn.current = turn.current.then(next));

  /** Everything that follows, or the end of the history if nothing is loaded yet. */
  const load = async () => {
    if (!room) return; // nobody wrote yet
    const news: Event[] = [];
    let after = loaded.current.at(-1)?.seq ?? 0;
    for (;;) {
      const more = await request<Event[]>(`events${after ? `?after=${after}` : ""}`);
      if (typeof more === "string") return setFailed(true);
      news.push(...more);
      if (!after || more.length < page) break;
      after = more.at(-1)!.seq;
    }
    setFailed(false);
    show([...loaded.current, ...news]);
  };
  useEffect(() => queue(load), [home]);

  const earlier = async () => {
    const start = loaded.current[0]!.seq;
    const more = await request<Event[]>(`events?after=${Math.max(0, start - 1 - page)}`);
    if (typeof more !== "string") show([...more.filter(({ seq }) => seq < start), ...loaded.current]);
  };

  // Seen is a history whose last message ends on the screen, in a visible window.
  const see = async () => {
    if (!person.unread || last <= seen.current || document.hidden) return;
    const screen = list.current!.getBoundingClientRect();
    const { bottom } = list.current!.querySelector(`[data-seq="${last}"]`)!.getBoundingClientRect();
    if (bottom <= screen.top || bottom > screen.bottom) return;
    seen.current = last;
    if (typeof await request("seen", { seq: last }) === "string") seen.current = 0;
    else await refresh();
  };
  useEffect(() => void see()); // whatever changed on the screen

  const own = outbox.to(person).filter((message) => !events.some((event) => isSame(event, message)));
  let day = "";
  const separator = (at: number) => {
    const now = dayOf(at);
    return now !== day && <li class="day">{day = now}</li>;
  };
  const line = (event: Event, i: number) => {
    const mine = event.from === me.id;
    if (event.call) return <CallLine event={event} mine={mine} group={person.members !== undefined} />;
    if (mine || !person.members) return <Bubble message={event} person={mine ? undefined : person} />;
    // Several messages in a row carry one portrait and one name.
    const before = events[i - 1];
    const next = before && !before.call && before.from === event.from && dayOf(before.at) === dayOf(event.at);
    return <Bubble message={event} person={person.members.find(({ id }) => id === event.from)} run={next ? "next" : "first"} />;
  };
  const running = person.members && person.call;
  const names = person.members?.filter(({ id }) => id !== me.id).concat(me).map(({ name }) => name).join(", ");

  return (
    <section class="thread">
      {head}
      {(!head || person.members) && (
        <header class="peer">
          {!head && <button class="round back" aria-label={t.back} title={t.back} onClick={() => history.back()}><Icon name="back" /></button>}
          <Portrait person={person} />
          {person.members ? (
            <details class="group">
              <summary>
                <h1 class="clip"><bdi>{person.name}</bdi></h1>
                <span class="clip">{names}</span>
              </summary>
            </details>
          ) : <h1><bdi>{person.name}</bdi></h1>}
          {!head && !home.call && !running && <Answer label={t.call} act={() => call()} />}
        </header>
      )}
      {!head && running && (
        <div class="ongoing actions">
          <p role="status">{t.talking(running.people.map((id) => person.members.find((one) => one.id === id)?.name).join(", "))}</p>
          {!home.call && !running.people.includes(me.id) && <Answer label={t.joinCall} act={() => call(running.id)} />}
        </div>
      )}
      <div class="history" tabIndex={0} role="region" aria-label={t.history} ref={list} onScroll={see}>
        <ol role="list">
          {failed && <li class="notice"><Icon name="network" />{t.noHistory}<button onClick={refresh}>{t.retry}</button></li>}
          {first > 1 && <li class="notice"><button onClick={() => queue(earlier)}>{t.earlier}</button></li>}
          {events.map((event, i) => <Fragment key={event.seq}>{separator(event.at)}{line(event, i)}</Fragment>)}
          {own.map((message) => (
            <Fragment key={message.id}>
              {separator(message.at)}
              <Bubble message={message}>
                {message.state === "pending" && outbox.stuck && <small>{t.notSentYet}</small>}
                {message.state === "refused" && (
                  <small>{t.notSent}<button onClick={() => outbox.discard(message)}>{t.discard}</button></small>
                )}
              </Bubble>
            </Fragment>
          ))}
        </ol>
      </div>
      <Composer person={person} drafts={outbox.drafts} send={(text) => {
        outbox.write(person, text);
        list.current!.scrollTop = 0;
      }} />
    </section>
  );
}

/** What became of a call. mine: this person was the caller. In a group the line does not say who was in it, and is the same for everybody. */
function CallLine({ event, mine, group }: { event: Event; mine: boolean; group: boolean }) {
  const { seconds = 0 } = event;
  const call = event.call!;
  const missed = !group && !mine && call !== "ended" && call !== "declined";
  const text = missed ? t.missedCall : {
    ended: t.callLasted(Math.floor(seconds / 60), seconds % 60),
    declined: t.declined,
    cancelled: group ? t.cancelled : t.youCancelled,
    missed: t.noAnswer,
    busy: t.busy,
  }[call];
  return (
    <li class={missed ? "event missed" : "event"} data-seq={event.seq}>
      <Icon name={missed ? "missed" : call === "ended" ? "phone" : "hangUp"} />
      <p>{text}</p>
      <time dateTime={new Date(event.at).toISOString()}>{clock.format(event.at)}</time>
    </li>
  );
}

/** Written by the given person, or by oneself. run: in a group, whether it is the first of several from this person. */
function Bubble({ message, person, run, children }: {
  message: Event | Pending;
  person?: Person;
  run?: "first" | "next";
  children?: ComponentChildren;
}) {
  const state = "state" in message && message.state !== "sent" ? ` ${message.state}` : "";
  return (
    <li class={(person ? "incoming" : "outgoing") + state + (run === "next" ? " next" : "")} data-seq={message.seq}>
      {person && run !== "next" && <Portrait person={person} />}
      <p>
        {run && <bdi class={run === "first" ? "author" : "spoken"}>{person?.name}</bdi>}
        {textOf(message) ?? <em>{t.unknownMessage}</em>}
      </p>
      <time dateTime={new Date(message.at).toISOString()}>{clock.format(message.at)}</time>
      {children}
    </li>
  );
}

function Composer({ person, drafts, send }: {
  person: Contact;
  drafts: Map<string, string>;
  send: (text: string) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  // Where typing needs no keyboard on the screen, it can begin at once.
  useEffect(() => {
    field.current!.value = drafts.get(person.id) ?? "";
    if (matchMedia("(hover: hover)").matches) field.current!.focus();
  }, []);

  const submit = () => {
    const text = field.current!.value.trim();
    if (text) {
      send(text);
      field.current!.value = "";
      drafts.delete(person.id);
    }
    field.current!.focus();
  };

  return (
    <form class="composer" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <textarea rows={1} maxLength={4000} aria-label={t.message} placeholder={t.writeHere} enterkeyhint="send" ref={field}
        onInput={(event) => drafts.set(person.id, event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
          event.preventDefault();
          submit();
        }} />
      <button class="round" aria-label={t.send} title={t.send}><Icon name="send" /></button>
    </form>
  );
}

export function Portrait({ person }: { person: Person | Contact }) {
  if ("members" in person && person.members) return <Trio members={person.members} />;
  return <span class={`portrait ${tint(person)}`} aria-hidden="true">{initials(person.name)}</span>;
}

const locale = language === "ru" ? "ru" : "en-GB";
const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });

function dayOf(at: number): string {
  const day = new Date(at);
  const now = new Date();
  if (day.toDateString() === now.toDateString()) return t.today;
  const before = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (day.toDateString() === before.toDateString()) return t.yesterday;
  const year = day.getFullYear() === now.getFullYear() ? undefined : "numeric";
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year }).format(day);
}
