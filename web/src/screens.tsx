import { useEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import type { Board } from "./board";
import type { Call, Person, SharedScreen } from "./call";
import { followHand } from "./hand";
import type { Person as Account, Contact } from "./household";
import { hands, Overlay, Presenting, type Hands } from "./point";
import { t } from "./texts";
import { most, zoomable, type Zoom } from "./zoom";

/** A call before anybody can speak. The person at the bottom is oneself. caller: who calls the group. */
export function Ringing({ contact, caller, me, status, hint, children }: {
  contact: Contact;
  caller?: Account;
  me: Account;
  status: string;
  hint?: string;
  children: ComponentChildren;
}) {
  return (
    <main class="call ringing direct">
      <header class="call-info">
        <h1><bdi>{caller ? t.callingYou(caller.name) : contact.name}</bdi></h1>
        <p role="status">{caller ? contact.name : status}</p>
      </header>
      <div class="stage">
        <ul class="people" role="list"><Caller person={{ id: contact.id, me: false, speaking: false, muted: false }} account={caller ?? contact} /></ul>
        <Dots />
        <ul class="people" role="list"><Caller person={{ id: me.id, me: true, speaking: false, muted: false }} account={me} /></ul>
      </div>
      {hint && <p class="notice"><Icon name="mic" />{hint}</p>}
      <footer class="actions">{children}</footer>
    </main>
  );
}

export function HangUp({ label = t.hangUp, act }: { label?: string; act: () => void }) {
  return <button class="round leave" aria-label={label} title={label} onClick={act}><Icon name="hangUp" /></button>;
}

export function Answer({ label = t.answer, act }: { label?: string; act: () => void }) {
  return <button class="round answer" aria-label={label} title={label} onClick={act}><Icon name="phone" /></button>;
}

/** The call that this window holds. thread: its conversation under the given head, if it is open. */
export function Screen({ call, hangUp, contact, me, thread, toggle }: {
  call: Call;
  contact: Contact;
  me: Account;
  hangUp: () => void;
  thread: ((head: ComponentChildren) => ComponentChildren) | undefined;
  toggle: () => void;
}) {
  const { view } = call;
  const { members, unread } = contact;
  switch (view.phase) {
    case "connecting":
      return <Ringing contact={contact} me={me} status={t.connecting} hint={t.allowMicrophone}><HangUp act={hangUp} /></Ringing>;
    case "calling":
      return <Ringing contact={contact} me={me} status={t.calling}><HangUp act={hangUp} /></Ringing>;
    case "live": {
      const { screen, myScreen, mine, myCamera, people } = view;
      const peer = people.find((person) => !person.me);
      // Two people without cameras stand side by side as large as they can.
      const gallery = !screen && (!!members || people.some((person) => person.camera));
      const waiting = !gallery && !peer && !screen;
      const alone = members ? people.every(({ me: mine, state }) => mine || state === "rings") : gallery && !peer;
      // The strip has no place for the people. It says at least that none of them can hear what is said.
      const unheard = people.every(({ me: mine, state }) => mine || state);
      const canShow = myScreen === "off" || myScreen === "failed";
      const mic = view.muted ? t.unmute : t.mute;
      const filming = myCamera === "on" || myCamera === "asking";
      const camera = filming ? t.cameraOff : t.cameraOn;
      const accountOf = ({ id, name = "", me: mine }: Person) =>
        mine ? me : members ? members.find((member) => member.id === id) ?? { id, name } : { ...contact, name };
      const handOf = hands(members, me.id);
      const roster = (
        <ul class={screen ? "roster" : gallery ? "people gallery" : "people"} style={gallery ? grid(people.length) : undefined} role="list"
          aria-label={t.participants} tabIndex={screen && members ? 0 : undefined}>
          {people.map((person) => <Caller key={person.id} person={person} account={accountOf(person)} small={gallery} />)}
        </ul>
      );
      return (
        <main class={thread ? "talk chatting" : "talk"}>
          <div class="side">
            <section class={screen ? "viewer" : waiting ? "call ringing" : "call"}>
              {screen && <Shared key={screen.video.id} screen={screen} board={call.board} handOf={handOf} />}
              {document.fullscreenEnabled && <FullScreen />}
              <header class="call-info">
                {screen ? (
                  <p class="source" role="status">{t.screenOf(screen.name)}</p>
                ) : !waiting && (
                  <h1><bdi>{members || !peer ? contact.name : peer.name}</bdi></h1>
                )}
                {screen && <TapHint key={screen.show} board={call.board} />}
                <Clock since={view.since} />
                {alone && <p role="status">{members ? t.waitingOthers : t.waiting}</p>}
                {myScreen === "failed" && <p role="status"><Icon name="info" />{t.screenFailed}</p>}
                {view.reconnecting && <p role="status"><Icon name="network" />{t.reconnecting}</p>}
              </header>
              {(view.silent || myCamera === "failed") && (
                <div class="alerts">
                  {/* A press anywhere on the page does it. */}
                  {view.silent && <button class="unsilence"><Icon name="voice" />{t.soundOn}</button>}
                  {myCamera === "failed" && <p class="notice camera-error" role="status">{t.noCamera}</p>}
                </div>
              )}
              {screen ? roster : (
                <div class="stage">
                  {waiting && (
                    <>
                      <div class="waiting">
                        <div class="avatar"><Icon name="person" /></div>
                        <p role="status">{t.waiting}</p>
                      </div>
                      <Dots />
                    </>
                  )}
                  {roster}
                </div>
              )}
              {myScreen === "unsupported" && !screen && (
                <p class="notice" role="status"><Icon name="info" />{t.screenUnsupported}</p>
              )}
              {mine && <Presenting key={mine.show} capture={mine.capture} board={call.board} on={myScreen === "on"} handOf={handOf} />}
              {myScreen === "on" && <p class="presenting" role="status"><Icon name="share" />{t.screenOn}</p>}
              <footer class="actions">
                <Messages open={thread !== undefined} unread={unread} toggle={toggle} />
                <button class="round" aria-label={mic} title={mic} aria-pressed={view.muted} onClick={() => call.setMuted(!view.muted)}>
                  <Icon name={view.muted ? "micOff" : "mic"} />
                </button>
                <button class="round" aria-label={camera} title={camera} aria-pressed={filming} onClick={() => call.toggleCamera()}>
                  <Icon name={filming ? "camera" : "cameraOff"} />
                </button>
                {canShow && (
                  <button class="round" aria-label={t.showScreen} title={t.showScreen} onClick={() => call.showScreen()}>
                    <Icon name="share" />
                  </button>
                )}
                {(myScreen === "on" || myScreen === "asking") && (
                  <button class="round stop" aria-label={t.stopScreen} title={t.stopScreen} onClick={() => call.stopScreen()}>
                    <Icon name="stop" />
                  </button>
                )}
                <HangUp act={hangUp} />
              </footer>
            </section>
          </div>
          {thread?.(
            <>
              <header class="call-strip">
                <button class="round" aria-label={t.returnToCall} title={t.returnToCall} onClick={toggle}><Icon name="back" /></button>
                {members && <Trio members={members} />}
                <div>
                  <bdi class="clip" title={contact.name}>{contact.name}</bdi>
                  {members && <span class="spoken">{members.map(({ name }) => name).join(", ")}</span>}
                  {view.reconnecting ? <p role="status">{t.reconnecting}</p>
                    : unheard ? <p role="status">{members ? t.waitingOthers : t.waiting}</p>
                    : <Clock since={view.since} />}
                </div>
                <Unread count={unread} />
                <HangUp act={hangUp} />
              </header>
              {myScreen === "on" && <p class="presenting" role="status"><Icon name="share" />{t.screenOn}</p>}
            </>,
          )}
          <span id="call-unread" class="spoken" role="status" aria-atomic="true">{unread > 0 && `${t.unread} ${unread}`}</span>
        </main>
      );
    }
  }
}

/** Opens and closes the conversation of the call. */
function Messages({ open, unread, toggle }: { open: boolean; unread: number; toggle: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  // Whoever closes it is back at the button, also with the keyboard.
  useEffect(() => open ? () => button.current?.focus() : undefined, [open]);
  return (
    <button class="round messages" aria-label={t.history} title={t.history} aria-pressed={open}
      aria-describedby={unread ? "call-unread" : undefined} onClick={toggle} ref={button}>
      <Icon name="chat" />
      <Unread count={unread} />
    </button>
  );
}

function Unread({ count }: { count: number }) {
  return count > 0 ? <span class="message-count" aria-hidden="true">{count > 99 ? "99+" : count}</span> : null;
}

export function ProblemPage({ problem, retry, redial, back }: {
  problem: keyof typeof t.problems;
  retry?: () => void;
  redial?: () => void;
  back?: () => void;
}) {
  const [title, advice] = t.problems[problem];
  const icons = {
    "no-link": "link", invitation: "link", microphone: "micOff", network: "network", media: "network", server: "network",
    elsewhere: "phone", "signed-out": "link",
  } as const;
  return (
    <main class="welcome">
      <div class="brand">neoEpyks</div>
      <div class="greeting">
        <div class="portrait"><Icon name={icons[problem]} /></div>
        <h1>{title}</h1>
        <p>{advice}</p>
      </div>
      {retry && <div class="entry"><button onClick={retry}><Icon name="retry" />{t.retry}</button></div>}
      {back && (
        <div class="recovery">
          {redial && <Answer label={t.redial} act={redial} />}
          <div class="entry"><button onClick={back}><Icon name="back" /><span>{t.backToConversation}</span></button></div>
        </div>
      )}
    </main>
  );
}

export function Privacy() {
  return <p class="privacy"><Icon name="info" />{t.privacy}</p>;
}

// The whole call goes full screen, so its controls stay at hand while documents come and go.
function FullScreen() {
  const [full, setFull] = useState(false);
  useEffect(() => {
    const update = () => setFull(document.fullscreenElement !== null);
    document.addEventListener("fullscreenchange", update);
    return () => {
      document.removeEventListener("fullscreenchange", update);
      if (document.fullscreenElement) void document.exitFullscreen();
    };
  }, []);

  const label = full ? t.exitFull : t.full;
  return (
    <button class="round full" aria-label={label} title={label} onClick={(event) => {
      const call = event.currentTarget.closest("main")!;
      void (full ? document.exitFullscreen() : call.requestFullscreen()).catch(() => {});
    }}>
      <Icon name={full ? "contract" : "expand"} />
    </button>
  );
}

/** A finger has no cursor that would show how to point. Until its first tap this stands in place of the clock. */
function TapHint({ board }: { board: Board }) {
  const [done, setDone] = useState(!fingers.matches);
  useEffect(() => done ? undefined : board.listen(() => board.cursors.has("me") && setDone(true)), [done]);
  return done ? null : <p class="pointing">{t.pointTouch}</p>;
}

const fingers = matchMedia("(pointer: coarse)");

function Shared({ screen, board, handOf }: { screen: SharedScreen; board: Board; handOf: Hands }) {
  const frame = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const zoom = useRef<Zoom>(undefined);
  const [factor, setFactor] = useState(1);
  const [drawing, setDrawing] = useState(false);

  useEffect(() => {
    video.current!.srcObject = new MediaStream([screen.video]);
    zoom.current = zoomable(frame.current!, video.current!, setFactor);
    const stop = followHand(frame.current!, video.current!, board);
    return () => {
      stop();
      zoom.current!.stop();
    };
  }, []);
  useEffect(() => {
    if (!drawing) return;
    const escape = ({ key }: KeyboardEvent) => key === "Escape" && setDrawing(false);
    addEventListener("keydown", escape);
    return () => removeEventListener("keydown", escape);
  }, [drawing]);

  // Keep the button in the tab order even when the last press reached a limit.
  const smallest = factor <= 1;
  const largest = factor >= most;
  return (
    <>
      <div class="document">
        <div class={drawing ? "frame drawing" : "frame"} ref={frame} tabIndex={0}>
          <video ref={video} aria-label={t.screenOf(screen.name)} autoplay muted playsInline />
          <Overlay board={board} handOf={handOf} />
        </div>
      </div>
      <div class="tools">
        <button class="round step" aria-label={t.smaller} title={t.smaller} aria-disabled={smallest}
          onClick={smallest ? undefined : () => zoom.current!.by(1 / 1.5)}>
          <Icon name="minus" />
        </button>
        <button class="round step enlarge" aria-label={t.larger} title={t.larger} aria-disabled={largest}
          onClick={largest ? undefined : () => zoom.current!.by(1.5)}>
          <Icon name="plus" />
        </button>
        <button class="round whole" aria-label={t.whole} title={t.whole} aria-disabled={smallest}
          onClick={smallest ? undefined : () => zoom.current!.fit()}>
          <Icon name="page" />
        </button>
        <button class="round pencil" aria-label={t.draw} title={t.draw} aria-pressed={drawing} onClick={() => setDrawing(!drawing)}>
          <Icon name="pencil" />
        </button>
      </div>
    </>
  );
}

function Dots() {
  return <span class="dots" aria-hidden="true"><i /><i /><i /><i /><i /></span>;
}

export function initials(name: string) {
  return name.trim().split(/\s+/)
    .filter((_, i, words) => i === 0 || i === words.length - 1)
    .map((word) => Array.from(word)[0]).join("").toUpperCase();
}

/** The colour belongs to the person, wherever they are shown. */
export const tint = ({ id }: Account) => `tint-${id.charCodeAt(0) % 3}`;

/** How many people of a group stand side by side and below each other, on a wide and on an upright screen. */
function grid(people: number) {
  const wide = people <= 3 ? people : people === 4 ? 2 : people <= 6 ? 3 : people <= 12 ? 4 : 5;
  const tall = people <= 2 ? 1 : people <= 6 ? 2 : 3;
  return { "--wide": wide, "--wide-rows": Math.ceil(people / wide), "--tall": tall, "--tall-rows": Math.ceil(people / tall) };
}

/** A group: the first three people in it. */
export function Trio({ members, large }: { members: Account[]; large?: boolean }) {
  return (
    <span class={large ? "avatar trio" : "portrait trio"} aria-hidden="true">
      {members.slice(0, 3).map((person) => <i key={person.id} class={tint(person)}>{Array.from(initials(person.name))[0]}</i>)}
    </span>
  );
}

/** What a camera sees, in its own shape: that changes when somebody turns a phone. */
function Picture({ track, children }: { track: MediaStreamTrack; children: ComponentChildren }) {
  const video = useRef<HTMLVideoElement>(null);
  const [ratio, setRatio] = useState(4 / 3);
  useEffect(() => {
    video.current!.srcObject = new MediaStream([track]);
  }, [track]);
  return (
    <div class="film" aria-hidden="true" style={{ "--ratio": ratio }}>
      <video ref={video} autoplay muted playsInline
        onResize={({ currentTarget: { videoWidth, videoHeight } }) => videoHeight && setRatio(videoWidth / videoHeight)} />
      {children}
    </div>
  );
}

/** small: in the gallery a sign on the portrait has to be enough. */
function Caller({ person: { me, speaking, muted, state, camera }, account, small }: { person: Person; account: Account | Contact; small?: boolean }) {
  const { name } = account;
  const members = "members" in account && account.members;
  const off = small && muted;
  const icon = state === "rings" ? "phone" : state ? "network" : off ? "micOff" : speaking ? "voice" : undefined;
  const sign = icon && <span class={off ? "voice off" : "voice"}><Icon name={icon} /></span>;
  return (
    <li class={me ? "self" : state} aria-current={speaking || undefined}>
      {camera ? <Picture track={camera}>{sign}</Picture> : members ? <Trio members={members} large /> : (
        <div class={`avatar ${tint(account)}`} aria-hidden="true">
          {initials(name)}
          {sign}
        </div>
      )}
      <div class="identity">
        <p class="name"><bdi>{name}</bdi> {me && <span>({t.you})</span>}</p>
        {state && <p class="state">{state === "rings" ? t.ringing : t.connecting}</p>}
        {off ? <p class="spoken">{t.muted}</p> : muted && <p class="muted"><Icon name="micOff" /><span>{t.muted}</span></p>}
      </div>
    </li>
  );
}

function Clock({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  return (
    <time dateTime={`PT${seconds}S`}>
      {two(Math.floor(seconds / 60))}:{two(seconds % 60)}
    </time>
  );
}

const paths = {
  person: "M17 7a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM2 22c0-5.3 4-8 10-8s10 2.7 10 8Z",
  minus: "M4 12h16",
  plus: "M4 12h16M12 4v16",
  page: "M6 3H3v4m15-4h3v4M3 17v4h3m12 0h3v-4M7.5 5.5h9v13h-9Z",
  pencil: "M3 21l1.5-6L16 3.5a2.1 2.1 0 0 1 3 0L20.5 5a2.1 2.1 0 0 1 0 3L9 19.5 3 21ZM14 5.5l4.5 4.5M4.5 15 9 19.5",
  expand: "M14 4h6v6m0-6-6.5 6.5M10 20H4v-6m0 6 6.5-6.5",
  contract: "M14 4v6h6m-6 0 7-7M10 20v-6H4m6 0-7 7",
  voice: "M3 10v4M7.5 6v12M12 3v18M16.5 8v8M21 10v4",
  phone: "M6 2c1 0 1.5.5 1.9 1.4l1.5 3.8c.3.8.1 1.5-.5 2.1l-1.6 1.5a15 15 0 0 0 5.9 5.9l1.5-1.6c.6-.6 1.3-.8 2.1-.5l3.8 1.5c.9.4 1.4.9 1.4 1.9v1.5c0 1.4-1.1 2.5-2.5 2.5C10 22 2 14 2 4.5 2 3.1 3.1 2 4.5 2Z",
  hangUp: "M1 13C5 6 19 6 23 13c.6 1 .2 2.1-.8 2.5l-3.8 1.4c-1 .4-2-.2-2.2-1.2l-.5-2.6a13 13 0 0 0-7.4 0l-.5 2.6c-.2 1-1.2 1.6-2.2 1.2l-3.8-1.4C.8 15.1.4 14 1 13Z",
  mic: "M8.75 5a3.25 3.25 0 0 1 6.5 0v6a3.25 3.25 0 0 1-6.5 0ZM5 10v1a7 7 0 0 0 14 0v-1m-7 8v4m-4 0h8",
  micOff: "M3 3l18 18M9 5a3.5 3.5 0 0 1 6.5 1v4M8.5 8.5V11a3.5 3.5 0 0 0 5.8 2.7M5 11a7 7 0 0 0 11.6 5.3M19 11q0 1.5-.5 2.5M12 18v4m-3 0h6",
  camera: "M4 5h10q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM16 10l6-4v12l-6-4",
  cameraOff: "M3 3l18 18M9 5h5q2 0 2 2v5M16 10l6-4v11M4 5Q2 5 2 7v10q0 2 2 2h10q2 0 2-2v-1",
  share: "M3 4h18q1 0 1 1v11q0 1-1 1H3q-1 0-1-1V5q0-1 1-1ZM12 17v4m-5 0h10M12 14V7m-3 3 3-3 3 3",
  stop: "M6 4h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z",
  info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v5m0-9v.3",
  link: "M10 13.5a4.5 4.5 0 0 0 6.5 0l4-4a4.5 4.5 0 0 0-6.4-6.4L12 5.2m2 5.3a4.5 4.5 0 0 0-6.5 0l-4 4a4.5 4.5 0 0 0 6.4 6.4l2.1-2.1",
  network: "M2 8a16 16 0 0 1 20 0M5.5 12a11 11 0 0 1 13 0M9 16a5 5 0 0 1 6 0m-3 4v.2",
  window: "M10 5H5q-2 0-2 2v12q0 2 2 2h12q2 0 2-2v-5M10 14 21 3m-7 0h7v7",
  retry: "M3 4v6h6M3.3 10a9 9 0 1 1 1 6.5",
  back: "M20 12H4M11 5l-7 7 7 7",
  missed: "M4 5l7.5 7.5L20 4M4 11V5h6M3 20c1.5-6 16.5-6 18 0",
  send: "M2 3.2 22 12 2 20.8 4 14l11-2-11-2Z",
  chat: "M21 10.5C21 15 17 18 12 18c-1.1 0-2.2-.1-3.2-.4L4 21l1.2-5.3A7 7 0 0 1 3 10.5C3 6 7 3 12 3s9 3 9 7.5Z",
};

export function Icon({ name }: { name: keyof typeof paths }) {
  const solid = name === "phone" || name === "hangUp" || name === "stop" || name === "person" || name === "send";
  return (
    <svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill={solid ? "currentColor" : "none"}
      stroke={solid ? "none" : "currentColor"} stroke-width={name === "voice" ? 2.8 : 2}
      stroke-linecap="round" stroke-linejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}
