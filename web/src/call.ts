import {
  ConnectionError,
  ConnectionErrorReason,
  DisconnectReason,
  Room,
  RoomEvent,
  Track,
  TrackEvent,
  createLocalAudioTrack,
  type LocalTrack,
  type Participant,
  type RemoteTrack,
} from "livekit-client";

export type Problem = "no-link" | "link" | "microphone" | "network" | "elsewhere";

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
  | { phase: "ready"; name: string }
  | { phase: "joining" }
  | {
      phase: "live";
      people: Person[];
      muted: boolean;
      reconnecting: boolean;
      since: number;
      screen: SharedScreen | undefined;
      myScreen: MyScreen;
    }
  | { phase: "left" }
  | { phase: "problem"; problem: Problem };

/** One voice call. The screens only see CallView and never touch LiveKit. */
export class Call {
  view: CallView;
  #room: Room | undefined;
  #since = 0;
  #reconnecting = false;
  /** Screens of the others. LiveKit still lists a track while it announces that the track is gone. */
  #screens = new Map<RemoteTrack, SharedScreen>();
  #choosing = false;
  #capture: LocalTrack | undefined;
  #captureFailed = false;

  constructor(
    private readonly grant: string,
    private readonly changed: (view: CallView) => void,
  ) {
    const name = nameIn(grant);
    this.view = name === undefined ? { phase: "problem", problem: "no-link" } : { phase: "ready", name };
  }

  /** Must run in the click handler: browsers tie sound and the microphone to a user's action. */
  async join(): Promise<void> {
    if (this.view.phase === "joining" || this.view.phase === "live") return;
    this.#show({ phase: "joining" });

    // The microphone comes first, so nobody sits in a call that cannot hear them.
    let microphone;
    try {
      microphone = await createLocalAudioTrack();
    } catch {
      return this.#show({ phase: "problem", problem: "microphone" });
    }

    const room = new Room();
    this.#room = room;
    this.#listen(room);
    try {
      await room.connect(location.origin, this.grant);
      await room.localParticipant.publishTrack(microphone);
      this.#since = Date.now();
      this.#showLive();
    } catch (error) {
      microphone.stop();
      this.#close();
      const refused = error instanceof ConnectionError && error.reason === ConnectionErrorReason.NotAllowed;
      this.#show({ phase: "problem", problem: refused ? "link" : "network" });
    }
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
    this.#close();
    this.#show({ phase: "left" });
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
      // While joining, connect() itself reports the failure.
      if (this.#room !== room || this.view.phase !== "live") return;
      this.#close();
      const elsewhere = reason === DisconnectReason.DUPLICATE_IDENTITY;
      this.#show({ phase: "problem", problem: elsewhere ? "elsewhere" : "network" });
    });
  }

  #close(): void {
    const room = this.#room;
    this.#room = undefined;
    this.#since = 0;
    this.#reconnecting = false;
    this.#screens.clear();
    this.#capture?.stop();
    this.#capture = undefined;
    this.#captureFailed = false;
    void room?.disconnect();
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
    this.view = view;
    this.changed(view);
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

/** Reads the name to greet; LiveKit checks the grant itself. */
function nameIn(grant: string): string | undefined {
  try {
    const part = grant.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/");
    const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), (c) => c.charCodeAt(0))));
    return typeof claims.name === "string" ? claims.name : undefined;
  } catch {
    return undefined;
  }
}
