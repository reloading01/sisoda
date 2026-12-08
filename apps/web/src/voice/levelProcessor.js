// Runs on the audio thread, so the level keeps flowing while the tab is hidden (timers get throttled there).
class LevelProcessor extends AudioWorkletProcessor {
  sum = 0;
  count = 0;

  process(inputs) {
    const samples = inputs[0]?.[0];
    if (samples) {
      for (const s of samples) this.sum += s * s;
      this.count += samples.length;
    } else {
      this.count += 128;
    }
    if (this.count >= sampleRate / 40) {
      const rms = Math.sqrt(this.sum / this.count);
      this.port.postMessage(rms > 0 ? Math.max(-100, 20 * Math.log10(rms)) : -100);
      this.sum = 0;
      this.count = 0;
    }
    return true;
  }
}

registerProcessor('sisoda-level', LevelProcessor);
