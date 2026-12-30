import type { Board } from "./board";

/**
 * Tells the board what a person's hand does on the picture. A mouse shows its place without a press, a finger with a tap.
 * With the pencil, that is while the frame has the class "drawing", both draw.
 */
export function followHand(frame: HTMLElement, video: HTMLVideoElement, board: Board): () => void {
  const listening = new AbortController();
  const on = { signal: listening.signal };
  /** The place on the picture, from 0 to 1. Outside there is none, also where the frame hides a part of an enlarged picture. */
  const place = ({ clientX, clientY }: PointerEvent) => {
    const [area, picture] = [frame.getBoundingClientRect(), video.getBoundingClientRect()];
    if (clientX < area.left || clientX > area.right || clientY < area.top || clientY > area.bottom) return;
    const [x, y] = [(clientX - picture.left) / picture.width, (clientY - picture.top) / picture.height];
    const short = (n: number) => Math.round(n * 1e5) / 1e5;
    return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? [short(x), short(y)] as const : undefined;
  };
  const drawing = () => frame.classList.contains("drawing");
  /** Where a hand went down that has not moved away yet. */
  let press: PointerEvent | undefined;
  /** The hand that draws, and where its line ends. */
  let pen: number | undefined;
  let last: PointerEvent | undefined;
  const draw = (event: PointerEvent) => {
    const at = place(event);
    if (!at) {
      // It goes on as another line when the hand comes back.
      board.lift();
      board.leave();
      last = undefined;
    } else if (!last || Math.hypot(event.clientX - last.clientX, event.clientY - last.clientY) > 1.5) {
      board.draw(...at);
      last = event;
    }
  };
  const lift = () => {
    board.lift();
    pen = last = undefined;
  };

  frame.addEventListener("pointerdown", (event) => {
    press = event;
    if (!drawing()) return;
    lift();
    // A second finger enlarges the picture.
    if (!place(event) || !event.isPrimary || event.button !== 0) return;
    pen = event.pointerId;
    frame.setPointerCapture(pen);
    draw(event);
  }, on);
  frame.addEventListener("pointermove", (event) => {
    if (press && Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) > 10) press = undefined;
    // The page may not have heard that the hand went up.
    if (event.pointerId === pen && !(event.buttons && drawing())) lift();
    if (event.pointerId === pen) {
      // The browser tells of a fast hand only once for every picture on the screen.
      const steps = event.getCoalescedEvents?.() ?? [];
      return (steps.length ? steps : [event]).forEach(draw);
    }
    if (event.pointerType !== "mouse") return;
    const at = place(event);
    // Whoever moves the picture does not show anything on it.
    if (at && (!event.buttons || press)) board.move(...at);
    else board.leave();
  }, on);
  frame.addEventListener("pointerup", lift, on);
  frame.addEventListener("pointercancel", lift, on);
  frame.addEventListener("lostpointercapture", ({ pointerId }) => pointerId === pen && lift(), on);
  // The browser itself makes no click of a finger that scrolled, or of two.
  frame.addEventListener("click", () => {
    const at = press && press.pointerType !== "mouse" && !drawing() && place(press);
    if (at) board.tap(...at);
  }, on);
  frame.addEventListener("pointerleave", ({ pointerType }) => pointerType === "mouse" && board.leave(), on);
  addEventListener("blur", () => {
    lift();
    board.leave();
  }, on);

  return () => {
    listening.abort();
    board.lift();
    board.leave();
  };
}
