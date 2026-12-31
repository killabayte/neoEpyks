import {
  ConnectionQuality,
  ConnectionState,
  DisconnectReason,
  Room,
  RoomEvent,
  Track,
  TrackEvent,
  VideoQuality,
  createLocalAudioTrack,
  type LocalAudioTrack,
  type LocalTrack,
  type Participant,
  type RemoteTrack,
} from "livekit-client";
import { Board } from "./board";
import { random } from "./household";

export interface Person {
  /** Their device. In a group their account. */
  id: string;
  /** Not known in a group: the page knows the names of its members. */
  name?: string;
  me: boolean;
  speaking: boolean;
  muted: boolean;
  /** The picture of their camera, if it is on. */
  camera?: MediaStreamTrack;
  /** In a group: it still rings for them, or they are on their way in or back. */
  state?: "rings" | "connecting";
}

/** A screen that somebody else in the call is showing. */
export interface SharedScreen {
  /** The ID of this showing. */
  show: string;
  name: string;
  video: MediaStreamTrack;
}

/** My own screen. "asking": captured, but nobody sees it yet. "unsupported": this browser cannot capture one. */
export type MyScreen = "off" | "asking" | "on" | "failed" | "unsupported";

/** My own camera. "asking": the browser asks the person. */
export type MyCamera = "off" | "asking" | "on" | "failed";

