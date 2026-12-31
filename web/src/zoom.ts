export const most = 8;

export interface Zoom {
  /** Multiplies the size. A letter begins at the top left: while that edge is in view it stays, otherwise the middle does. */
  by(factor: number): void;
  /** Shows the whole picture again. */
  fit(): void;
  stop(): void;
}

/**
 * Lets a person enlarge the video inside its frame. The factor 1 shows all of it.
 * Moving around is the browser's own scrolling, so fingers, touchpads, wheels and arrow keys work as everywhere.
 */
export function zoomable(frame: HTMLElement, video: HTMLVideoElement, changed: (factor: number) => void): Zoom {
  let factor = 1;
  /** What a person sees in the middle of the frame. */
  let seen = { x: 0.5, y: 0.5 };
  /** How wide the person made the picture, 0 for all of it. For a while the frame may be too small or too large for that. */
  let chosen = 0;
  /** Where a frame that changed left the picture, until the person moves it. */
  let put = "";
  let shape = "";

  const middle = () => {
    const { left, top } = frame.getBoundingClientRect();
    return [left + frame.clientWidth / 2, top + frame.clientHeight / 2] as const;
  };
  /** The point of the picture, from 0 to 1, that is under a point of the window. */
  const under = (x: number, y: number) => {
    const { left, top, width, height } = video.getBoundingClientRect();
    return { x: (x - left) / width, y: (y - top) / height };
  };
  const size = () => `${frame.clientWidth} ${frame.clientHeight}`;
  const position = () => `${frame.scrollLeft} ${frame.scrollTop}`;
  const remember = () => {
    seen = under(...middle());
    shape = size();
    put = "";
  };
  /** Enlarges the picture and brings one of its points under a point of the window. */
  const place = (next: number, point: { x: number; y: number }, x: number, y: number) => {
    factor = Math.min(most, Math.max(1, next));
    frame.style.setProperty("--zoom", String(factor));
    const { left, top, width, height } = video.getBoundingClientRect();
    frame.scrollBy(left + point.x * width - x, top + point.y * height - y);
    changed(factor);
  };
  const choose = (...to: Parameters<typeof place>) => {
    place(...to);
    remember();
    chosen = factor === 1 ? 0 : video.getBoundingClientRect().width;
  };
  const zoomTo = (next: number, x: number, y: number) => choose(next, under(x, y), x, y);
  const by = (change: number) => {
    const [area, picture, [x, y]] = [frame.getBoundingClientRect(), video.getBoundingClientRect(), middle()];
    zoomTo(factor * change, picture.left < area.left ? x : picture.left, picture.top < area.top ? y : picture.top);
  };

  const listening = new AbortController();
  const on = { signal: listening.signal, passive: false };

  // The shared window may be resized at any time.
  const measure = () => {
    const before = video.getBoundingClientRect().width;
    frame.style.setProperty("--ratio", String(video.videoWidth / video.videoHeight));
    if (before) chosen *= video.getBoundingClientRect().width / before;
  };
  video.addEventListener("resize", measure, on);

  // Turning a phone, going full screen or a conversation beside it keeps the place and the size of the letters, as far as
  // the limits allow. What they do not allow comes back when they do.
  // The browser may already have scrolled to fit the new shape; that is not what the person chose.
  frame.addEventListener("scroll", () => size() === shape && position() !== put && remember(), on);
  const turned = new ResizeObserver(() => {
    if (!chosen) return remember();
    const fitting = video.getBoundingClientRect().width / factor;
    place(chosen / fitting, seen, ...middle());
    shape = size();
    put = position();
  });
  turned.observe(frame);

  // A pinch on a touchpad arrives as a wheel with Ctrl.
  frame.addEventListener("wheel", (event) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    zoomTo(factor * Math.exp(-event.deltaY / 100), event.clientX, event.clientY);
  }, on);

  // Two fingers: the point between them follows them.
  let pinch: { distance: number; factor: number; point: { x: number; y: number } } | undefined;
  const fingers = ({ touches }: TouchEvent) => {
    const [a, b] = [touches[0]!, touches[1]!];
    return {
      distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
      x: (a.clientX + b.clientX) / 2,
      y: (a.clientY + b.clientY) / 2,
    };
  };
  const begin = (event: TouchEvent) => {
    pinch = undefined;
    if (event.touches.length !== 2) return;
    const { distance, x, y } = fingers(event);
    pinch = { distance, factor, point: under(x, y) };
  };
  frame.addEventListener("touchstart", begin, on);
  frame.addEventListener("touchend", begin, on);
  frame.addEventListener("touchcancel", begin, on);
  frame.addEventListener("touchmove", (event) => {
    if (!pinch || event.touches.length !== 2) return;
    event.preventDefault();
    const { distance, x, y } = fingers(event);
    choose((pinch.factor * distance) / pinch.distance, pinch.point, x, y);
  }, on);

  // A mouse takes the picture and drags it, unless it holds the pencil. Fingers scroll by themselves.
  let held: { x: number; y: number } | undefined;
  frame.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "mouse" || event.button !== 0 || event.target !== video || frame.classList.contains("drawing")) return;
    held = under(event.clientX, event.clientY);
    frame.setPointerCapture(event.pointerId);
  }, on);
  frame.addEventListener("lostpointercapture", () => (held = undefined), on);
  frame.addEventListener("pointermove", (event) => {
    if (!held) return;
    place(factor, held, event.clientX, event.clientY);
    remember();
  }, on);

  return {
    by,
    fit: () => by(1 / factor),
    stop() {
      listening.abort();
      turned.disconnect();
    },
  };
}
