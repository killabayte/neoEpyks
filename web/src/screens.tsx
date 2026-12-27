import { useEffect, useRef, useState } from "preact/hooks";
import type { Call, CallView, Person, SharedScreen } from "./call";
import { t } from "./texts";
import { most, zoomable, type Zoom } from "./zoom";

export function Screen({ call, view }: { call: Call; view: CallView }) {
  const join = () => call.join();

  switch (view.phase) {
    case "ready":
      return (
        <main class="card ready">
          <Cover icon="voice" />
          <h1>{t.greeting(view.name)}</h1>
          <p class="invitation">{t.invited}</p>
          <button class="join" onClick={join}><Icon name="phone" />{t.join}</button>
          <MicHint />
          <p class="privacy"><Icon name="info" />{t.privacy}</p>
        </main>
      );
    case "joining":
      return (
        <main class="card connecting">
          <Cover icon="voice" />
          <p class="title" role="status">{t.joining}</p>
          <MicHint />
        </main>
      );
    case "live": {
      const { screen, myScreen } = view;
      const canShow = !screen && (myScreen === "off" || myScreen === "failed");
      const people = (
        <ul class={screen ? "roster" : "people"} role="list">
          {view.people.map((person) => <Caller key={person.id} person={person} />)}
        </ul>
      );
      return (
        <main class={screen ? "viewer" : "call"}>
          {screen && <Shared key={screen.video.id} screen={screen} />}
          <div class="conversation">
            {myScreen === "on" && (
              <div class="presenting">
                <p role="status"><Icon name="share" />{t.screenOn}</p>
                <button onClick={() => call.stopScreen()}><Icon name="stop" /><span>{t.stopScreen}</span></button>
              </div>
            )}
            <header>
              {screen && (
                <p class="source" role="status"><Icon name="share" /><span>{t.screenOf(screen.name)}</span></p>
              )}
              <Clock since={view.since} />
              {view.reconnecting ? (
                <p class="reconnecting" role="status"><Icon name="network" />{t.reconnecting}</p>
              ) : view.people.length === 1 && <p role="status">{t.waiting}</p>}
            </header>
            {screen ? people : <div class="stage"><Landscape />{people}</div>}
            {myScreen === "failed" && <p class="notice failed" role="status"><Icon name="info" />{t.screenFailed}</p>}
            {myScreen === "unsupported" && !screen && (
              <p class="notice" role="status"><Icon name="info" />{t.screenUnsupported}</p>
            )}
            <footer class={canShow ? "with-share" : undefined}>
              <button class="mic" aria-pressed={view.muted} onClick={() => call.setMuted(!view.muted)}>
                <Icon name={view.muted ? "micOff" : "mic"} />
                <span>{view.muted ? t.unmute : t.mute}</span>
              </button>
              {canShow && (
                <button class="share" onClick={() => call.showScreen()}><Icon name="share" />{t.showScreen}</button>
              )}
              <button class="leave" onClick={() => call.leave()}><Icon name="hangUp" />{t.leave}</button>
            </footer>
          </div>
        </main>
      );
    }
    case "left":
      return (
        <main class="card">
          <Cover icon="hangUp" />
          <h1>{t.left}</h1>
          <button class="join" onClick={join}><Icon name="phone" />{t.again}</button>
        </main>
      );
    case "problem": {
      const [title, advice] = t.problems[view.problem];
      const retry = view.problem === "microphone" || view.problem === "network";
      const icons = {
        "no-link": "link", link: "link", microphone: "micOff", network: "network", elsewhere: "window",
      } as const;
      return (
        <main class="card">
          <Cover icon={icons[view.problem]} />
          <h1>{title}</h1>
          <p class="advice">{advice}</p>
          {retry && <button class="retry" onClick={join}><Icon name="retry" />{t.retry}</button>}
        </main>
      );
    }
  }
}