export type CallView =
  | { phase: "connecting" }
  | { phase: "calling" }
  | {
      phase: "live";
      people: Person[];
      muted: boolean;
      reconnecting: boolean;
      /** The browser does not play the others before somebody presses something on the page. */
      silent: boolean;
      since: number;
      screen: SharedScreen | undefined;
      myScreen: MyScreen;
      /** What I show myself, also while nobody sees it yet. */
      mine: { show: string; capture: MediaStreamTrack } | undefined;
      myCamera: MyCamera;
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
  /** Pictures of the others' cameras, for the same reason. */
  #cameras = new Map<Participant, RemoteTrack>();
  /** The others in the call of a group, as the server says. */
  #others: { id: string; participant?: string }[] | undefined;
  /** What the server said last: the last screen that was shown, and who shows it now, an account or "me". */
  latest = "";
  #presenter: string | undefined;
  #choosing = false;
  #showing: Showing | undefined;
  #captureFailed = false;
  /** What the hands of the others and my own do on the screen that this page sees, or shows itself. */
  readonly board = new Board((message, reliable) => {
    const room = this.#room;
    if (room?.state !== ConnectionState.Connected) return;
    room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(message)), { reliable, topic: "board" }).catch(() => {});
  });
  /** One press on "Turn on camera", until the camera is off. Without a track the browser still asks. sent: LiveKit has it. */
  #camera: { track?: MediaStreamTrack; sent?: boolean } | undefined;
  #cameraFailed = false;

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
    // A page sends only the sizes of its picture that somebody wants. Which ones, each page decides itself, see #showLive().
    const room = new Room({ adaptiveStream: false, dynacast: true });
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

  /** Not through the room: that would open another microphone while this one is not published. */
  async setMuted(muted: boolean): Promise<void> {
    await (muted ? this.#microphone!.mute() : this.#microphone!.unmute());
    this.#showLive();
  }

  /** LiveKit publishes the microphone anew after a long interruption, but it does not say if it could not. */
  async #speakAgain(room: Room): Promise<void> {
    const microphone = this.#microphone!;
    if (this.#over || this.#since === 0 || this.#isSent(microphone.mediaStreamTrack)) return;
    try {
      await microphone.restartTrack(); // after a failed publication the same capture track times out
      if (this.#over) return microphone.stop();
      await room.localParticipant.publishTrack(microphone);
      this.#showLive();
    } catch {
      if (!this.#over) this.lost(false); // nobody shall speak without being heard
    }
  }

  #isSent = (track: MediaStreamTrack | undefined): boolean => track !== undefined
    && [...this.#room?.localParticipant.trackPublications.values() ?? []].some((sent) => sent.track?.mediaStreamTrack === track);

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
            this.#presenter = "me";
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

  /**
   * Turns the camera on or off. The page opens it itself and not through LiveKit, which would open a camera that stopped
   * again by itself later. That needs a new action of the person.
   */
  async toggleCamera(): Promise<void> {
    if (this.#camera) return this.#endCamera(this.#camera);
    const room = this.#room;
    if (!room) return;
    const camera: { track?: MediaStreamTrack; sent?: boolean } = {};
    // As with a screen, each step looks whether the person has turned it off or left meanwhile.
    const over = () => this.#camera !== camera;
    this.#camera = camera;
    this.#cameraFailed = false;
    this.#showLive();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        // A phone that is held upright can turn the sides around.
        video: { facingMode: "user", width: { ideal: 1280, max: 1280 }, height: { ideal: 720, max: 1280 }, frameRate: { ideal: 24, max: 30 } },
      });
      const track = stream.getVideoTracks()[0]!;
      if (over()) return track.stop();
      camera.track = track;
      track.addEventListener("ended", () => this.#endCamera(camera, true));
      this.#showLive();
      // By default it is sent in several sizes, so that next to a document only the smallest one has to travel.
      await room.localParticipant.publishTrack(track, { source: Track.Source.Camera });
      camera.sent = true;
    } catch {
      this.#endCamera(camera, true);
    }
  }

  /** Also runs when the camera is unplugged or its permission taken back. */
  #endCamera(camera: { track?: MediaStreamTrack }, failed = false): void {
    if (this.#camera !== camera) return;
    this.#camera = undefined;
    this.#cameraFailed = failed;
    const { track } = camera;
    if (track) {
      track.stop();
      // If it is still being published, #listen() deals with the outcome.
      this.#room?.localParticipant.unpublishTrack(track).catch(() => {});
    }
    this.#showLive();
  }

  /**
   * What the server says about the turns, and in a group about the others. The presenter is an account, or "me" for this
   * window. The IDs of screens never come back, so an ID that is neither old nor new is a later one.
   */
  follow(show: string, presenter: string | undefined, others?: { id: string; participant?: string }[]): void {
    this.#others = others;
    this.latest = show;
    this.#presenter = presenter;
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
    removeEventListener("click", this.#startSound);
    this.#microphone?.stop();
    this.#showing?.capture?.stop();
    this.#showing = undefined;
    this.#camera?.track?.stop();
    this.#camera = undefined;
    this.#screens.clear();
    this.#cameras.clear();
    const room = this.#room;
    this.#room = undefined;
    void room?.disconnect();
  }

  /** With a press anywhere on the page the browser plays the others. If that fails, the next press tries again. */
  #startSound = (): void => {
    this.#room?.startAudio().catch(() => {});
    this.#showLive(); // LiveKit has also made those audible whom nobody shall hear
  };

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
    // The camera can be off again before LiveKit has published it. After a long interruption LiveKit also publishes everything anew.
    room.on(RoomEvent.LocalTrackPublished, ({ source, track }) => {
      if (source !== Track.Source.Camera || !track || track.mediaStreamTrack === this.#camera?.track) return;
      room.localParticipant.unpublishTrack(track).catch(() => {});
    });
    // Whoever came through a notification has not touched the page yet.
    room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
      if (!room.canPlaybackAudio && this.#room === room) addEventListener("click", this.#startSound);
      else removeEventListener("click", this.#startSound);
      update();
    });
    // It does not say if it could not do that. Nobody shall believe that the others see them.
    room.on(RoomEvent.Reconnected, () => {
      const camera = this.#camera;
      if (camera?.sent && !this.#isSent(camera.track)) this.#endCamera(camera, true);
      void this.#speakAgain(room);
    });
    room.on(RoomEvent.TrackSubscribed, (track, { trackName, source }, person) => {
      if (track.kind === Track.Kind.Audio) document.body.append(track.attach());
      else if (this.#room !== room) return;
      else if (source === Track.Source.Camera) this.#cameras.set(person, track);
      else if (source === Track.Source.ScreenShare) {
        this.#screens.set(trackName, { show: trackName, name: nameOf(person), video: track.mediaStreamTrack, track, person });
      }
      update();
    });
    room.on(RoomEvent.TrackUnsubscribed, (track, { trackName }, person) => {
      for (const element of track.detach()) element.remove();
      if (this.#cameras.get(person) === track) this.#cameras.delete(person);
      if (this.#screens.get(trackName)?.track === track) this.#screens.delete(trackName);
      update();
    });
    room.on(RoomEvent.DataReceived, (data, person, _, topic) => {
      if (topic !== "board" || !person || this.#room !== room) return;
      const who = this.#others ? this.#others.find(({ participant }) => participant === person.identity)?.id : person.identity;
      if (who === undefined) return;
      try {
        this.board.receive(who, JSON.parse(new TextDecoder().decode(data)));
      } catch {
        // not from a page of ours
      }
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
    for (const p of others) {
      // In a group nobody is heard who is not in the call for the server, also if LiveKit still lets them speak.
      const stranger = this.#others !== undefined && !this.#others.some(({ participant }) => participant === p.identity);
      for (const { track } of p.audioTrackPublications.values()) {
        for (const element of track?.attachedElements ?? []) element.muted = stranger;
      }
      // While anybody shows a document, the network is for the voices first, then for the document, and only then for faces.
      p.getTrackPublication(Track.Source.Camera)?.setVideoQuality(this.#presenter ? VideoQuality.LOW : VideoQuality.HIGH);
    }
    if (this.#since === 0) return;
    const lost = (p: Participant) => p.connectionQuality === ConnectionQuality.Lost;
    const person = (p: Participant): Person => {
      const me = p === room.localParticipant;
      return {
        id: p.identity,
        name: nameOf(p),
        me,
        speaking: p.isSpeaking && p.isMicrophoneEnabled,
        muted: me ? this.#microphone!.isMuted : !p.isMicrophoneEnabled,
        camera: me ? this.#camera?.track : lost(p) ? undefined : this.#cameras.get(p)?.mediaStreamTrack,
      };
    };
    // In a group the server knows who belongs here, and one person's trouble is not everybody's.
    const group = this.#others?.map(({ id, participant }): Person => {
      const p = participant === undefined ? undefined : room.remoteParticipants.get(participant);
      if (p && !lost(p)) return { ...person(p), id };
      return { id, me: false, speaking: false, muted: false, state: participant === undefined ? "rings" : "connecting" };
    });
    const watching = this.#presenter !== undefined && this.#presenter !== "me" && !this.#showing?.mine;
    const shown = watching ? this.#screens.get(this.latest) : undefined;
    // In a group it must come from the one whose turn it is.
    const from = this.#others?.find(({ id }) => id === this.#presenter)?.participant;
    const theirs = this.#others && shown?.person.identity !== from ? undefined : shown;
    // When LiveKit loses somebody, the picture stands still for a while before the track is gone.
    const screen = theirs && lost(theirs.person) ? undefined : theirs;
    const mine = this.#showing;
    this.board.on(screen ? screen.show : mine?.mine ? mine.id : undefined);
    this.#show({
      phase: "live",
      people: group ? [...group, person(room.localParticipant)] : [room.localParticipant, ...others].map(person),
      muted: this.#microphone!.isMuted,
      // LiveKit says it of the other person long before it gives them up.
      reconnecting: room.state !== ConnectionState.Connected || !this.#isSent(this.#microphone!.mediaStreamTrack) || !group && others.some(lost),
      silent: !room.canPlaybackAudio,
      since: this.#since,
      screen,
      myScreen: this.#showing?.mine ? "on" : this.#showing?.capture ? "asking"
        : !canCapture ? "unsupported" : this.#captureFailed ? "failed" : "off",
      mine: mine?.capture && { show: mine.id, capture: mine.capture.mediaStreamTrack },
      myCamera: this.#camera?.track ? "on" : this.#camera ? "asking" : this.#cameraFailed ? "failed" : "off",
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
