import {
  ConnectionQuality,
  ConnectionState,
  DisconnectReason,
  Room,
  RoomEvent,
  Track,
  TrackEvent,
  createLocalAudioTrack,
  type LocalAudioTrack,
  type LocalTrack,
  type Participant,
  type RemoteTrack,
} from "livekit-client";
import { random } from "./household";

export interface Person {
  /** Their device. In a group their account. */
  id: string;
  /** Not known in a group: the page knows the names of its members. */
  name?: string;
  me: boolean;
  speaking: boolean;
  muted: boolean;
  /** In a group: it still rings for them, or they are on their way in or back. */
  state?: "rings" | "connecting";
}

/** A screen that somebody else in the call is showing. */
export interface SharedScreen {
  name: string;
  video: MediaStreamTrack;
}

/** My own screen. "asking": captured, but nobody sees it yet. "unsupported": this browser cannot capture one. */
export type MyScreen = "off" | "asking" | "on" | "failed" | "unsupported";

export type CallView =
  | { phase: "connecting" }
  | { phase: "calling" }
  | {
      phase: "live";
      people: Person[];
      muted: boolean;
      reconnecting: boolean;
      since: number;
      screen: SharedScreen | undefined;
      myScreen: MyScreen;
    };

/** One press on "Show my screen", until that screen is gone. */
interface Showing {
  id: string;
  /** The last screen that was shown when the person pressed the button. If another one begins meanwhile, that one wins. */
  after: string;
  capture?: LocalTrack;
  /** Ends the wait for the server's answer. */
  settle?: (turn: Turn) => void;
  /** The server gave this person the turn, so the others may see the screen. */
  mine: boolean;
}

type Turn = "mine" | "taken" | "unknown";

/** Asks the server for the turn, or gives it back. */
export interface Turns {
  take(show: string, after: string): Promise<Turn>;
  giveBack(show: string): void;
}

/** The sound and the screens of one call. The pages only see CallView and never touch LiveKit. */
export class Call {
  view: CallView = { phase: "connecting" };
  #microphone: LocalAudioTrack | undefined;
  #over = false;
  #room: Room | undefined;
  #joined = false;
  #since = 0;
  /** Screens of the others by the ID of their showing. LiveKit still lists a track while it announces that it is gone. */
  #screens = new Map<string, SharedScreen & { track: RemoteTrack; person: Participant }>();
  /** The others in the call of a group, as the server says. */
  #others: { id: string; participant?: string }[] | undefined;
  /** What the server said last: the last screen that was shown, and whether the other person shows it now. */
  latest = "";
  #watching = false;
  #choosing = false;
  #showing: Showing | undefined;
  #captureFailed = false;

  /** lost: the connection broke for good, or another window of this browser took the call over. */
  constructor(
    private readonly changed: () => void,
    private readonly lost: (elsewhere: boolean) => void,
    private readonly turns: Turns,
  ) {}

