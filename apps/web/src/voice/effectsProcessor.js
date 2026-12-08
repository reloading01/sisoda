// Voice effects on the audio thread. The effect name arrives on the port; 'none' passes audio through.
// Pitch: two read heads crawl through a short delay line at the pitch ratio, crossfaded so their jumps
// back are never heard. Robot: ring modulation. Echo: a delay line fed back into itself.
const ratios = { deep: 0.72, high: 1.45 };
const windowSize = 2048;
const bufferSize = 1 << 16;

class EffectsProcessor extends AudioWorkletProcessor {
  effect = 'none';
  buffer = new Float32Array(bufferSize);
  write = 0;
  phase = 0;
  time = 0;

  constructor() {
    super();
    this.port.onmessage = (e) => {
      this.effect = e.data;
      this.buffer.fill(0);
    };
  }

  read(position) {
    const wrapped = (position + bufferSize) % bufferSize;
    const i = Math.floor(wrapped);
    const frac = wrapped - i;
    return this.buffer[i] * (1 - frac) + this.buffer[(i + 1) % bufferSize] * frac;
  }

  process(inputs, outputs) {
    const input = inputs[0]?.[0];
    const output = outputs[0]?.[0];
    if (!output) return true;
    for (let n = 0; n < output.length; n++) {
      const x = input ? input[n] : 0;
      let y = x;
      if (this.effect === 'deep' || this.effect === 'high') {
        this.buffer[this.write] = x;
        this.phase = (this.phase + (1 - ratios[this.effect]) / windowSize + 1) % 1;
        const second = (this.phase + 0.5) % 1;
        y =
          this.read(this.write - this.phase * windowSize) * Math.sin(Math.PI * this.phase) +
          this.read(this.write - second * windowSize) * Math.sin(Math.PI * second);
      } else if (this.effect === 'robot') {
        this.time = (this.time + 55 / sampleRate) % 1;
        y = x * Math.sin(2 * Math.PI * this.time) * 1.6;
      } else if (this.effect === 'echo') {
        const delayed = this.buffer[(this.write - Math.round(sampleRate * 0.28) + bufferSize) % bufferSize];
        this.buffer[this.write] = x + delayed * 0.45;
        y = x + delayed * 0.6;
      }
      this.write = (this.write + 1) % bufferSize;
      output[n] = Math.max(-1, Math.min(1, y));
    }
    return true;
  }
}

registerProcessor('sisoda-effects', EffectsProcessor);
