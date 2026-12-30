/**
 * Rings until the returned function is called, but not longer than a call does. seconds: what is left of that. A browser stays
 * silent on a page that nobody has touched since it was opened. heard: one can hear it now.
 */
export function ring(kind: "incoming" | "outgoing", seconds = 30, heard = () => {}): () => void {
  const end = performance.now() + seconds * 1000;
  const context = new AudioContext();
  const play = () => {
    const from = context.currentTime;
    const left = (end - performance.now()) / 1000;
    if (left <= 0 || context.state === "closed") return;
    const note = (at: number, frequency: number, longest: number, volume: number) => {
      const length = Math.min(longest, left - at);
      if (length <= 0) return;
      const start = from + at;
      const tone = context.createOscillator();
      const loudness = context.createGain();
      tone.type = kind === "incoming" ? "triangle" : "sine";
      tone.frequency.value = frequency;
      loudness.gain.setValueAtTime(0, start);
      loudness.gain.linearRampToValueAtTime(volume, start + 0.02);
      if (kind === "outgoing") loudness.gain.setValueAtTime(volume, start + length - 0.05);
      loudness.gain.linearRampToValueAtTime(0, start + length);
      tone.connect(loudness).connect(context.destination);
      tone.start(start);
      tone.stop(start + length);
    };
    // All at once, because the timers of a hidden page come late.
    if (kind === "incoming") {
      for (let at = 0; at < left; at += 3) {
        [523, 659, 784, 659, 784, 1047].forEach((frequency, i) => note(at + i * 0.22, frequency, 0.6, 0.35));
      }
    } else {
      for (let at = 0; at < left; at += 5) note(at, 425, 1, 0.06);
    }
    heard();
  };
  // On a silent page this waits, and the clock of the context stands still. So nothing is planned before.
  context.resume().then(play, () => {});
  return () => void context.close();
}
