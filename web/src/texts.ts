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

const uk: Texts = {
  greeting: (name) => `Вітаємо, ${name}`,
  invited: "Вас запросили до голосового дзвінка.",
  join: "Приєднатися до дзвінка",
  joining: "З’єднуємо…",
  allowMicrophone: "Якщо браузер запитає, дозвольте мікрофон.",
  privacy:
    "Ця пробна версія шифрує дані під час передавання, але не використовує наскрізного шифрування, тому той, хто керує сервером, може читати ваші повідомлення, чути ваші дзвінки й бачити екрани, які ви показуєте.",
  waiting: "Чекаємо на співрозмовника…",
  you: "ви",
  muted: "мікрофон вимкнено",
  mute: "Вимкнути мікрофон",
  unmute: "Увімкнути мікрофон",
  leave: "Завершити",
  reconnecting: "Зв’язок слабкий. Відновлюємо…",
  left: "Ви вийшли з дзвінка.",
  again: "Приєднатися знову",
  retry: "Спробувати ще раз",
  problems: {
    "no-link": ["Потрібне посилання", "Відкрийте посилання, яке вам надіслали."],
    link: ["Це посилання вже не діє", "Попросіть нове."],
    microphone: ["Мікрофон недоступний", "Дозвольте мікрофон для цієї сторінки у браузері або під’єднайте його та спробуйте ще раз."],
    network: ["З’єднатися не вдалося", "Перевірте інтернет і спробуйте ще раз."],
    elsewhere: ["Дзвінок в іншому вікні", "Це посилання відкрили в іншому вікні, дзвінок триває там."],
  },
};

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

const all: Record<string, Texts> = { en, uk, ru };

/** The first language of the browser that we speak. */
export const language = navigator.languages.map((l) => l.slice(0, 2)).find((l) => l in all) ?? "en";
export const t = all[language]!;