function Shared({ screen }: { screen: SharedScreen }) {
  const frame = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const zoom = useRef<Zoom>(undefined);
  const [factor, setFactor] = useState(1);
  const [full, setFull] = useState(false);

  useEffect(() => {
    video.current!.srcObject = new MediaStream([screen.video]);
    zoom.current = zoomable(frame.current!, video.current!, setFactor);
    const update = () => setFull(document.fullscreenElement !== null);
    document.addEventListener("fullscreenchange", update);
    return () => {
      zoom.current!.stop();
      document.removeEventListener("fullscreenchange", update);
      if (document.fullscreenElement) void document.exitFullscreen();
    };
  }, []);

  // The whole call goes full screen, so its controls stay at hand.
  const toggleFull = () =>
    void (full ? document.exitFullscreen() : frame.current!.closest("main")!.requestFullscreen()).catch(() => {});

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
        <button class="step" aria-label={t.smaller} aria-disabled={smallest}
          onClick={smallest ? undefined : () => zoom.current!.by(1 / 1.5)}>
          <Icon name="minus" /><span>{t.smaller}</span>
        </button>
        <button class="step enlarge" aria-label={t.larger} aria-disabled={largest}
          onClick={largest ? undefined : () => zoom.current!.by(1.5)}>
          <Icon name="plus" /><span>{t.larger}</span>
        </button>
        <button aria-disabled={smallest} onClick={smallest ? undefined : () => zoom.current!.fit()}>
          <Icon name="page" /><span>{t.whole}</span>
        </button>
        {document.fullscreenEnabled && (
          <button onClick={toggleFull}>
            <Icon name={full ? "contract" : "expand"} /><span>{full ? t.exitFull : t.full}</span>
          </button>
        )}
      </div>
    </>
  );
}

function MicHint() {
  return <p class="hint"><Icon name="mic" />{t.allowMicrophone}</p>;
}

function Caller({ person }: { person: Person }) {
  const initials = person.name.trim().split(/\s+/)
    .filter((_, i, words) => i === 0 || i === words.length - 1)
    .map((word) => Array.from(word)[0]).join("").toUpperCase();

  return (
    <li data-speaking={person.speaking} aria-current={person.speaking || undefined}>
      <div class="avatar" aria-hidden="true">
        {initials}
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
      <Icon name="phone" />
      {two(Math.floor(seconds / 60))}:{two(seconds % 60)}
    </time>
  );
}

const paths = {
  minus: "M4 12h16",
  plus: "M4 12h16M12 4v16",
  page: "M5 2h9l5 5v15H5ZM14 2v6h5M9 12h6m-6 4h4",
  expand: "M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6",
  contract: "M9 3v6H3m18 0h-6V3m0 18v-6h6M3 15h6v6",
  voice: "M3 10v4M7.5 6v12M12 3v18M16.5 8v8M21 10v4",
  phone: "M6 2c1 0 1.5.5 1.9 1.4l1.5 3.8c.3.8.1 1.5-.5 2.1l-1.6 1.5a15 15 0 0 0 5.9 5.9l1.5-1.6c.6-.6 1.3-.8 2.1-.5l3.8 1.5c.9.4 1.4.9 1.4 1.9v1.5c0 1.4-1.1 2.5-2.5 2.5C10 22 2 14 2 4.5 2 3.1 3.1 2 4.5 2Z",
  hangUp: "M1 13C5 6 19 6 23 13c.6 1 .2 2.1-.8 2.5l-3.8 1.4c-1 .4-2-.2-2.2-1.2l-.5-2.6a13 13 0 0 0-7.4 0l-.5 2.6c-.2 1-1.2 1.6-2.2 1.2l-3.8-1.4C.8 15.1.4 14 1 13Z",
  mic: "M8.5 5.5a3.5 3.5 0 0 1 7 0V11a3.5 3.5 0 0 1-7 0ZM5 11a7 7 0 0 0 14 0m-7 7v4m-3 0h6",
  micOff: "M3 3l18 18M9 5a3.5 3.5 0 0 1 6.5 1v4M8.5 8.5V11a3.5 3.5 0 0 0 5.8 2.7M5 11a7 7 0 0 0 11.6 5.3M19 11q0 1.5-.5 2.5M12 18v4m-3 0h6",
  share: "M5 6H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-1M12 14V2m-4 4 4-4 4 4M8 22h8",
  stop: "M6 4h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z",
  info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v5m0-9v.3",
  link: "M10 13.5a4.5 4.5 0 0 0 6.5 0l4-4a4.5 4.5 0 0 0-6.4-6.4L12 5.2m2 5.3a4.5 4.5 0 0 0-6.5 0l-4 4a4.5 4.5 0 0 0 6.4 6.4l2.1-2.1",
  network: "M2 8a16 16 0 0 1 20 0M5.5 12a11 11 0 0 1 13 0M9 16a5 5 0 0 1 6 0m-3 4v.2",
  window: "M10 5H5q-2 0-2 2v12q0 2 2 2h12q2 0 2-2v-5M10 14 21 3m-7 0h7v7",
  retry: "M3 4v6h6M3.3 10a9 9 0 1 1 1 6.5",
};

