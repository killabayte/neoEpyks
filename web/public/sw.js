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

/** What is under way for each call. The next step waits for the last one, so what is shown at the end is what came last. */
const steps = new Map();
/** The calls among them that are over. Only a help: the server says it too. */
const over = new Set();
const end = (call) => steps.has(call) && over.add(call);

function inOrder(call, act) {
  const step = (steps.get(call) ?? Promise.resolve()).then(act);
  const last = step.catch(console.error).then(() => {
    if (steps.get(call) !== last) return;
    steps.delete(call);
    over.delete(call);
  });
  steps.set(call, last);
  return step;
}

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("push", (event) => {
  const word = event.data.json();
  if (word.kind !== "ring") end(word.call);
  const done = inOrder(word.call, () => (word.kind === "ring" ? ring(word) : stop(word)));
  // As soon as this ends, Chrome looks for what is shown. macOS can still say that there is nothing. Then Chrome adds a notice of its
  // own and ends the helper that gets the presses, and a press on the notification does nothing.
  event.waitUntil(done.finally(() => new Promise((resolve) => setTimeout(resolve, 1000))));
});

// The person has answered or declined on a page of this browser, and the server tells only the others.
self.addEventListener("message", ({ data }) => end(data));

async function ring({ call, device, language }) {
  if (await known({ call, device })) return;
  // The message can be late, so the server says whether it still rings, and who calls.
  const asked = Date.now();
  const now = await fetch(`/api/calls/${call}/ring`, { headers: { device }, signal: AbortSignal.timeout(10_000) })
    .then((answer) => (answer.ok ? answer.json() : undefined)).catch(() => {});
  const t = texts[language];
  const shown = await inTurn(() => registration.getNotifications()).catch(() => []);
  if (!now) {
    // It is over, or nobody knows. The word that says why can have come before this one.
    if (!shown.some(({ tag }) => tag === tagOf(call))) await show("neoEpyks", { call, device }, language, { body: t.look, silent: true });
    return;
  }
  // A person has only one call at a time, so whatever rang before this one is over. The word about that can have got lost.
  for (const notification of shown) if (notification.data.until && notification.data.at < asked) notification.close();
  const { caller, group, name, left } = now;
  await show(t.calls(caller), { call, device, until: asked + left }, language, {
    body: group ? `${name ?? t.group} · ${t.press}` : t.press,
    requireInteraction: true, // or a computer takes it away after a few seconds
    vibrate: [400, 200, 400, 200, 600],
    actions: [{ action: "answer", title: t.answer }, { action: "decline", title: t.decline }],
  });
}

/** A browser wants something to be shown for every message, so the ringing is replaced and not only removed. */
async function stop({ kind, call, device, language }) {
  if (!await known({ call, device })) await show(texts[language][kind], { call, device }, language, { silent: true });
}

const tagOf = (call) => `call-${call}`;

/** See notifications() in alerts.ts. */
const inTurn = (act) => navigator.locks.request("notifications", act);

/**
 * Only the person who turned the notifications on learns something about a call. A page can take that back at any moment, but not
 * between the look at the choice and the notification. Then it removes what was shown until then. until: as long as it rings. Only a
 * notification that has it answers.
 */
const show = (title, { call, device, until }, lang, options) => inTurn(() => navigator.locks.request("choice", async () => {
  const chosen = await caches.match("/choice").then((choice) => choice?.text()).catch(() => {});
  if (until && over.has(call)) return; // what became of it comes next, or the person knows
  const at = Date.now();
  const all = chosen === device && !(until <= at);
  await registration.showNotification(all ? title : "neoEpyks", {
    tag: tagOf(call), icon: "/icon-192.png", lang,
    ...(all ? { data: { call, device, at, until }, ...options } : { data: { call, device, at }, body: texts[lang].look, silent: true }),
  });
}));

/** The windows of neoEpyks, the one that was used last comes first. */
const pages = async () => (await clients.matchAll({ type: "window", includeUncontrolled: true })).filter(({ url }) => new URL(url).pathname === "/");
const visible = ({ visibilityState }) => visibilityState === "visible";

/** Not every page answers: it can hang, or be older than this program. */
const ask = (page, word, patience) => new Promise((resolve) => {
  const { port1, port2 } = new MessageChannel();
  const settle = (answer) => {
    clearTimeout(timer);
    port1.close();
    resolve(answer);
  };
  const timer = setTimeout(settle, patience, false);
  port1.onmessage = ({ data }) => settle(data);
  page.postMessage(word, [port2]);
});

/** Whether a page that the person sees tells them enough about a call. */
async function known(call) {
  const answers = (await pages()).filter(visible).map(async (page) => await ask(page, { kind: "check", ...call }, 2000) || Promise.reject());
  return Promise.any(answers).then(() => true, () => false);
}

// To wipe a notification away declines nothing.
self.addEventListener("notificationclick", (event) => {
  const { action, notification } = event;
  if (action === "decline") {
    notification.close();
    event.waitUntil(decline(notification.data));
  } else {
    // If no page comes, the person can press again.
    event.waitUntil(open(notification.data).then((came) => came && notification.close()));
  }
});

/** The page decides whether the call can still be answered. Nothing about it stands in the address: a link must never open a microphone. */
async function open({ call, device, until }) {
  const at = Date.now();
  let last;
  for (const page of await pages()) {
    // One that is out of sight can be asleep, and only focus() wakes it.
    if (visible(page) && !await ask(page, { kind: "here" }, 500)) continue;
    last = page;
    break;
  }
  // For one press the browser does only one of these.
  const page = await (last ? last.focus() : clients.openWindow("/"));
  // To wake up or to load takes a while. The notification stays until then.
  if (!page || !await ask(page, { kind: "here" }, 30_000)) return false;
  if (Date.now() < until) page.postMessage({ kind: "answer", call, device, until, at });
  return true;
}

/** For the server this is a window of its own, which cannot end a call that another window has. */
async function decline({ call, device, until }) {
  const body = JSON.stringify({ page: crypto.randomUUID().replaceAll("-", ""), attempt: 1 });
  const done = (left) => fetch(`/api/calls/${call}/end`, { method: "POST", headers: { device }, body, signal: AbortSignal.timeout(Math.min(10_000, left)) })
    .then(({ status }) => status < 500 && ![408, 425, 429].includes(status), () => false);
  // Until the server knows it, the other person waits.
  for (let left; (left = until - Date.now()) > 0 && !await done(left);) await new Promise((resolve) => setTimeout(resolve, 1000));
}
