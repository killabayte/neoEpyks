import { useEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren, TargetedSubmitEvent } from "preact";
import { Alerts, notices, onWord, rung } from "./alerts";
import { accept, random, visit, type Contact, type Home, type Invitation, type Visit } from "./household";
import { listen, onReturn } from "./live";
import { Outbox, ask } from "./messages";
import { Phone } from "./phone";
import { ring } from "./ring";
import { Answer, HangUp, Icon, Privacy, ProblemPage, Ringing, Screen, initials } from "./screens";
import { other, speak, t } from "./texts";
import { Portrait, Thread } from "./thread";

/** The main window, or the way into it. */
export function Household(props: { invitation: Invitation | undefined }) {
  const [home, setHome] = useState<Visit | "loading">("loading");
  const [invitation, setInvitation] = useState<Invitation | "refused" | undefined>(props.invitation);
  const running = useRef(Promise.resolve());
  const next = useRef<Promise<void> | undefined>(undefined);
  const missed = useRef(false); // some answer did not arrive, and the page may lack something

  // One visit at a time. Whoever asks meanwhile shares the one after it, so nobody gets an answer from before.
  const refresh = () => next.current ??= running.current = running.current.catch(() => {}).then(async () => {
    next.current = undefined;
    missed.current = false;
    const compare = await notices();
    const now = await visit();
    const pressed = compare(now);
    if (now === "unreachable") missed.current = true;
    // Who is already in stays in when the network fails, and nobody loses a half-written name.
    setHome((before) => now === "unreachable" && before !== "loading" ? before : typeof now === "object" ? { ...now, pressed } : now);
  });
  useEffect(() => {
    void refresh();
    onWord(refresh);
    return onReturn(refresh);
  }, []);

  // People come back through the link in their messenger. It is only an entrance then, used or not.
  const inside = typeof home === "object";
  useEffect(() => {
    if (!inside) return;
    setInvitation(undefined);
    history.replaceState(history.state, "", location.pathname);
  }, [inside]);

  if (typeof home === "object") return <Window key={home.device} home={home} refresh={refresh} missed={missed} />;
  if (home === "loading") return <main class="welcome"><div class="brand">neoEpyks</div></main>;
  if (home === "unreachable") return <ProblemPage problem="server" retry={refresh} />;
  if (invitation === "refused") return <ProblemPage problem="invitation" />;
  if (!invitation) return <ProblemPage problem={home === "signed-out" ? "signed-out" : "no-link"} />;
  return <Invited invitation={invitation} entered={refresh} refused={() => setInvitation("refused")} />;
}

