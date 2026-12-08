// Sis Perdesi's DeepFilterNet3 model, the same core the phone apps run (packages/dfn3). The
// denoise worklet sends 10 ms frames over the port it hands over here and plays back what returns, so the
// model's work never runs on an audio thread.
interface Dfn3 {
  memory: WebAssembly.Memory;
  sisoda_dfn3_create(): number;
  sisoda_dfn3_frame_length(): number;
  sisoda_dfn3_buffer(): number;
  sisoda_dfn3_process(state: number, samples: number): number;
}

// The model takes samples in WebRTC's int16 range.
const scale = 32768;

self.onmessage = async (e: MessageEvent<{ wasmUrl: string; port: MessagePort }>) => {
  const { wasmUrl, port } = e.data;
  try {
    const { instance } = await WebAssembly.instantiateStreaming(fetch(wasmUrl));
    const dfn3 = instance.exports as unknown as Dfn3;
    const state = dfn3.sisoda_dfn3_create();
    if (state === 0) throw new Error('Loading the DeepFilterNet3 model failed');
    const frameLength = dfn3.sisoda_dfn3_frame_length();
    const buffer = dfn3.sisoda_dfn3_buffer();
    port.onmessage = ({ data: frame }: MessageEvent<Float32Array>) => {
      // A view made before the module's memory grew is detached, so each frame takes a fresh one.
      const samples = new Float32Array(dfn3.memory.buffer, buffer, frameLength);
      for (let i = 0; i < frameLength; i++) samples[i] = frame[i]! * scale;
      // On failure the model leaves the frame as it was, so the voice still goes through.
      if (dfn3.sisoda_dfn3_process(state, buffer) !== 0) console.error('Sis Perdesi failed on a frame');
      for (let i = 0; i < frameLength; i++) frame[i] = samples[i]! / scale;
      port.postMessage(frame, [frame.buffer]);
    };
    postMessage({ frameLength });
  } catch (err) {
    postMessage({ error: err instanceof Error ? err.message : String(err) });
  }
};