  /** Asks for the microphone. Must begin in the click handler: browsers tie it and the sound to a user's action. */
  async prepare(): Promise<boolean> {
    try {
      this.#microphone = await createLocalAudioTrack();
    } catch {
      return false;
    }
    if (this.#over) this.#microphone.stop();
    return true;
  }

  ring(): void {
    this.#show({ phase: "calling" });
  }

  /**
   * Comes into the room, where nobody hears this person yet. "signal": LiveKit did not answer or refused.
   * "media": it let the person in, but sound finds no way through the network.
   */
  async join(grant: string): Promise<"joined" | "stopped" | "signal" | "media"> {
    this.#show({ phase: "connecting" });
    const room = new Room();
    this.#room = room;
    this.#listen(room);
    let signalled = false;
    room.once(RoomEvent.SignalConnected, () => void (signalled = true));
    try {
      await room.connect(location.origin, grant);
    } catch {
      if (this.#over) return "stopped";
      return signalled ? "media" : "signal";
    }
    if (this.#over) return "stopped";
    this.#joined = true;
    return "joined";
  }

  async speak(muted: boolean): Promise<boolean> {
    try {
      if (muted) await this.#microphone!.mute();
      await this.#room?.localParticipant.publishTrack(this.#microphone!);
    } catch {
      return this.#over;
    }
    if (this.#over) return true;
    this.#since = Date.now();
    this.#showLive();
    return true;
  }

  async setMuted(muted: boolean): Promise<void> {
    await this.#room?.localParticipant.setMicrophoneEnabled(!muted);
    this.#showLive();
  }

  /** Must run in the click handler: the browser opens its picker only after a user's action. */
  async showScreen(): Promise<void> {
    const room = this.#room;
    if (!room || this.#choosing || this.#showing) return;
    const showing: Showing = { id: random(16), after: this.latest, mine: false };
    // Whatever ends the showing removes it from here, and each step below looks whether it is still there.
    const over = () => this.#showing !== showing;
    this.#showing = showing;
    this.#choosing = true;
    this.#captureFailed = false;
    this.#showLive();
    try {
      const [capture] = await room.localParticipant.createScreenTracks({
        video: { displaySurface: "window" },
        selfBrowserSurface: "exclude",
        // Sharp letters matter, smooth movement does not.
        contentHint: "detail",
        resolution: { width: 1920, height: 1080, frameRate: 15 },
      }).finally(() => (this.#choosing = false));
      if (over()) return capture?.stop();
      if (!capture) return this.#end(showing);
      showing.capture = capture;
      capture.on(TrackEvent.Ended, () => this.#end(showing));
      this.#showLive();

      const turn = await new Promise<Turn>((resolve) => {
        showing.settle = resolve;
        void this.turns.take(showing.id, showing.after).then((turn) => {
          if (turn === "mine" && this.latest === showing.after) {
            this.latest = showing.id;
            this.#watching = false;
            this.#showLive();
          }
          // The capture ended meanwhile, perhaps before the server gave it the turn.
          if (turn !== "taken" && over()) this.turns.giveBack(showing.id);
          resolve(turn);
        });
      });
      if (over() || turn !== "mine") return this.#end(showing, turn === "unknown");
      showing.mine = true;
      this.#showLive();
      // The others find it by its name. Only the full size: by default LiveKit adds a half-size copy, and on a dip in
      // bandwidth the browser sends just that one for many seconds, and nobody can read it.
      await room.localParticipant.publishTrack(capture, { name: showing.id, simulcast: false });
      // It may have ended before it was published.
      if (over()) await room.localParticipant.unpublishTrack(capture);
    } catch (error) {
      this.#end(showing, !cancelled(error));
    }
  }

  stopScreen(): void {
    if (this.#showing) this.#end(this.#showing);
  }

  /** What the server says about the turns, and in a group about the others. The IDs of screens never come back, so an ID that is neither old nor new is a later one. */
  follow(show: string, presenter: "me" | "other" | undefined, others?: { id: string; participant?: string }[]): void {
    this.#others = others;
    this.latest = show;
    this.#watching = presenter === "other";
    const showing = this.#showing;
    // The request for it reached the server after this page had given up.
    if (presenter === "me" && show !== showing?.id) this.turns.giveBack(show);
    if (showing && show !== showing.after) {
      if (show === showing.id && presenter === "me") showing.settle?.("mine"); // perhaps the answer got lost
      else this.#end(showing);
    }
    this.#showLive();
  }

  /** Also runs when the shared window is closed or the browser's own button ends the capture. */
  #end(showing: Showing, failed = false): void {
    if (this.#showing !== showing) return;
    this.#showing = undefined;
    this.#captureFailed = failed;
    showing.settle?.("taken");
    const { capture } = showing;
    if (capture) {
      capture.stop();
      this.turns.giveBack(showing.id);
      // If it is still being published, showScreen() deals with the outcome.
      this.#room?.localParticipant.unpublishTrack(capture).catch(() => {});
    }
    this.#showLive();
  }

  leave(): void {
    this.#over = true;
    this.#microphone?.stop();
    this.#showing?.capture?.stop();
    this.#showing = undefined;
    this.#screens.clear();
    const room = this.#room;
    this.#room = undefined;
    void room?.disconnect();
  }

  #listen(room: Room): void {
    const update = () => this.#showLive();
    for (const event of [
      RoomEvent.ParticipantConnected,
      RoomEvent.ParticipantDisconnected,
      RoomEvent.ActiveSpeakersChanged,
      RoomEvent.TrackMuted,
      RoomEvent.TrackUnmuted,
      RoomEvent.ConnectionQualityChanged,
      RoomEvent.SignalReconnecting,
      RoomEvent.Reconnected,
    ] as const) {
      room.on(event, update);
    }
    room.on(RoomEvent.TrackSubscribed, (track, { trackName }, person) => {
      if (track.kind === Track.Kind.Audio) document.body.append(track.attach());
      else if (this.#room === room) {
        this.#screens.set(trackName, { name: nameOf(person), video: track.mediaStreamTrack, track, person });
      }
      update();
    });
    room.on(RoomEvent.TrackUnsubscribed, (track, { trackName }) => {
      for (const element of track.detach()) element.remove();
      if (this.#screens.get(trackName)?.track === track) this.#screens.delete(trackName);
      update();
    });
    room.on(RoomEvent.Reconnecting, () => {
      // LiveKit would show the screen again by itself later. That needs a new action of the person.
      this.stopScreen();
      update();
    });
    room.on(RoomEvent.Disconnected, (reason) => {
      // When the page is closed or loaded again, the server gives it time to come back.
      if (this.#over || reason === DisconnectReason.CLIENT_INITIATED) return;
      const elsewhere = reason === DisconnectReason.DUPLICATE_IDENTITY || reason === DisconnectReason.PARTICIPANT_REMOVED;
      // While joining, connect() itself reports any other failure.
      if (elsewhere || this.#joined) this.lost(elsewhere);
    });
  }

  #showLive(): void {
    const room = this.#room;
    if (!room) return;
    const others = [...room.remoteParticipants.values()];
    // In a group nobody is heard who is not in the call for the server, also if LiveKit still lets them speak.
    for (const p of others) {
      const stranger = this.#others !== undefined && !this.#others.some(({ participant }) => participant === p.identity);
      for (const { track } of p.audioTrackPublications.values()) {
        for (const element of track?.attachedElements ?? []) element.muted = stranger;
      }
    }
    if (this.#since === 0) return;
    const person = (p: Participant): Person => ({
      id: p.identity,
      name: nameOf(p),
      me: p === room.localParticipant,
      speaking: p.isSpeaking && p.isMicrophoneEnabled,
      muted: !p.isMicrophoneEnabled,
    });
    const lost = (p: Participant) => p.connectionQuality === ConnectionQuality.Lost;
    // In a group the server knows who belongs here, and one person's trouble is not everybody's.
    const group = this.#others?.map(({ id, participant }): Person => {
      const p = participant === undefined ? undefined : room.remoteParticipants.get(participant);
      if (p && !lost(p)) return { ...person(p), id };
      return { id, me: false, speaking: false, muted: false, state: participant === undefined ? "rings" : "connecting" };
    });
    const screen = this.#watching && !this.#showing?.mine ? this.#screens.get(this.latest) : undefined;
    this.#show({
      phase: "live",
      people: group ? [...group, person(room.localParticipant)] : [room.localParticipant, ...others].map(person),
      muted: !room.localParticipant.isMicrophoneEnabled,
      // LiveKit says it of the other person long before it gives them up.
      reconnecting: room.state !== ConnectionState.Connected || !group && others.some(lost),
      since: this.#since,
      // When LiveKit loses somebody, the picture stands still for a while before the track is gone.
      screen: screen && lost(screen.person) ? undefined : screen,
      myScreen: this.#showing?.mine ? "on" : this.#showing?.capture ? "asking"
        : !canCapture ? "unsupported" : this.#captureFailed ? "failed" : "off",
    });
  }

  #show(view: CallView): void {
    if (this.#over) return;
    this.view = view;
    this.changed();
  }
}

const canCapture = navigator.mediaDevices?.getDisplayMedia !== undefined;

/** A closed picker and a refusal of the operating system have the same name; only the message of Chrome tells them apart. */
function cancelled(error: unknown): boolean {
  return error instanceof DOMException && error.name === "NotAllowedError" && !error.message.includes("system");
}

function nameOf(person: Participant): string {
  return person.name || person.identity;
}