function Invited({ invitation, entered, refused }: {
  invitation: Invitation;
  entered: () => Promise<void>;
  refused: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  const submit = async (event: TargetedSubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name") ?? "");
    setBusy(true);
    setNotice("");
    const answer = await accept(invitation, name);
    if (answer === "refused") return refused();
    if (answer === "in") await entered();
    // Still here: the answer was no, or did not arrive.
    setNotice(answer === "name" ? t.nameNeeded : t.joinFailed);
    setBusy(false);
  };

  return (
    <main class="welcome">
      <div class="brand">neoEpyks</div>
      <OtherLanguage />
      <div class="greeting">
        <div class="portrait"><Icon name="person" /></div>
        <h1>{invitation.device ? t.welcomeBack : t.invitation}</h1>
      </div>
      <form class="entry" onSubmit={submit}>
        {!invitation.device && (
          <>
            <label for="name">{t.yourName}</label>
            {/* The server counts characters, this counts some of them twice. */}
            <input id="name" name="name" autocomplete="name" maxLength={80} required />
          </>
        )}
        <button disabled={busy}>{invitation.device ? t.continueHere : t.accept}</button>
        {notice && <p class="hint" role="alert"><Icon name="info" />{notice}</p>}
        <p class="hint"><Icon name="window" />{t.thisBrowser}</p>
      </form>
      <Privacy />
    </main>
  );
}

function Window({ home, refresh, missed }: {
  home: Home;
  refresh: () => Promise<void>;
  missed: { current: boolean };
}) {
  const { me, people } = home;
  const [, redraw] = useState(0);
  const [outbox] = useState(() => new Outbox(me.id, home.device, () => redraw((n) => n + 1), refresh));
  outbox.follow(home.run);
  useEffect(() => void outbox.flush(), [home]);
  const [phone] = useState(() => new Phone(home.device, () => redraw((n) => n + 1), refresh));
  useEffect(() => phone.follow(home), [home]);
  const [alerts] = useState(() => new Alerts(home.device, () => redraw((n) => n + 1)));
  useEffect(() => alerts.follow(home), [home]);
  useEffect(() => onReturn(alerts.returned), []);
  useEffect(() => () => {
    outbox.stop();
    phone.stop();
  }, []);
  useEffect(() => listen(home.device, (word) => {
    phone.hears(word);
    if (word === "changed" || missed.current) void refresh();
  }, refresh), []);

  const { held, problem } = phone;
  const other = phone.other(home);
  const contactOf = (id: string): Contact => people.find((person) => person.id === id) ?? { id, name: "", unread: 0 };
  // Whoever calls a group need not be among the contacts any more.
  const from = other?.rings ? contactOf(other.contact) : undefined;
  const caller = from && (from.members?.find(({ id }) => id === other!.caller) ?? from);
  const calling = held?.call.view.phase === "calling";
  // Two calls of the same person can follow each other without a home in between.
  useEffect(() => {
    if (caller) {
      const { id, left = 0 } = other!;
      const stop = ring("incoming", (home.asked + left - performance.now()) / 1000, () => rung(id));
      return () => {
        rung();
        stop();
      };
    }
    if (calling) return ring("outgoing");
    return;
  }, [caller && other!.id, calling]);

  // What is read at once never gets there.
  const unread = people.reduce((sum, person) => sum + person.unread, 0);
  const title = caller ? t.callingYou(caller.name) : unread ? `(${unread}) neoEpyks` : "neoEpyks";
  useEffect(() => {
    const timer = setTimeout(() => (document.title = title), !caller && unread ? 1000 : 0);
    return () => clearTimeout(timer);
  }, [title]);
  useEffect(() => () => void (document.title = "neoEpyks"), []);

  // The browser's own Back leads from a conversation to the contacts, and a reload stays in it. null: a new group.
  const [chosen, setChosen] = useState<string | null | undefined>(history.state?.person);
  const person = people.find(({ id }) => id === chosen);
  const others = people.filter(({ members }) => !members);
  const creating = chosen === null && others.length > 1;
  useEffect(() => {
    // Of a conversation beside a call only the entry is left after a reload, and to go forward.
    const passed = () => history.state?.chat && (history.back(), true);
    const moved = () => {
      if (passed()) return;
      setChosen(history.state?.person);
      setChat(undefined);
      void refresh();
    };
    addEventListener("popstate", moved);
    passed();
    return () => removeEventListener("popstate", moved);
  }, []);
  const show = (id: string | null) => {
    if (person || creating) history.replaceState({ person: id }, "");
    else history.pushState({ person: id }, "");
    setChosen(id);
  };
  const choose = (id: string | null) => {
    show(id);
    void refresh();
  };
  useEffect(() => {
    if (home.pressed === undefined) return;
    show(home.call!.contact);
    void phone.pickUp(home.call!, home.pressed);
  }, [home]);

  // The call whose conversation stands beside it. Back closes that, so it has an entry of its own in the history.
  const [chat, setChat] = useState<string | undefined>();
  const close = () => {
    if (history.state?.chat === chat) history.back();
    setChat(undefined);
  };
  useEffect(() => {
    if (chat && chat !== held?.id) close();
  }, [held?.id]);

  const thread = (person: Contact, head?: ComponentChildren) => (
    <Thread key={`${person.id} ${home.run}`} home={home} person={person} outbox={outbox} refresh={refresh} missed={missed} head={head}
      call={(running) => phone.dial(person, running)} />
  );
  // A call fills the window and leads to the conversation, where its line stands afterwards.
  if (held) {
    const contact = contactOf(held.contact);
    const open = () => {
      if (chosen !== contact.id) show(contact.id);
      history.pushState({ person: contact.id, chat: held.id }, "");
      setChat(held.id);
    };
    return (
      <Screen call={held.call} contact={contact} me={me} hangUp={() => phone.hangUp()}
        thread={chat ? (head) => thread(contact, head) : undefined} toggle={chat ? close : open} />
    );
  }
  if (other && from && caller) {
    return (
      <Ringing contact={from} caller={from.members && caller} me={me} status={t.incoming}>
        <Answer act={() => {
          choose(other.contact);
          void phone.answer(other);
        }} />
        <HangUp label={t.decline} act={() => {
          phone.read();
          void phone.end(other);
        }} />
      </Ringing>
    );
  }
  if (problem) {
    const go = () => {
      if (person?.id !== problem.contact) choose(problem.contact);
    };
    return (
      <ProblemPage
        problem={problem.problem}
        redial={() => {
          go();
          void phone.dial(contactOf(problem.contact));
        }}
        back={() => {
          go();
          phone.read();
        }}
      />
    );
  }
  return (
    <main class={person || creating ? "messenger selected" : "messenger"}>
      {!person && !creating && <OtherLanguage />}
      {other && (
        <header class="ongoing actions">
          <p role="status">{t.inCall(contactOf(other.contact).name)}</p>
          <Answer label={t.returnToCall} act={() => {
            choose(other.contact);
            void phone.take(other);
          }} />
          <HangUp act={() => phone.end(other)} />
        </header>
      )}
      <aside class="contacts" aria-label={t.contacts}>
        <header class="profile">
          <span class="portrait" aria-hidden="true">{initials(me.name)}</span>
          <bdi>{me.name}</bdi>
        </header>
        <CallAlerts alerts={alerts} />
        <h2 aria-label={t.contacts}>
          {t.contacts}
          {others.length > 1 && (
            <button class="round" aria-label={t.newGroup} title={t.newGroup} onClick={() => choose(null)}><Icon name="plus" /></button>
          )}
        </h2>
        {people.length === 0 && <p class="contact">{t.nobodyElse}</p>}
        <ul role="list">
          {people.map((contact) => (
            <li key={contact.id}>
              <button class="contact" aria-current={contact === person || undefined} onClick={() => choose(contact.id)}>
                <Portrait person={contact} />
                <bdi class="clip" title={contact.name}>{contact.name}</bdi>
                {contact.unread > 0 && (
                  <span class="unread"><span class="spoken">{t.unread} </span>{contact.unread}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      </aside>
      {creating ? (
        <NewGroup device={home.device} people={others} refresh={refresh} show={show} />
      ) : person ? (
        thread(person)
      ) : (
        <section class="empty">
          <h1>{t.welcome(me.name)}</h1>
          <p>{t.signedIn}</p>
        </section>
      )}
    </main>
  );
}

const windows = navigator.userAgent.includes("Windows");

/** Whether this browser tells its person of a call while the page is closed. */
function CallAlerts({ alerts }: { alerts: Alerts }) {
  const { state, busy, stuck } = alerts;
  const on = state === "on";
  return (
    <section class="call-alerts" aria-label={t.callAlerts}>
      <p id="call-alerts-state" role="status">{t.alerts[state]}</p>
      {on && windows && <p>{t.leaveBrowserOpen}</p>}
      {stuck && <p role="alert">{t.alertsStuck}</p>}
      {state !== "blocked" && state !== "unsupported" && (
        <button class={on ? "quiet" : undefined} aria-describedby="call-alerts-state" disabled={busy || state === "starting"}
          onClick={() => on ? alerts.turnOff() : alerts.turnOn()}>
          {on ? t.alertsOff : state === "failed" ? t.retry : t.alertsOn}
        </button>
      )}
    </section>
  );
}

/** The most others in a group, as the server. */
const most = 14;

function NewGroup({ device, people, refresh, show }: {
  device: string;
  people: Contact[];
  refresh: () => Promise<void>;
  show: (id: string) => void;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // If an answer gets lost, the same choice finds the same group. Another choice is another group.
  const last = useRef({ id: "", choice: "" });
  const chosen = people.filter(({ id }) => picked.includes(id)).map(({ id }) => id);

  const submit = async (event: TargetedSubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    // The server takes no control characters. The order of the contacts changes with every message.
    const name = String(new FormData(form).get("name") ?? "").replace(/\p{Cc}/gu, " ").trim();
    const group = { name, people: chosen.toSorted() };
    const choice = JSON.stringify(group);
    if (choice !== last.current.choice) last.current = { id: random(16), choice };
    const { id } = last.current;
    setBusy(true);
    setFailed(false);
    const answer = await ask(device, "/api/rooms", { id, ...group });
    if (typeof answer !== "string") {
      await refresh();
      if (form.isConnected) show(id); // nobody went back meanwhile
      return;
    }
    setFailed(true);
    setBusy(false);
  };

  return (
    <section class="thread picker">
      <header class="peer">
        <button class="round" aria-label={t.back} title={t.back} onClick={() => history.back()}><Icon name="back" /></button>
        <h1>{t.newGroup}</h1>
      </header>
      <form onSubmit={submit}>
        <div class="entry">
          <label for="group">{t.groupName}</label>
          <input id="group" name="name" autocomplete="off" maxLength={40} readOnly={busy} />
        </div>
        <p class="hint" id="how-many">{t.howMany(most)}</p>
        {people.map((person) => (
          <label key={person.id} class="contact">
            <Portrait person={person} />
            <bdi class="clip" title={person.name}>{person.name}</bdi>
            <input type="checkbox" checked={chosen.includes(person.id)}
              disabled={busy || chosen.length === most && !chosen.includes(person.id)}
              onChange={({ currentTarget: { checked } }) => setPicked(checked ? [...chosen, person.id] : chosen.filter((id) => id !== person.id))} />
          </label>
        ))}
        {failed && <p class="hint" role="alert"><Icon name="info" />{t.joinFailed}</p>}
        <button disabled={busy || chosen.length < 2} aria-describedby="how-many">{t.createGroup}</button>
      </form>
    </section>
  );
}

function OtherLanguage() {
  return <button class="language" lang={other.code} onClick={() => speak(other.code)}>{other.name}</button>;
}
