// A WebM file only plays from its first chunk, so a single recorder can't drop old footage. Instead a
// new recorder starts every few seconds and each lives a little longer than a clip; saving a clip stops
// the one that has covered the last 30 seconds best.
const clipSeconds = 30;
const restartEveryMs = 15_000;
const keepMs = clipSeconds * 1000 + restartEveryMs;

export const clipsSupported = typeof MediaRecorder !== 'undefined';

interface Take {
  recorder: MediaRecorder;
  chunks: Blob[];
  startedAt: number;
  video: boolean;
}

export interface Clip {
  blob: Blob;
  video: boolean;
  seconds: number;
}

const videoType = ['video/webm;codecs=vp8,opus', 'video/webm'].find((type) => clipsSupported && MediaRecorder.isTypeSupported(type));
const audioType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((type) => clipsSupported && MediaRecorder.isTypeSupported(type));

// Records a mix of the given audio tracks, plus the video of the stream being watched.
export function createClipBuffer(ctx: AudioContext) {
  const mix = ctx.createMediaStreamDestination();
  const sources = new Map<MediaStreamTrack, MediaStreamAudioSourceNode>();
  let video: MediaStreamTrack | null = null;
  let takes: Take[] = [];

  function start() {
    const withVideo = video !== null && video.readyState === 'live' && videoType !== undefined;
    const stream = new MediaStream([...mix.stream.getAudioTracks(), ...(withVideo ? [video!] : [])]);
    const mimeType = withVideo ? videoType : audioType;
    const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 128_000, videoBitsPerSecond: 2_500_000 });
    const take: Take = { recorder, chunks: [], startedAt: performance.now(), video: withVideo };
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) take.chunks.push(e.data);
    };
    recorder.start(1000);
    takes.push(take);
    const now = performance.now();
    for (const old of takes.filter((t) => now - t.startedAt > keepMs)) old.recorder.stop();
    takes = takes.filter((t) => now - t.startedAt <= keepMs);
  }

  start();
  const timer = setInterval(start, restartEveryMs);

  return {
    setAudio(tracks: MediaStreamTrack[]) {
      for (const [track, node] of sources) {
        if (!tracks.includes(track)) {
          node.disconnect();
          sources.delete(track);
        }
      }
      for (const track of tracks) {
        if (!sources.has(track)) {
          const node = ctx.createMediaStreamSource(new MediaStream([track]));
          node.connect(mix);
          sources.set(track, node);
        }
      }
    },
    // A new video is only picked up by recorders started after it.
    setVideo(track: MediaStreamTrack | null) {
      if (track === video) return;
      video = track;
      if (track) start();
    },
    // Prefers the oldest take with the current video, so a stream watched for a while clips with picture.
    async save(): Promise<Clip | null> {
      const now = performance.now();
      const candidates = takes.filter((t) => t.video === (video !== null)).sort((a, b) => a.startedAt - b.startedAt);
      const take = candidates[0] ?? takes[0];
      if (!take) return null;
      takes = takes.filter((t) => t !== take);
      const done = new Promise<void>((resolve) => take.recorder.addEventListener('stop', () => resolve(), { once: true }));
      take.recorder.stop();
      await done;
      return {
        blob: new Blob(take.chunks, { type: take.recorder.mimeType }),
        video: take.video,
        seconds: Math.round((now - take.startedAt) / 1000),
      };
    },
    stop() {
      clearInterval(timer);
      for (const take of takes) take.recorder.stop();
      takes = [];
      for (const node of sources.values()) node.disconnect();
      sources.clear();
    },
  };
}

export type ClipBuffer = ReturnType<typeof createClipBuffer>;