function Icon({ name }: { name: keyof typeof paths }) {
  const solid = name === "phone" || name === "hangUp" || name === "stop";
  return (
    <svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill={solid ? "currentColor" : "none"}
      stroke={solid ? "none" : "currentColor"} stroke-width={name === "voice" ? 2.8 : 2}
      stroke-linecap="round" stroke-linejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}

function Cover({ icon }: { icon: keyof typeof paths }) {
  return (
    <div class="cover" aria-hidden="true">
      <Landscape linked={icon === "voice"} />
      <div class="bubble"><Icon name={icon} /></div>
    </div>
  );
}

function Landscape({ linked = false }: { linked?: boolean }) {
  return (
    <svg class="landscape" aria-hidden="true" viewBox="0 0 640 176" fill="none">
      <g class="sky">
        <circle cx="515" cy="56" r="25" fill="#ffda82" />
        <path fill="#fff" d="M37 67a13 13 0 0 1 14-13 22 22 0 0 1 42 0 14 14 0 0 1 18 13ZM167 39a9 9 0 0 1 10-9 14 14 0 0 1 27 1 8 8 0 0 1 10 8ZM473 75a16 16 0 0 1 20-15 21 21 0 0 1 38 3 12 12 0 0 1 15 12Z" />
      </g>
      {linked && (
        <path d="M110 109Q157 23 274 64M366 64Q473 23 530 109" stroke="#388ace"
          stroke-width="3.5" stroke-dasharray="2 10" stroke-linecap="round" />
      )}
      <path fill="#b9ddf6" d="M0 113Q62 87 144 116T308 129Q409 94 484 113T640 89V176H0Z" />
      <path fill="#93c9e8" d="M0 128Q67 96 178 125T378 134Q502 104 640 129V176H0Z" />
      <path fill="#8acfc0" d="M0 128Q95 115 207 149T429 145Q550 110 640 126V176H0Z" />
      <path fill="#369792" d="M0 155V96q21 3 27 33c11-15 30-7 30 12l106 13q0-30 20-30t20 30Zm451 0q1-25 23-25t20 22l103-15q3-29 21-21 7-24 22-25v64Z" />
      <g fill="#4aafa1">
        <ellipse cx="57" cy="115" rx="14" ry="33" />
        <ellipse cx="580" cy="116" rx="14" ry="36" />
      </g>
      <path stroke="#256c71" stroke-width="4" stroke-linecap="round" d="M57 115v36m523-37v37" />
      <g>
        <path fill="#fff1ce" d="M78 123l26-24 26 24v32H78Z" />
        <path fill="#f3c790" d="M130 123h26v32h-26Z" />
        <path fill="#b75645" d="M130 98V86h10v20Zm-26-2h31l27 28h-32Z" />
        <path fill="#ef7958" d="m70 124 31-30q3-3 6 0l31 30h-12l-22-21-22 21Z" />
        <path fill="#845552" d="M97 155v-19a7 7 0 0 1 14 0v19Zm41-25h10v12h-10Z" />
        <circle cx="104" cy="118" r="4" fill="#e98655" />
      </g>
      <g>
        <path fill="#ffe1a9" d="M486 122h27v32h-27Z" />
        <path fill="#fff7df" d="M512 121l24-23 25 23v33h-49Z" />
        <path fill="#265d9c" d="m479 122 22-26h35l-24 26Z" />
        <path fill="#387dc2" d="m504 122 29-29q3-3 6 0l29 29h-11l-21-20-21 20Z" />
        <path fill="#376491" d="M494 129h10v12h-10Zm35 25v-23h14v23Z" />
        <circle cx="536" cy="117" r="4" fill="#f7b751" />
      </g>
      <path fill="#58b79a" d="M0 148q22-23 43-1 20-19 41 2 56-6 69 1 13-27 31-3 72 22 160 19 73 0 107-12 21-20 35-5l62 1q14-24 29-5 15-17 28-4 20-21 35-7v42H0Z" />
      <path fill="#fff" d="M0 148C145 140 218 175 320 175S520 133 640 149v27H0Z" />
    </svg>
  );
}
