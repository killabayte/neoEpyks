/**
 * Rings until the returned function is called, but not longer than a call does. seconds: what is left of that. A browser stays
 * silent on a page that nobody has touched since it was opened.
 */
export function ring(kind: "incoming" | "outgoing", seconds = 30): () => void {
  const context = new AudioContext();
  const note = (at: number, frequency: number, length: number, volume: number) => {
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
