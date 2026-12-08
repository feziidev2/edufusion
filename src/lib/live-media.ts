export type LiveMediaOutput = {
  srcObject: MediaProvider | null;
  play: () => Promise<void> | void;
};

export type ConnectionMediaAction = "keep" | "reattach" | "remove";

/** The media action required when a peer connection changes state. */
export function connectionMediaAction(state: RTCPeerConnectionState): ConnectionMediaAction {
  if (state === "failed" || state === "closed") return "remove";
  if (state === "connected") return "reattach";
  return "keep";
}

/** True only for connection states that cannot recover on their own. */
export function isTerminalConnectionState(state: RTCPeerConnectionState): boolean {
  return connectionMediaAction(state) === "remove";
}

/** Attach the newest peer stream and ask the browser to start playback. */
export async function attachMediaStream(element: LiveMediaOutput, stream: MediaStream): Promise<void> {
  if (element.srcObject !== stream) element.srcObject = stream;
  await element.play();
}

/** Keep the newest track of each kind without dropping another kind. */
export function selectLatestRemoteTracks(
  current: readonly MediaStreamTrack[],
  incoming: readonly MediaStreamTrack[],
): MediaStreamTrack[] {
  const byKind = new Map<string, MediaStreamTrack>();
  for (const track of current) byKind.set(track.kind, track);
  for (const track of incoming) byKind.set(track.kind, track);
  return [...byKind.values()];
}

/** Stop media that finishes resolving after the room has already closed. */
export function keepCapturedStream(mounted: boolean, stream: MediaStream): boolean {
  if (mounted) return true;
  stream.getTracks().forEach((track) => track.stop());
  return false;
}

/** Retry every media output after a user gesture unlocks browser autoplay. */
export function resumeMediaOutputs(elements: Iterable<LiveMediaOutput>): Promise<boolean> {
  const outputs = [...elements];
  if (!outputs.length) return Promise.resolve(false);
  return Promise.allSettled(outputs.map((element) => Promise.resolve(element.play()))).then((results) => (
    results.some((result) => result.status === "rejected")
  ));
}

/** The loudness of a block of audio samples, from 0 to 1. */
export function audioLevel(samples: ArrayLike<number>): number {
  if (!samples.length) return 0;
  let total = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index];
    total += sample * sample;
  }
  return Math.sqrt(total / samples.length);
}
