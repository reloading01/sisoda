// Sis Perdesi on the audio thread: collects 10 ms frames for the denoise worker and plays back what it
// returns. Only copying happens here, so the model can't make this thread miss its deadline.
const quantum = 128;
// A worker further behind than this has its frames dropped instead of queued without end.
const maxInFlight = 4;

class DenoiseProcessor extends AudioWorkletProcessor {
  worker = null;
  filled = 0;
  inFlight = 0;
  queue = [];
  queued = 0;
  offset = 0;
  playing = false;
  spare = [];

  constructor({ processorOptions }) {
    super();
    this.frameLength = processorOptions.frameLength;
    this.frame = new Float32Array(this.frameLength);
    // Playback starts with two frames queued, which absorbs the worker's scheduling jitter, and drops
    // the oldest audio past six so a stall never leaves a lasting delay.
    this.startAt = this.frameLength * 2;
    this.maxQueued = this.frameLength * 6;
    this.port.onmessage = (e) => {
      this.worker = e.data;
      this.worker.onmessage = (m) => {
        this.inFlight--;
        this.queue.push(m.data);
        this.queued += m.data.length;
      };
    };
  }

  send(input) {
    let read = 0;
    while (read < quantum) {
      const n = Math.min(quantum - read, this.frameLength - this.filled);
      if (input) this.frame.set(input.subarray(read, read + n), this.filled);
      else this.frame.fill(0, this.filled, this.filled + n);
      this.filled += n;
      read += n;
      if (this.filled < this.frameLength) continue;
      this.filled = 0;
      if (this.inFlight >= maxInFlight) continue;
      this.worker.postMessage(this.frame, [this.frame.buffer]);
      this.inFlight++;
      this.frame = this.spare.pop() ?? new Float32Array(this.frameLength);
    }
  }

  shift() {
    const head = this.queue.shift();
    this.queued -= head.length - this.offset;
    this.offset = 0;
    this.spare.push(head);
  }

  process(inputs, outputs) {
    const output = outputs[0]?.[0];
    if (!this.worker || !output) return true;
    this.send(inputs[0]?.[0]);
    while (this.queued > this.maxQueued) this.shift();
    if (this.queued >= this.startAt) this.playing = true;
    if (!this.playing || this.queued < quantum) {
      this.playing = false;
      return true;
    }
    let written = 0;
    while (written < quantum) {
      const head = this.queue[0];
      const n = Math.min(quantum - written, head.length - this.offset);
      output.set(head.subarray(this.offset, this.offset + n), written);
      written += n;
      this.offset += n;
      this.queued -= n;
      if (this.offset === head.length) this.shift();
    }
    return true;
  }
}

registerProcessor('sisoda-denoise', DenoiseProcessor);
