export interface Person {
  id: string;
  name: string;
}

/** Somebody else. */
interface Direct extends Person {
  /** The conversation with them, if there is one. */
  room?: string;
  unread: number;
  members?: undefined;
}

/** A conversation of several people. Its ID is that of its room and never the one of an account. */
export interface Group {
  id: string;
  /** Without one, it is called after the others in it. */
  name: string;
  room: string;
  unread: number;
  /** Everybody, also oneself. */
  members: Person[];
  /** The call that runs there now, and the accounts in it. */
  call?: { id: string; people: string[] };
}

/** An entry of the contacts. Whoever has members is a group. */
export type Contact = Direct | Group;

/** A call as this device sees it. */
export interface Ring {
  id: string;
  /** The other account, or the group. */
  contact: string;
  /** The account that began it. */
  caller: string;
  /** It rings for this person. */
  rings: boolean;
  /** For how many milliseconds more, when the server wrote this. */
  left?: number;
  /** Somebody answered. */
  answered: boolean;
  /** Which stay of a window in the call this is. Whoever takes the call from that window or ends it there names it. */
  place?: string;
  /** The window of this device that holds it. */
  page?: string;
  /** The last screen that somebody showed in it, empty at first. */
  show: string;
  /** The account that shows it now. */
  presenter?: string;
  /** Of a group: who is in the call, under which name LiveKit knows them, and for whom it still rings. */
  people?: { id: string; participant?: string }[];
}

export interface Home {
  /** Another one after every start of the server. Then it can lack messages that this page has seen. */
  run: string;
  me: Person;
  device: string;
  people: Contact[];
  call: Ring | null;
  /** The last answered call of this browser that is over, and the window that held it. interrupted: nobody hung up. */
  lastCall: { id: string; page: string; interrupted: boolean } | null;
  /** With this key the server signs what it sends to a closed page. */
  pushKey: string;
  /** When this window asked. What happened later is not in here. */
  asked: number;
  /** The person has just pressed Answer in the notification of the call that rings here. */
  pressed?: Press;
}

/** When somebody pressed Answer in a notification, and until when that counts, both as Date.now(). See stands(). */
export interface Press {
  at: number;
  until: number;
}

export interface Invitation {
  token: string;
  /** A further browser for somebody who is already known. */
  device: boolean;
}

/** After so many milliseconds without an answer something is wrong, and asking again is better than waiting. */
export const patience = 15_000;

/** This window. The server follows the one that holds a call. */
export const page = random(16);

export type Visit = Home | "outside" | "signed-out" | "unreachable";

/**
 * Every home renews the cookie. One that is late must not bring back who was signed in before, so nobody signs in while a home of
 * another tab is on its way.
 */
function inTurn<T>(mode: LockMode, act: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const signal = AbortSignal.timeout(patience); // for the wait and the request together
  return "locks" in navigator ? navigator.locks.request("session", { mode, signal }, () => act(signal)) : act(signal);
}

/** What this browser may see. "outside": nobody was ever signed in here. "signed-out": that ended. */
export async function visit(): Promise<Visit> {
  let asked = 0;
  try {
    const response = await inTurn("shared", (signal) => {
      asked = performance.now();
      return fetch("/api/home", { signal });
    });
    if (response.ok) {
      const home: Omit<Home, "asked"> = await response.json();
      return { ...home, people: home.people.map((contact) => called(contact, home.me)), asked };
    }
    if (response.status === 401) return "outside";
    if (response.status === 410) return "signed-out";
  } catch {
    // No connection.
  }
  return "unreachable";
}

/** A group without a name gets the names of the others, so everybody sees another one. */
const called = (contact: Contact, me: Person): Contact => !contact.members || contact.name ? contact
  : { ...contact, name: contact.members.filter(({ id }) => id !== me.id).map(({ name }) => name).join(", ") };

// Drawn once per page and never stored here. If an answer gets lost, the server recognises the repeated request.
const session = random(32);

export async function accept(invitation: Invitation, name: string): Promise<"in" | "refused" | "name" | "unreachable"> {
  try {
    const body = JSON.stringify({ invite: invitation.token, session, name });
    const { ok, status } = await inTurn("exclusive", (signal) => fetch("/api/join", { method: "POST", body, signal }));
    if (ok) return "in";
    if (status === 410) return "refused";
    if (status === 422) return "name";
  } catch {
    // No connection.
  }
  return "unreachable";
}

export function random(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
