/**
 * Rings until the returned function is called, but not longer than a call does. seconds: what is left of that. A browser stays
 * silent on a page that nobody has touched since it was opened. heard: it does not.
 */
export function ring(kind: "incoming" | "outgoing", seconds = 30, heard = () => {}): () => void {
  const context = new AudioContext();
  context.resume().then(heard, () => {}); // on a silent page it waits here
  const note = (at: number, frequency: number, longest: number, volume: number) => {
    const length = Math.min(longest, seconds - at);
    if (length <= 0) return;
    const tone = context.createOscillator();
    const loudness = context.createGain();
    tone.type = kind === "incoming" ? "triangle" : "sine";
    tone.frequency.value = frequency;
    loudness.gain.setValueAtTime(0, at);
    loudness.gain.linearRampToValueAtTime(volume, at + 0.02);
    if (kind === "outgoing") loudness.gain.setValueAtTime(volume, at + length - 0.05);
    loudness.gain.linearRampToValueAtTime(0, at + length);
    tone.connect(loudness).connect(context.destination);
    tone.start(at);
    tone.stop(at + length);
  };
  // All at once, because the timers of a hidden page come late.
  if (kind === "incoming") {
    for (let at = 0; at < seconds; at += 3) {
      [523, 659, 784, 659, 784, 1047].forEach((frequency, i) => note(at + i * 0.22, frequency, 0.6, 0.35));
    }
  } else {
    for (let at = 0; at < seconds; at += 5) note(at, 425, 1, 0.06);
  }
  return () => void context.close();
}
