import { useEffect, useRef, useState } from "preact/hooks";
import type { Call, CallView, Person, SharedScreen } from "./call";
import { t } from "./texts";
import { most, zoomable, type Zoom } from "./zoom";

export function Screen({ call, view }: { call: Call; view: CallView }) {
  const join = () => call.join();

  switch (view.phase) {
    case "ready":
      return (
        <main class="welcome">
          <div class="brand">neoEpyks</div>
          <div class="greeting">
            <div class="portrait" aria-hidden="true">{initials(view.name)}</div>
            <h1>{t.greeting(view.name)}</h1>
            <p>{t.invited}</p>
          </div>
          <div class="entry">
            <button onClick={join}><Icon name="phone" />{t.join}</button>
            <MicHint />
          </div>
          <Privacy />
        </main>
      );
    case "joining":
      return (
        <main class="welcome">
          <div class="brand">neoEpyks</div>
          <div class="greeting">
            <div class="portrait"><Icon name="phone" /></div>
            <div role="status"><h1>{t.joining}</h1></div>
            <MicHint />
          </div>
          <Dots />
        </main>
      );
    case "live": {
      const { screen, myScreen, people } = view;
      const peer = people.find((person) => !person.me);
      const waiting = !peer && !screen;
      const canShow = !screen && (myScreen === "off" || myScreen === "failed");
      const mic = view.muted ? t.unmute : t.mute;
      const roster = (
        <ul class={screen ? "roster" : "people"} role="list">
          {people.map((person) => <Caller key={person.id} person={person} />)}
        </ul>
      );
      return (
        <main class={screen ? "viewer" : waiting ? "call ringing" : "call"}>
          {screen && <Shared key={screen.video.id} screen={screen} />}
          {document.fullscreenEnabled && <FullScreen />}
          <header class="call-info">
            {screen ? (
              <p class="source" role="status">{t.screenOf(screen.name)}</p>
            ) : peer && (
              <h1><bdi>{peer.name}</bdi></h1>
            )}
            <Clock since={view.since} />
            {myScreen === "failed" && <p role="status"><Icon name="info" />{t.screenFailed}</p>}
            {view.reconnecting && <p role="status"><Icon name="network" />{t.reconnecting}</p>}
          </header>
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
          {myScreen === "on" && <p class="presenting" role="status"><Icon name="share" />{t.screenOn}</p>}
          <footer class="actions">
            <button class="round" aria-label={mic} title={mic} aria-pressed={view.muted} onClick={() => call.setMuted(!view.muted)}>
              <Icon name={view.muted ? "micOff" : "mic"} />
            </button>
            {canShow && (
              <button class="round" aria-label={t.showScreen} title={t.showScreen} onClick={() => call.showScreen()}>
                <Icon name="share" />
              </button>
            )}
            {myScreen === "on" && (
              <button class="round stop" aria-label={t.stopScreen} title={t.stopScreen} onClick={() => call.stopScreen()}>
                <Icon name="stop" />
              </button>
            )}
            <button class="round leave" aria-label={t.leave} title={t.leave} onClick={() => call.leave()}>
              <Icon name="hangUp" />
            </button>
          </footer>
        </main>
      );
    }
    case "left":
      return (
        <main class="welcome">
          <div class="brand">neoEpyks</div>
          <div class="greeting">
            <div class="portrait"><Icon name="hangUp" /></div>
            <h1>{t.left}</h1>
          </div>
          <div class="entry">
            <button onClick={join}><Icon name="phone" />{t.again}</button>
          </div>
        </main>
      );
    case "problem": {
      const retry = view.problem === "microphone" || view.problem === "network";
      return <ProblemPage problem={view.problem} retry={retry ? join : undefined} />;
    }
  }
}

