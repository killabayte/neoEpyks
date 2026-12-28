import {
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

export interface Person {
  id: string;
  name: string;
  me: boolean;
  speaking: boolean;
  muted: boolean;
}

/** A screen that somebody else in the call is showing. */
export interface SharedScreen {
  name: string;
  video: MediaStreamTrack;
}

/** My own screen. "unsupported": this browser cannot capture one. */
export type MyScreen = "off" | "on" | "failed" | "unsupported";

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

/** The sound and the screens of one call. The pages only see CallView and never touch LiveKit. */
export class Call {
  view: CallView = { phase: "connecting" };
  #microphone: LocalAudioTrack | undefined;
  #over = false;
  #room: Room | undefined;
  #joined = false;
  #since = 0;
  #reconnecting = false;
  /** Screens of the others. LiveKit still lists a track while it announces that the track is gone. */
  #screens = new Map<RemoteTrack, SharedScreen>();
  #choosing = false;
  #capture: LocalTrack | undefined;
  #captureFailed = false;

  /** lost: the connection broke for good, or another window of this browser took the call over. */
  constructor(
    private readonly changed: () => void,
    private readonly lost: (elsewhere: boolean) => void,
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

  /** Comes into the room, where nobody hears this person yet. */
  async join(grant: string): Promise<boolean> {
    this.#show({ phase: "connecting" });
    const room = new Room();
    this.#room = room;
    this.#listen(room);
    try {
      await room.connect(location.origin, grant);
    } catch {
      return this.#over;
    }
    this.#joined = true;
    return true;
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
    if (!room || this.#choosing || this.#capture) return;
    this.#choosing = true;
    this.#captureFailed = false;
    this.#showLive();
    let capture: LocalTrack | undefined;
    try {
      [capture] = await room.localParticipant.createScreenTracks({
        video: { displaySurface: "window" },
        selfBrowserSurface: "exclude",
        // Sharp letters matter, smooth movement does not.
        contentHint: "detail",
        resolution: { width: 1920, height: 1080, frameRate: 15 },
      });
      // While the picker was open the call may have ended, or somebody else may have started.
      if (!capture || this.#room !== room || this.#screens.size > 0) return capture?.stop();
      this.#capture = capture;
      capture.on(TrackEvent.Ended, () => this.stopScreen());
      this.#showLive();
      // Only the full size. By default LiveKit adds a half-size copy, and on a dip in bandwidth
      // the browser sends just that one for many seconds: nobody can read it.
      await room.localParticipant.publishTrack(capture, { simulcast: false });
      // It may have been stopped before it was published.
      if (this.#capture !== capture) await room.localParticipant.unpublishTrack(capture);
    } catch (error) {
      capture?.stop();
      // Stopped or left in the meantime: nothing to report.
      if (this.#room !== room || this.#capture !== capture) return;
      this.#capture = undefined;
      this.#captureFailed = !cancelled(error);
      this.#showLive();
    } finally {
      this.#choosing = false;
    }
  }

  /** Also runs when the shared window is closed or the browser's own button ends the capture. */
  stopScreen(): void {
    const capture = this.#capture;
    if (!capture) return;
    this.#capture = undefined;
    capture.stop();
    // If it is still being published, showScreen() deals with the outcome.
    this.#room?.localParticipant.unpublishTrack(capture).catch(() => {});
    this.#showLive();
  }

  leave(): void {
    this.#over = true;
    this.#microphone?.stop();
    this.#capture?.stop();
    this.#capture = undefined;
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
    ] as const) {
      room.on(event, update);
    }
    room.on(RoomEvent.TrackSubscribed, (track, _, person) => {
      if (track.kind === Track.Kind.Audio) document.body.append(track.attach());
      else if (this.#room === room) this.#screens.set(track, { name: nameOf(person), video: track.mediaStreamTrack });
      update();
    });
    room.on(RoomEvent.TrackUnsubscribed, (track) => {
      for (const element of track.detach()) element.remove();
      this.#screens.delete(track);
      update();
    });
    room.on(RoomEvent.Reconnecting, () => {
      this.#reconnecting = true;
      update();
    });
    room.on(RoomEvent.Reconnected, () => {
      this.#reconnecting = false;
      update();
    });
    room.on(RoomEvent.Disconnected, (reason) => {
      // When the page is closed or loaded again, the server gives it time to come back.
      if (this.#over || reason === DisconnectReason.CLIENT_INITIATED) return;
      const elsewhere = reason === DisconnectReason.DUPLICATE_IDENTITY;
      // While joining, connect() itself reports any other failure.
      if (elsewhere || this.#joined) this.lost(elsewhere);
    });
  }

  #showLive(): void {
    const room = this.#room;
    if (!room || this.#since === 0) return;
    const person = (p: Participant): Person => ({
      id: p.identity,
      name: nameOf(p),
      me: p === room.localParticipant,
      speaking: p.isSpeaking && p.isMicrophoneEnabled,
      muted: !p.isMicrophoneEnabled,
    });
    this.#show({
      phase: "live",
      people: [room.localParticipant, ...room.remoteParticipants.values()].map(person),
      muted: !room.localParticipant.isMicrophoneEnabled,
      reconnecting: this.#reconnecting,
      since: this.#since,
      screen: this.#screens.values().next().value,
      myScreen: this.#capture ? "on" : !canCapture ? "unsupported" : this.#captureFailed ? "failed" : "off",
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
