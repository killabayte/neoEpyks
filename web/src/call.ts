import {
  ConnectionError,
  ConnectionErrorReason,
  DisconnectReason,
  Room,
  RoomEvent,
  Track,
  createLocalAudioTrack,
  type Participant,
} from "livekit-client";

export type Problem = "no-link" | "link" | "microphone" | "network" | "elsewhere";

export interface Person {
  id: string;
  name: string;
  me: boolean;
  speaking: boolean;
  muted: boolean;
}

export type CallView =
  | { phase: "ready"; name: string }
  | { phase: "joining" }
  | { phase: "live"; people: Person[]; muted: boolean; reconnecting: boolean; since: number }
  | { phase: "left" }
  | { phase: "problem"; problem: Problem };

/** One voice call. The screens only see CallView and never touch LiveKit. */
export class Call {
  view: CallView;
  #room: Room | undefined;
  #since = 0;
  #reconnecting = false;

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
    room.on(RoomEvent.TrackSubscribed, (track) => {
      if (track.kind === Track.Kind.Audio) document.body.append(track.attach());
      update();
    });
    room.on(RoomEvent.TrackUnsubscribed, (track) => {
      for (const element of track.detach()) element.remove();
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
    void room?.disconnect();
  }

  #showLive(): void {
    const room = this.#room;
    if (!room || this.#since === 0) return;
    const person = (p: Participant): Person => ({
      id: p.identity,
      name: p.name || p.identity,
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
    });
  }

  #show(view: CallView): void {
    this.view = view;
    this.changed(view);
  }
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
