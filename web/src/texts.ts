import type { Problem } from "./phone";

const en = {
  call: "Call",
  answer: "Answer",
  decline: "Decline",
  hangUp: "Hang up",
  incoming: "Incoming call",
  calling: "Calling…",
  connecting: "Connecting…",
  callingYou: (name: string) => `${name} is calling`,
  inCall: (name: string) => `In a call with ${name}`,
  returnToCall: "Return to the call",
  redial: "Call again",
  backToConversation: "Back to the conversation",
  ringsWhileOpen: "Calls ring only while this page is open.",
  missedCall: "Missed call",
  noAnswer: "No answer",
  youCancelled: "You cancelled the call",
  declined: "Declined",
  busy: "Busy",
  callLasted: (minutes: number, seconds: number) => `Call · ${minutes ? `${minutes} min ` : ""}${seconds} s`,
  allowMicrophone: "If the browser asks, allow the microphone.",
  privacy:
    "This pilot encrypts traffic in transit but does not use end-to-end encryption, so the server operator can read your messages, hear your calls and see shared screens.",
  waiting: "Waiting for the other person…",
  you: "you",
  muted: "microphone off",
  mute: "Mute",
  unmute: "Unmute",
  showScreen: "Show my screen",
  stopScreen: "Stop showing",
  screenOn: "You’re sharing your screen",
  screenOf: (name: string) => `${name}’s screen`,
  larger: "Larger",
  smaller: "Smaller",
  whole: "Whole page",
  full: "Full screen",
  exitFull: "Exit full screen",
  screenUnsupported: "You can view shared screens here. To show yours, call from a computer.",
  screenFailed: "Couldn’t show your screen. Check screen recording permissions and try again.",
  reconnecting: "Reconnecting…",
  retry: "Try again",
  invitation: "You are invited to neoEpyks",
  welcomeBack: "Welcome back",
  yourName: "Your name",
  accept: "Accept the invitation",
  continueHere: "Continue on this device",
  thisBrowser: "Open this link in the browser you want to use.",
  nameNeeded: "Enter a name of up to 40 characters.",
  joinFailed: "That did not work. Check the internet connection and try again.",
  contacts: "Contacts",
  nobodyElse: "Nobody else yet",
  newGroup: "New group",
  groupName: "Group name (optional)",
  howMany: (most: number) => `Choose 2 to ${most} people.`,
  createGroup: "Create group",
  welcome: (name: string) => `Welcome, ${name}!`,
  signedIn: "You’re signed in on this browser.",
  unread: "Unread messages:",
  back: "Back to contacts",
  history: "Messages",
  earlier: "Earlier messages",
  today: "Today",
  yesterday: "Yesterday",
  message: "Message",
  writeHere: "Type a message",
  send: "Send",
  notSentYet: "Not sent yet",
  notSent: "This message could not be sent.",
  discard: "Delete",
  unknownMessage: "Reload the page to see this message.",
  noHistory: "The messages could not be loaded.",
  problems: {
    "no-link": ["This page needs a link", "Open the link that you were given."],
    invitation: ["This link no longer works", "It has already been used or has expired. Open it in the browser where you joined, or ask for a new link."],
    "signed-out": ["You are signed out on this browser", "Ask for a new link to come back."],
    server: ["No connection to neoEpyks", "Try again in a moment."],
    microphone: ["The microphone is not available", "Allow the microphone for this page in the browser, or connect one, and call again."],
    network: ["The call was interrupted", "You can call again or send a message."],
    media: ["Couldn’t connect the call", "Try another network and call again. For example, switch from Wi-Fi to mobile data."],
    elsewhere: ["You’re already in a call on another device", "End that call first, then call from here."],
  } satisfies Record<Problem | "no-link" | "invitation" | "signed-out" | "server", [title: string, advice: string]>,
};

export type Texts = typeof en;

