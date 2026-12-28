import { page } from "./household";

/** Calls act when a person comes back to the page, or the network does. */
export function onReturn(act: (event: Event) => void): () => void {
  const visible = (event: Event) => document.hidden || act(event);
  addEventListener("focus", act);
  addEventListener("online", act);
  document.addEventListener("visibilitychange", visible);
  return () => {
    removeEventListener("focus", act);
    removeEventListener("online", act);
    document.removeEventListener("visibilitychange", visible);
  };
}

/**
 * Keeps a line to the server open until the returned function is called. The server says "changed" when there is
 * something new and "alive" every 20 seconds. Everything else goes over HTTPS.
 */
export function listen(device: string, heard: (word: string) => void, lost: () => void): () => void {
  let line: WebSocket | undefined;
  let timer = 0;
  let last = 0;

  const hangUp = () => {
    clearTimeout(timer);
    if (!line) return;
    line.onmessage = line.onclose = null;
    line.close();
    line = undefined;
  };
  const broken = () => {
    hangUp();
    timer = window.setTimeout(dial, 3000);
    lost();
  };
  const wait = () => {
    last = Date.now();
    clearTimeout(timer);
    timer = window.setTimeout(broken, 45_000);
  };
  const dial = () => {
    hangUp();
    line = new WebSocket(`${location.origin.replace("http", "ws")}/api/ws?device=${device}&page=${page}`);
    line.onmessage = ({ data }) => {
      wait();
      heard(data);
    };
    line.onclose = broken;
    wait();
  };
  dial();
  // After sleep or in another network a line can be dead without a sign.
  const stopWatching = onReturn(({ type }) => {
    if (!line || type === "online" || Date.now() - last > 25_000) dial();
  });
  return () => {
    stopWatching();
    hangUp();
  };
}
