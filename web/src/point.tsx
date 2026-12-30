import { render } from "preact";
import { useLayoutEffect, useReducer, useRef, useState } from "preact/hooks";
import type { Board } from "./board";
import type { Person as Account } from "./household";
import { t } from "./texts";

/** How the hand of a person looks. In a call of two everybody knows whose it is. */
export type Hands = (who: string) => { colour: string; name?: string };

const colours = ["#006db0", "#b52e64", "#007660", "#7040b2", "#a64a00"];

/** In a group everybody sees a person in the same colour. */
export function hands(members: Account[] | undefined, me: string): Hands {
  const order = members?.map(({ id }) => id).sort();
  return (who) => {
    const id = who === "me" ? me : who;
    const place = order?.indexOf(id) ?? 0;
    return { colour: colours[Math.max(0, place) % colours.length]!, name: members?.find((member) => member.id === id)?.name };
  };
}

function useBoard(board: Board): void {
  const [, changed] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => board.listen(() => changed(undefined)), [board]);
}

/** The cursors of the others and everybody's lines. The styles give this the size of the picture. */
export function Overlay({ board, handOf }: { board: Board; handOf: Hands }) {
  useBoard(board);
  const sheet = useRef<HTMLDivElement>(null);
  // The arrow is always the same. The name goes to its other side where there is too little room, and more there.
  useLayoutEffect(() => {
    const picture = sheet.current!.getBoundingClientRect();
    const seen = sheet.current!.closest(".frame, .point-crop")!.getBoundingClientRect();
    const turned = (at: number, needs: number, start: number, end: number) => end - at < needs && at - start > end - at;
    for (const cursor of sheet.current!.querySelectorAll<HTMLElement>(".cursor:has(bdi)")) {
      const [x, y] = ["--x", "--y"].map((name) => Number(cursor.style.getPropertyValue(name))) as [number, number];
      cursor.classList.toggle("left",
        turned(picture.x + x * picture.width, 130, Math.max(picture.left, seen.left), Math.min(picture.right, seen.right)));
      cursor.classList.toggle("above",
        turned(picture.y + y * picture.height, 48, Math.max(picture.top, seen.top), Math.min(picture.bottom, seen.bottom)));
    }
  });
  return (
    <div class="overlay" ref={sheet} aria-hidden="true">
      <svg class="ink" viewBox="0 0 1 1" preserveAspectRatio="none">
        {board.strokes.map(({ id, who, points, done }) => {
          // A single point needs an end to be seen.
          const line = (points.length === 1 ? [points[0]!, points[0]!] : points).join(" ");
          return (
            <g key={id} class={done ? "trace done" : "trace"} style={{ color: handOf(who).colour }}>
              <polyline points={line} />
              <polyline points={line} />
            </g>
          );
        })}
      </svg>
      {[...board.cursors.values()].map(({ who, x, y }) => {
        const { colour, name } = handOf(who);
        return (
          <span key={who} class="cursor" style={{ "--x": x, "--y": y, color: colour }}>
            <svg width="22" height="30" viewBox="-2 -2 22 30">
              <path d="M0 0 18 14 10.5 14 15 23 10.5 25 6 16 0 21Z" />
            </svg>
            {name && <bdi style={{ backgroundColor: colour }}>{name}</bdi>}
          </span>
        );
      })}
    </div>
  );
}

interface Presented {
  capture: MediaStreamTrack;
  board: Board;
  handOf: Hands;
}

interface Size {
  width: number;
  height: number;
}

/** Which part of the picture stands in the small window: where its corner is, and how many times smaller it is than on the desktop. */
interface Cut {
  left: number;
  top: number;
  by: number;
  /** The line for which it was made. */
  line?: string;
}

/** The place of a picture on one axis so that the middle of a line comes to the middle of the window, without empty borders. */
const centre = (room: number, size: number, middle: number) =>
  size <= room ? (room - size) / 2 : Math.min(0, Math.max(room - size, room / 2 - middle * size));

/**
 * Keeps the last cutout as long as the hand is inside it, so that a person can read. Otherwise the text would run along under the
 * cursor. line: the ID of the line to which the points belong. For it the letters may get smaller, and for the next one they are
 * large again.
 */
