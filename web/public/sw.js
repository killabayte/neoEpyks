// Shows a call while nobody looks at neoEpyks, and brings whoever presses that to it. The browser starts this program for every
// message and ends it when it likes, so whatever has to last stands in the notification or on the server.

const texts = {
  en: {
    calls: (name) => `${name} is calling`,
    press: "Tap to answer.",
    group: "Group call",
    answer: "Answer",
    decline: "Decline",
    missed: "Missed call",
    answered: "Answered on another device",
    declined: "Call declined",
    look: "Open neoEpyks to check your calls.",
  },
  ru: {
    calls: (name) => `Звонит ${name}`,
    press: "Нажмите, чтобы ответить.",
    group: "Групповой звонок",
    answer: "Ответить",
    decline: "Отклонить",
    missed: "Пропущенный звонок",
    answered: "На звонок ответили с другого устройства",
    declined: "Звонок отклонён",
    look: "Откройте neoEpyks, чтобы проверить звонки.",
  },
};

/** The last step of each call. The next one waits for it, so what is shown at the end is what came last. */
const steps = new Map();
/** Calls that are over. Only a help: the server says it too. */
const over = new Set();

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("push", (event) => {
  const word = event.data.json();
  if (word.kind !== "ring") over.add(word.call);
  const step = (steps.get(word.call) ?? Promise.resolve()).then(() => (word.kind === "ring" ? ring(word) : stop(word)));
  steps.set(word.call, step.catch(() => {}));
  event.waitUntil(step);
});

/** The message can be late, so the server says whether it still rings, and who calls. */
async function ring({ call, device, language }) {
  const [answer, enough] = await Promise.all([
    fetch(`/api/calls/${call}/ring`, { headers: { device }, signal: AbortSignal.timeout(10_000) }).catch(() => undefined),
    known({ call, device }),
  ]);
  if (enough) return;
  const t = texts[language];
  if (!answer?.ok || over.has(call)) {
    // It is over, or nobody knows. The word that says why can have come before this one.
    if ((await registration.getNotifications({ tag: tagOf(call) })).length === 0) await show("neoEpyks", { call, device }, language, { body: t.look, silent: true });
    return;
  }
  const { caller, group, name, left } = await answer.json();
  await show(t.calls(caller), { call, device, until: Date.now() + left }, language, {
    body: group ? `${name ?? t.group} · ${t.press}` : t.press,
    vibrate: [400, 200, 400, 200, 600],
    actions: [{ action: "answer", title: t.answer }, { action: "decline", title: t.decline }],
  });
}

/** A browser wants something to be shown for every message, so the ringing is replaced and not only removed. */
async function stop({ kind, call, device, language }) {
  if (!await known({ call, device })) await show(texts[language][kind], { call, device }, language, { silent: true });
}

const tagOf = (call) => `call-${call}`;

/** until: as long as it rings, and only then a press answers. */
const show = (title, data, lang, options) => registration.showNotification(title, { tag: tagOf(data.call), icon: "/icon-192.png", lang, data, ...options });

/** The windows of neoEpyks, the one that was used last comes first. */
const pages = async () => (await clients.matchAll({ type: "window", includeUncontrolled: true })).filter(({ url }) => new URL(url).pathname === "/");

/** Whether a page that the person sees tells them enough about a call. Not every page answers. */
async function known(call) {
  const visible = (await pages()).filter(({ visibilityState }) => visibilityState === "visible");
  if (visible.length === 0) return false;
  return new Promise((resolve) => {
    let open = visible.length;
    for (const page of visible) {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = ({ data }) => (data || --open === 0) && resolve(data);
      page.postMessage(call, [port2]);
    }
    setTimeout(resolve, 2000, false);
  });
}

// To wipe a notification away declines nothing.
self.addEventListener("notificationclick", (event) => {
  const { action, notification } = event;
  notification.close();
  event.waitUntil(action === "decline" ? decline(notification.data) : open(notification.data));
});

/** The page decides whether the call can still be answered. Nothing about it stands in the address: a link must never open a microphone. */
async function open({ call, device, until }) {
  const [last] = await pages();
  const page = await (last ? last.focus() : clients.openWindow("/"));
  if (until) page?.postMessage({ call, device });
}

/** For the server this is a window of its own, which cannot end a call that another window has. */
async function decline({ call, device, until }) {
  const body = JSON.stringify({ page: crypto.randomUUID().replaceAll("-", ""), attempt: 1 });
  const done = () => fetch(`/api/calls/${call}/end`, { method: "POST", headers: { device }, body, signal: AbortSignal.timeout(10_000) })
    .then(({ status }) => status < 500, () => false);
  // Until the server knows it, the other person waits.
  while (!await done() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 1000));
}
