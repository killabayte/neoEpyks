import type { Problem } from "./call";

const en = {
  greeting: (name: string) => `Hello, ${name}`,
  invited: "You are invited to a voice call.",
  join: "Join the call",
  joining: "Connecting…",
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
  screenUnsupported: "You can view shared screens here. To show yours, join from a computer.",
  screenFailed: "Couldn’t show your screen. Check screen recording permissions and try again.",
  leave: "Leave",
  reconnecting: "The connection is weak. Reconnecting…",
  left: "You left the call.",
  again: "Join again",
  retry: "Try again",
  problems: {
    "no-link": ["This page needs a link", "Open the link that you were given."],
    link: ["This link no longer works", "Ask for a new one."],
    microphone: ["The microphone is not available", "Allow the microphone for this page in the browser, or connect one, and try again."],
    network: ["The call did not connect", "Check the internet connection and try again."],
    elsewhere: ["The call moved", "This link was opened in another window, and the call continues there."],
  } satisfies Record<Problem, [title: string, advice: string]>,
};

export type Texts = typeof en;

const ru: Texts = {
  greeting: (name) => `Здравствуйте, ${name}`,
  invited: "Вас пригласили в голосовой звонок.",
  join: "Присоединиться к звонку",
  joining: "Соединяем…",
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
  screenUnsupported: "Здесь можно увидеть экран собеседника. Чтобы показать свой, зайдите с компьютера.",
  screenFailed: "Не удалось показать экран. Проверьте разрешение на запись экрана и попробуйте ещё раз.",
  leave: "Завершить",
  reconnecting: "Связь слабая. Восстанавливаем…",
  left: "Вы вышли из звонка.",
  again: "Присоединиться снова",
  retry: "Попробовать ещё раз",
  problems: {
    "no-link": ["Нужна ссылка", "Откройте ссылку, которую вам прислали."],
    link: ["Эта ссылка больше не работает", "Попросите новую."],
    microphone: ["Микрофон недоступен", "Разрешите микрофон для этой страницы в браузере или подключите его и попробуйте ещё раз."],
    network: ["Соединиться не удалось", "Проверьте интернет и попробуйте ещё раз."],
    elsewhere: ["Звонок в другом окне", "Эту ссылку открыли в другом окне, звонок продолжается там."],
  },
};

const all: Record<string, Texts> = { en, ru };

/** The first language of the browser that we speak. */
export const language = navigator.languages.map((l) => l.slice(0, 2)).find((l) => l in all) ?? "en";
export const t = all[language]!;
