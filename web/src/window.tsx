import { useEffect, useRef, useState } from "preact/hooks";
import type { TargetedSubmitEvent } from "preact";
import { accept, visit, type Home, type Invitation, type Visit } from "./household";
import { listen, onReturn } from "./live";
import { Outbox } from "./messages";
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
  const refresh = () => next.current ??= running.current = running.current.then(async () => {
    next.current = undefined;
    missed.current = false;
    const now = await visit();
    if (now === "unreachable") missed.current = true;
    // Who is already in stays in when the network fails, and nobody loses a half-written name.
    setHome((before) => (now === "unreachable" && before !== "loading" ? before : now));
  });
  useEffect(() => {
    void refresh();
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
  const nameOf = (id: string) => people.find((person) => person.id === id)?.name ?? "";
  const caller = other?.incoming && !other.answered ? nameOf(other.person) : undefined;
  const calling = held?.call.view.phase === "calling";
  useEffect(() => {
    if (caller !== undefined) return ring("incoming");
    if (calling) return ring("outgoing");
    return;
  }, [caller, calling]);

  // What is read at once never gets there.
  const unread = people.reduce((sum, person) => sum + person.unread, 0);
  const title = caller !== undefined ? t.callingYou(caller) : unread ? `(${unread}) neoEpyks` : "neoEpyks";
  useEffect(() => {
    const timer = setTimeout(() => (document.title = title), caller === undefined && unread ? 1000 : 0);
    return () => clearTimeout(timer);
  }, [title]);
  useEffect(() => () => void (document.title = "neoEpyks"), []);

  // The browser's own Back leads from a conversation to the contacts, and a reload stays in it.
  const [chosen, setChosen] = useState<string | undefined>(history.state?.person);
  const person = people.find(({ id }) => id === chosen);
  useEffect(() => {
    const moved = () => {
      setChosen(history.state?.person);
      void refresh();
    };
    addEventListener("popstate", moved);
    return () => removeEventListener("popstate", moved);
  }, []);
  const choose = (id: string) => {
    if (person) history.replaceState({ person: id }, "");
    else history.pushState({ person: id }, "");
    setChosen(id);
    void refresh();
  };

  // A call fills the window and leads to the conversation, where its line stands afterwards.
  if (held) return <Screen call={held.call} contact={{ id: held.person, name: nameOf(held.person) }} me={me} hangUp={() => phone.hangUp()} />;
  if (other && caller !== undefined) {
    return (
      <Ringing contact={{ id: other.person, name: caller }} me={me} status={t.incoming}>
        <Answer act={() => {
          choose(other.person);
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
      if (person?.id !== problem.person) choose(problem.person);
    };
    return (
      <ProblemPage
        problem={problem.problem}
        redial={() => {
          go();
          void phone.dial(problem.person);
        }}
        back={() => {
          go();
          phone.read();
        }}
      />
    );
  }
  return (
    <main class={person ? "messenger selected" : "messenger"}>
      {!person && <OtherLanguage />}
      {other && (
        <header class="ongoing actions">
          <p role="status">{t.inCall(nameOf(other.person))}</p>
          <Answer label={t.returnToCall} act={() => {
            choose(other.person);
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
        <p class="hint"><Icon name="info" />{t.ringsWhileOpen}</p>
        <h2>{t.contacts}</h2>
        {people.length === 0 && <p class="contact">{t.nobodyElse}</p>}
        <ul role="list">
          {people.map((contact) => (
            <li key={contact.id}>
              <button class="contact" aria-current={contact === person || undefined} onClick={() => choose(contact.id)}>
                <Portrait person={contact} />
                <bdi>{contact.name}</bdi>
                {contact.unread > 0 && (
                  <span class="unread"><span class="spoken">{t.unread} </span>{contact.unread}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      </aside>
      {person ? (
        <Thread key={`${person.id} ${home.run}`} home={home} person={person} outbox={outbox} refresh={refresh} missed={missed}
          call={() => phone.dial(person.id)} />
      ) : (
        <section class="empty">
          <h1>{t.welcome(me.name)}</h1>
          <p>{t.signedIn}</p>
        </section>
      )}
    </main>
  );
}

function OtherLanguage() {
  return <button class="language" lang={other.code} onClick={() => speak(other.code)}>{other.name}</button>;
}