const ru: Texts = {
  call: "Позвонить",
  answer: "Ответить",
  decline: "Отклонить",
  hangUp: "Завершить",
  incoming: "Входящий звонок",
  calling: "Звоним…",
  connecting: "Соединяем…",
  callingYou: (name) => `Звонит ${name}`,
  inCall: (name) => `Идёт звонок: ${name}`,
  returnToCall: "Вернуться к звонку",
  redial: "Позвонить ещё раз",
  backToConversation: "Вернуться к\u00a0переписке",
  ringsWhileOpen: "Звонок слышен, только пока открыта эта страница.",
  missedCall: "Пропущенный звонок",
  noAnswer: "Нет ответа",
  youCancelled: "Вы отменили звонок",
  declined: "Звонок отклонён",
  busy: "Занято",
  callLasted: (minutes, seconds) => `Звонок · ${minutes ? `${minutes} мин ` : ""}${seconds} с`,
  allowMicrophone: "Если браузер спросит, разрешите микрофон.",
  privacy:
    "Эта пробная версия шифрует данные при передаче, но не использует сквозное шифрование, поэтому тот, кто управляет сервером, может читать ваши сообщения, слышать ваши звонки и видеть экраны, которые вы показываете.",
  waiting: "Ждём собеседника…",
  you: "вы",
  muted: "микрофон выключен",
  mute: "Выключить микрофон",
  unmute: "Включить микрофон",
  showScreen: "Показать экран",
  stopScreen: "Остановить показ",
  screenOn: "Вы показываете экран",
  screenOf: (name) => `Показывает ${name}`,
  larger: "Крупнее",
  smaller: "Мельче",
  whole: "Целиком",
  full: "Во весь экран",
  exitFull: "В окне",
  screenUnsupported: "Здесь можно увидеть экран собеседника. Чтобы показать свой, позвоните с компьютера.",
  screenFailed: "Не удалось показать экран. Проверьте разрешение на запись экрана и попробуйте ещё раз.",
  reconnecting: "Восстанавливаем связь…",
  retry: "Попробовать ещё раз",
  invitation: "Вас пригласили в neoEpyks",
  welcomeBack: "С возвращением",
  yourName: "Ваше имя",
  accept: "Принять приглашение",
  continueHere: "Продолжить на этом устройстве",
  thisBrowser: "Откройте эту ссылку в том браузере, которым будете пользоваться.",
  nameNeeded: "Введите имя не длиннее 40 знаков.",
  joinFailed: "Не получилось. Проверьте интернет и попробуйте ещё раз.",
  contacts: "Контакты",
  nobodyElse: "Пока никого нет",
  newGroup: "Новая группа",
  groupName: "Название группы (необязательно)",
  howMany: (most) => `Выберите от 2 до ${most} человек.`,
  createGroup: "Создать группу",
  welcome: (name) => `Здравствуйте, ${name}!`,
  signedIn: "Вы вошли в этом браузере.",
  unread: "Непрочитанных сообщений:",
  back: "Назад к контактам",
  history: "Переписка",
  earlier: "Более ранние сообщения",
  today: "Сегодня",
  yesterday: "Вчера",
  message: "Сообщение",
  writeHere: "Введите сообщение",
  send: "Отправить",
  notSentYet: "Ещё не отправлено",
  notSent: "Это сообщение не удалось отправить.",
  discard: "Удалить",
  unknownMessage: "Обновите страницу, чтобы увидеть это сообщение.",
  noHistory: "Не удалось загрузить сообщения.",
  problems: {
    "no-link": ["Нужна ссылка", "Откройте ссылку, которую вам прислали."],
    invitation: ["Эта ссылка больше не работает", "Её уже использовали, или её срок истёк. Откройте её в том браузере, в котором вы вошли, или попросите новую."],
    "signed-out": ["Вход в этом браузере отключён", "Чтобы вернуться, попросите новую ссылку."],
    server: ["Нет связи с neoEpyks", "Попробуйте ещё раз чуть позже."],
    microphone: ["Микрофон недоступен", "Разрешите микрофон для этой страницы в браузере или подключите его и позвоните ещё раз."],
    network: ["Звонок прервался", "Можно перезвонить или написать сообщение."],
    media: ["Не удалось соединиться", "Попробуйте сменить сеть и позвонить ещё раз. Например, переключитесь с Wi-Fi на мобильный интернет."],
    elsewhere: ["Вы уже говорите с другого устройства", "Сначала завершите тот звонок, потом позвоните отсюда."],
  },
};

const all = { en, ru };
type Language = keyof typeof all;
const known = (code: string | null): code is Language => code !== null && Object.hasOwn(all, code);

/** The person's own choice, else that of whoever invited them, else the first language of the browser that we speak. */
function choose(): Language {
  const saved = localStorage.getItem("language");
  if (known(saved)) return saved;
  const invited = new URLSearchParams(location.hash.slice(1)).get("language");
  if (known(invited)) {
    localStorage.setItem("language", invited);
    return invited;
  }
  return navigator.languages.map((code) => code.slice(0, 2)).find(known) ?? "en";
}

export const language = choose();
export const t: Texts = all[language];
export const other = language === "ru" ? ({ code: "en", name: "English" } as const) : ({ code: "ru", name: "Русский" } as const);

export function speak(code: Language): void {
  localStorage.setItem("language", code);
  location.reload();
}