export function ProblemPage({ problem, retry }: { problem: keyof typeof t.problems; retry?: () => void }) {
  const [title, advice] = t.problems[problem];
  const icons = {
    "no-link": "link", link: "link", invitation: "link", microphone: "micOff", network: "network", server: "network",
    elsewhere: "window", "signed-out": "link",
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

function Shared({ screen }: { screen: SharedScreen }) {
  const frame = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const zoom = useRef<Zoom>(undefined);
  const [factor, setFactor] = useState(1);

  useEffect(() => {
    video.current!.srcObject = new MediaStream([screen.video]);
    zoom.current = zoomable(frame.current!, video.current!, setFactor);
    return () => zoom.current!.stop();
  }, []);

  // Keep the button in the tab order even when the last press reached a limit.
  const smallest = factor <= 1;
  const largest = factor >= most;
  return (
    <>
      <div class="document">
        <div class="frame" ref={frame} tabIndex={0}>
          <video ref={video} aria-label={t.screenOf(screen.name)} autoplay muted playsInline />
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
      </div>
    </>
  );
}

function Dots() {
  return <span class="dots" aria-hidden="true"><i /><i /><i /><i /><i /></span>;
}

function MicHint() {
  return <p class="hint"><Icon name="mic" />{t.allowMicrophone}</p>;
}

export function initials(name: string) {
  return name.trim().split(/\s+/)
    .filter((_, i, words) => i === 0 || i === words.length - 1)
    .map((word) => Array.from(word)[0]).join("").toUpperCase();
}

function Caller({ person }: { person: Person }) {
  return (
    <li class={person.me ? "self" : undefined} aria-current={person.speaking || undefined}>
      <div class="avatar" aria-hidden="true">
        {initials(person.name)}
        {person.speaking && <span class="voice"><Icon name="voice" /></span>}
      </div>
      <div class="identity">
        <p class="name"><bdi>{person.name}</bdi> {person.me && <span>({t.you})</span>}</p>
        {person.muted && <p class="muted"><Icon name="micOff" /><span>{t.muted}</span></p>}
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
  expand: "M14 4h6v6m0-6-6.5 6.5M10 20H4v-6m0 6 6.5-6.5",
  contract: "M14 4v6h6m-6 0 7-7M10 20v-6H4m6 0-7 7",
  voice: "M3 10v4M7.5 6v12M12 3v18M16.5 8v8M21 10v4",
  phone: "M6 2c1 0 1.5.5 1.9 1.4l1.5 3.8c.3.8.1 1.5-.5 2.1l-1.6 1.5a15 15 0 0 0 5.9 5.9l1.5-1.6c.6-.6 1.3-.8 2.1-.5l3.8 1.5c.9.4 1.4.9 1.4 1.9v1.5c0 1.4-1.1 2.5-2.5 2.5C10 22 2 14 2 4.5 2 3.1 3.1 2 4.5 2Z",
  hangUp: "M1 13C5 6 19 6 23 13c.6 1 .2 2.1-.8 2.5l-3.8 1.4c-1 .4-2-.2-2.2-1.2l-.5-2.6a13 13 0 0 0-7.4 0l-.5 2.6c-.2 1-1.2 1.6-2.2 1.2l-3.8-1.4C.8 15.1.4 14 1 13Z",
  mic: "M8.75 5a3.25 3.25 0 0 1 6.5 0v6a3.25 3.25 0 0 1-6.5 0ZM5 10v1a7 7 0 0 0 14 0v-1m-7 8v4m-4 0h8",
  micOff: "M3 3l18 18M9 5a3.5 3.5 0 0 1 6.5 1v4M8.5 8.5V11a3.5 3.5 0 0 0 5.8 2.7M5 11a7 7 0 0 0 11.6 5.3M19 11q0 1.5-.5 2.5M12 18v4m-3 0h6",
  share: "M3 4h18q1 0 1 1v11q0 1-1 1H3q-1 0-1-1V5q0-1 1-1ZM12 17v4m-5 0h10M12 14V7m-3 3 3-3 3 3",
  stop: "M6 4h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z",
  info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v5m0-9v.3",
  link: "M10 13.5a4.5 4.5 0 0 0 6.5 0l4-4a4.5 4.5 0 0 0-6.4-6.4L12 5.2m2 5.3a4.5 4.5 0 0 0-6.5 0l-4 4a4.5 4.5 0 0 0 6.4 6.4l2.1-2.1",
  network: "M2 8a16 16 0 0 1 20 0M5.5 12a11 11 0 0 1 13 0M9 16a5 5 0 0 1 6 0m-3 4v.2",
  window: "M10 5H5q-2 0-2 2v12q0 2 2 2h12q2 0 2-2v-5M10 14 21 3m-7 0h7v7",
  retry: "M3 4v6h6M3.3 10a9 9 0 1 1 1 6.5",
  back: "M20 12H4M11 5l-7 7 7 7",
  send: "M2 3.2 22 12 2 20.8 4 14l11-2-11-2Z",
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