function follow(last: Cut | undefined, room: Size, full: Size, points: [number, number][], line?: string): Cut {
  const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const margin = line ? 20 : 24;
  const holds = ({ left: x, top: y, by }: Cut) => {
    const [width, height] = [full.width / by, full.height / by];
    // At the edge of the picture there is nothing more to show.
    return (x + left * width >= margin || x === 0) && (x + right * width <= room.width - margin || x + width <= room.width + 1)
      && (y + top * height >= margin || y === 0) && (y + bottom * height <= room.height - margin || y + height <= room.height + 1);
  };
  if (last && (last.by === 1 || line && last.line === line) && holds(last)) return last;
  let by = 1;
  // Some room is left for a line that goes on.
  while (((right - left) * full.width / by > room.width * .6 || (bottom - top) * full.height / by > room.height * .6)
    && (full.width / by > room.width || full.height / by > room.height)) by *= 1.5;
  return {
    left: centre(room.width, full.width / by, (left + right) / 2),
    top: centre(room.height, full.height / by, (top + bottom) / 2),
    by,
    line,
  };
}

function PointWindow({ capture, board, on, handOf }: Presented & { on: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const area = useRef<HTMLElement>(null);
  const cut = useRef<Cut>(undefined);
  const sizes = useRef("");
  const [, measured] = useReducer((n: number) => n + 1, 0);
  useBoard(board);
  useLayoutEffect(() => {
    video.current!.srcObject = new MediaStream([capture]);
  }, [capture]);

  const active = on && (board.cursors.size > 0 || board.strokes.length > 0);
  let sheet = {};
  if (!active) cut.current = undefined;
  else if (area.current && video.current?.videoWidth) {
    const { clientWidth: width, clientHeight: height } = area.current;
    const ratio = area.current.ownerDocument.defaultView!.devicePixelRatio;
    const full = { width: video.current.videoWidth / ratio, height: video.current.videoHeight / ratio };
    // The person may change the size of both windows.
    const now = JSON.stringify([width, height, full]);
    if (now !== sizes.current) cut.current = undefined;
    sizes.current = now;
    const hand = board.cursors.get(board.lead ?? "");
    if (hand) cut.current = follow(cut.current, { width, height }, full, hand.stroke?.points ?? [[hand.x, hand.y]], hand.stroke?.id);
    // Without a hand there are only lines that fade.
    const { left, top, by } = cut.current ??= follow(undefined, { width, height }, full, board.strokes.flatMap(({ points }) => points));
    // Between two pixels the letters would get blurred.
    const sharp = (n: number) => `${Math.round(n * ratio) / ratio}px`;
    sheet = { left: sharp(left), top: sharp(top), width: sharp(full.width / by), height: sharp(full.height / by) };
  }
  return (
    <section class="point-window" ref={area}>
      <div class="point-crop" hidden={!active}>
        <div class="sheet" style={sheet}>
          <video ref={video} autoplay muted playsInline aria-hidden="true" onResize={() => measured(undefined)} />
          <Overlay board={board} handOf={handOf} />
        </div>
      </div>
      {!active && <p>{t.pointWaiting}</p>}
    </section>
  );
}

/**
 * Shows the presenter the hands of the others: in a small window that stays on top of their document. Where the browser has none,
 * and when the person has closed it, that stands in the page. on: the others see the screen.
 */
export function Presenting(props: Presented & { on: boolean }) {
  const [small, setSmall] = useState<Window>();
  useLayoutEffect(() => {
    let over = false;
    let own: Window | undefined;
    // The browser opens it only within seconds after the person has chosen what to show, so this cannot wait for a hand.
    window.documentPictureInPicture?.requestWindow({ width: 384, height: 168 }).then((opened) => {
      if (over) return opened.close();
      own = opened;
      const { documentElement: root, head, body } = opened.document;
      root.lang = document.documentElement.lang;
      head.append(...[...document.querySelectorAll("link[rel=stylesheet]")].map((sheet) => sheet.cloneNode()));
      body.className = "point-host";
      opened.addEventListener("pagehide", () => {
        render(null, body);
        setSmall(undefined);
      });
      setSmall(opened);
    }).catch(() => {});
    return () => {
      over = true;
      own?.close();
    };
  }, []);
  const content = <PointWindow {...props} />;
  useLayoutEffect(() => {
    if (small) render(content, small.document.body);
  });
  return small ? null : content;
}
