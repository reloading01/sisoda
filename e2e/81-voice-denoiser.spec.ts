import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Browser, type Page, type Route } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Turkish speech in street noise from Ceva's DPDFNet EvalSet (Apache-2.0), at 48 kHz: 2.5 s of noise,
// 5 s of speech at 5 dB SNR, 2.5 s of noise. The JSON holds the clean speech and the DeepFilterNet3
// Python reference output for it as 10 ms power envelopes in dB.
const reference: { clean: number[]; dfn3: number[] } = JSON.parse(readFileSync(join(process.cwd(), 'e2e/fixtures/noisy-speech.json'), 'utf8'));
const loop = reference.clean.length;
// Frame ranges of the loop, a little inside the edges so the fades and the model's lookahead don't count.
const isSpeech = (k: number) => k >= 260 && k < 740;
const isNoise = (k: number) => (k >= 20 && k < 230) || (k >= 770 && k < 980);
const floorDb = -80;

test.use({
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      `--use-file-for-fake-audio-capture=${join(process.cwd(), 'e2e/fixtures/noisy-speech.wav')}`,
    ],
  },
});

test.beforeEach(() => resetRateLimits());

// The voice gate stays open and the browser's gain control off, so only the denoiser shapes the level.
const openMic = (noiseSuppression: boolean) => ({ noiseSuppression, mode: 'vad', autoThreshold: false, threshold: -100, autoGainControl: false });

const modelFile = /\/assets\/sisoda_dfn3-.*\.wasm$/;

// `serveModel` answers the speaker's model download; the service worker would answer before a route sees it.
async function call(browser: Browser, speakerPrefs: object, listenerPrefs: object, serveModel?: (route: Route) => unknown) {
  const pages: Page[] = [];
  for (const prefs of [speakerPrefs, listenerPrefs]) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    if (serveModel && pages.length === 0) await context.route(modelFile, serveModel);
    const page = await context.newPage();
    await page.addInitScript((stored) => {
      localStorage.setItem('sisoda-voice', JSON.stringify(stored));
      const connections: RTCPeerConnection[] = [];
      (window as unknown as { peerConnections: RTCPeerConnection[] }).peerConnections = connections;
      window.RTCPeerConnection = class extends RTCPeerConnection {
        constructor(config?: RTCConfiguration) {
          super(config);
          connections.push(this);
        }
      };
    }, prefs);
    pages.push(page);
  }
  const [speaker, listener] = pages as [Page, Page];
  await loginAs(speaker, admin);
  await loginAs(listener, member);
  const { server } = await (await speaker.request.post('/api/servers', { data: { name: 'Sis Perdesi' } })).json();
  const { invite } = await (await speaker.request.post(`/api/servers/${server.id}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await listener.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  for (const page of pages) {
    await page.goto(`/app/servers/${server.id}`);
    await page.getByRole('navigation', { name: 'Kanallar' }).getByRole('link', { name: 'Genel', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Ses bağlantısı' }).getByRole('status')).toHaveText('Ses bağlantısı kuruldu', { timeout: 20_000 });
  }
  await expect(listener.locator('.outline-success').first()).toBeVisible({ timeout: 20_000 });
  return {
    speaker,
    listener,
    async end() {
      await speaker.request.delete(`/api/servers/${server.id}`);
      await speaker.context().close();
      await listener.context().close();
    },
  };
}

// The 10 ms power envelope (dB) of the voice this page receives, recorded for `seconds`.
function recordIncoming(page: Page, seconds: number) {
  return page.evaluate(async (ms) => {
    const connections = (window as unknown as { peerConnections: RTCPeerConnection[] }).peerConnections;
    let track: MediaStreamTrack | undefined;
    for (const receiver of connections.flatMap((pc) => pc.getReceivers())) {
      if (receiver.track.kind !== 'audio' || receiver.track.readyState !== 'live') continue;
      const stats = [...(await receiver.getStats()).values()];
      if (stats.some((s) => s.type === 'inbound-rtp' && s.bytesReceived > 0)) track = receiver.track;
    }
    if (!track) throw new Error('No incoming voice');
    const ctx = new AudioContext({ sampleRate: 48_000 });
    await ctx.resume();
    const recorder = ctx.createScriptProcessor(4096, 1, 1);
    const samples: Float32Array[] = [];
    recorder.onaudioprocess = (e) => samples.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    ctx.createMediaStreamSource(new MediaStream([track])).connect(recorder).connect(ctx.destination);
    await new Promise((resolve) => setTimeout(resolve, ms));
    await ctx.close();
    const all = new Float32Array(samples.reduce((n, s) => n + s.length, 0));
    samples.reduce((at, s) => (all.set(s, at), at + s.length), 0);
    const envelope: number[] = [];
    for (let i = 0; i + 480 <= all.length; i += 480) {
      let sum = 0;
      for (let j = i; j < i + 480; j++) sum += all[j]! * all[j]!;
      envelope.push(10 * Math.log10(sum / 480 + 1e-10));
    }
    return envelope;
  }, seconds * 1000);
}

function correlation(a: number[], b: number[]) {
  const mean = (x: number[]) => x.reduce((s, v) => s + v, 0) / x.length;
  const ma = mean(a);
  const mb = mean(b);
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += (a[i]! - ma) * (b[i]! - mb);
    aa += (a[i]! - ma) ** 2;
    bb += (b[i]! - mb) ** 2;
  }
  return ab / Math.sqrt(aa * bb);
}

const meanDb = (values: number[]) => 10 * Math.log10(values.reduce((s, v) => s + 10 ** (v / 10), 0) / values.length);

// Lines one loop of the received envelope up with the fixture, then measures it.
function analyse(received: number[]) {
  const clamp = (v: number) => Math.max(floorDb, v);
  const window = received.slice(received.length - loop).map(clamp);
  let lag = 0;
  let best = -2;
  for (let shift = 0; shift < loop; shift++) {
    const r = correlation(window, window.map((_, i) => clamp(reference.clean[(i + shift) % loop]!)));
    if (r > best) [best, lag] = [r, shift];
  }
  const at = (i: number) => (i + lag) % loop;
  const speech = window.filter((_, i) => isSpeech(at(i)));
  const noise = window.filter((_, i) => isNoise(at(i)));
  const speechIdx = window.map((_, i) => i).filter((i) => isSpeech(at(i)));
  return {
    speechDb: meanDb(speech),
    noiseDb: meanDb(noise),
    cleanCorrelation: correlation(
      speechIdx.map((i) => window[i]!),
      speechIdx.map((i) => clamp(reference.clean[at(i)]!)),
    ),
    dfn3Correlation: correlation(window, window.map((_, i) => clamp(reference.dfn3[at(i)]!))),
    // Frames that arrive as silence where the reference has clear speech: dropped audio. The model
    // itself mutes some quieter frames between syllables, so those don't count.
    dropouts: speechIdx.filter((i) => window[i]! <= floorDb + 5 && reference.dfn3[at(i)]! > -35).length,
  };
}

test('Sis Perdesi removes street noise from Turkish speech and keeps the voice', async ({ browser }) => {
  test.setTimeout(150_000);
  const results: Record<string, ReturnType<typeof analyse>> = {};
  for (const denoise of [false, true]) {
    const { listener, end } = await call(browser, openMic(denoise), { ...openMic(false), muted: true });
    // The first seconds include the model start and the jitter buffer settling.
    await listener.waitForTimeout(3_000);
    results[denoise ? 'on' : 'off'] = analyse(await recordIncoming(listener, 11));
    await end();
  }
  const { on, off } = results as { on: ReturnType<typeof analyse>; off: ReturnType<typeof analyse> };
  console.log(`Sis Perdesi quality: ${JSON.stringify(results)}`);
  expect(off.speechDb).toBeGreaterThan(-35);
  expect(off.speechDb - off.noiseDb).toBeLessThan(12);
  // The voice keeps most of its level while the noise between words drops far below it.
  expect(on.speechDb).toBeGreaterThan(off.speechDb - 3);
  expect(on.noiseDb).toBeLessThan(off.noiseDb - 20);
  expect(on.speechDb - on.noiseDb).toBeGreaterThan(25);
  expect(on.cleanCorrelation).toBeGreaterThan(off.cleanCorrelation);
  expect(on.dfn3Correlation).toBeGreaterThan(0.94);
  expect(on.dropouts).toBeLessThanOrEqual(2);
});

test('on a 4x slower CPU both people keep hearing each other with Sis Perdesi on', async ({ browser }) => {
  test.setTimeout(120_000);
  const { speaker, listener, end } = await call(browser, openMic(true), openMic(true));
  for (const page of [speaker, listener]) {
    await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: 4 });
  }
  await listener.waitForTimeout(3_000);
  const [heardBySpeaker, heardByListener] = (await Promise.all([recordIncoming(speaker, 11), recordIncoming(listener, 11)])).map(analyse);
  console.log(`Sis Perdesi at 4x CPU: ${JSON.stringify({ heardBySpeaker, heardByListener })}`);
  for (const heard of [heardBySpeaker!, heardByListener!]) {
    expect(heard.dfn3Correlation).toBeGreaterThan(0.94);
    expect(heard.dropouts).toBeLessThanOrEqual(2);
  }
  await end();
});

test('Sis Perdesi turns off and back on mid-call with one model running', async ({ browser }) => {
  test.setTimeout(90_000);
  const { speaker, listener, end } = await call(browser, openMic(true), { ...openMic(false), muted: true });
  const panel = speaker.getByRole('region', { name: 'Ses bağlantısı' });
  await panel.getByRole('button', { name: "Gürültü engellemeyi kapat" }).click();
  await expect.poll(() => speaker.workers().filter((w) => w.url().includes('denoiseWorker')).length).toBe(0);
  await panel.getByRole('button', { name: "Gürültü engellemeyi aç" }).click();
  await expect.poll(() => speaker.workers().filter((w) => w.url().includes('denoiseWorker')).length).toBe(1);
  await listener.waitForTimeout(3_000);
  const heard = analyse(await recordIncoming(listener, 11));
  expect(heard.dfn3Correlation).toBeGreaterThan(0.94);
  expect(heard.noiseDb).toBeLessThan(heard.speechDb - 25);
  await end();
});

test('the microphone sends sound while the model downloads, then Sis Perdesi takes over', async ({ browser }) => {
  test.setTimeout(90_000);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let served = false;
  const { listener, end } = await call(browser, openMic(true), { ...openMic(false), muted: true }, async (route) => {
    await held;
    served = true;
    await route.continue();
  });
  // call() waited for the listener to see the speaker talking: that sound left before the model arrived.
  expect(served).toBe(false);
  const raw = analyse(await recordIncoming(listener, 11));
  expect(raw.speechDb - raw.noiseDb).toBeLessThan(12);
  release();
  await listener.waitForTimeout(4_000);
  const clean = analyse(await recordIncoming(listener, 11));
  expect(served).toBe(true);
  expect(clean.dfn3Correlation).toBeGreaterThan(0.94);
  expect(clean.noiseDb).toBeLessThan(raw.noiseDb - 20);
  await end();
});

test('a failed model download says so and the microphone keeps working', async ({ browser }) => {
  test.setTimeout(60_000);
  const { speaker, listener, end } = await call(browser, openMic(true), { ...openMic(false), muted: true }, (route) => route.fulfill({ status: 404 }));
  await expect(speaker.getByRole('region', { name: 'Ses bağlantısı' }).getByRole('alert')).toContainText('Gürültü engelleme başlatılamadı', { timeout: 20_000 });
  const heard = analyse(await recordIncoming(listener, 11));
  expect(heard.speechDb).toBeGreaterThan(-35);
  await end();
});

test('the model is fetched ahead once the app is idle, but not on a weak connection', async ({ browser }) => {
  for (const slow of [false, true]) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    if (slow) {
      await context.addInitScript(() => {
        Object.defineProperty(navigator, 'connection', { value: Object.assign(new EventTarget(), { saveData: false, effectiveType: '3g' }) });
      });
    }
    let requests = 0;
    await context.route(modelFile, (route) => {
      requests++;
      return route.continue();
    });
    const page = await context.newPage();
    await loginAs(page, admin);
    if (slow) {
      await page.waitForTimeout(12_000);
      expect(requests).toBe(0);
    } else {
      await expect.poll(() => requests, { timeout: 15_000 }).toBe(1);
      await expect.poll(() => page.evaluate(() => localStorage.getItem('sisoda-denoiser-prefetched'))).toMatch(modelFile);
    }
    await context.close();
  }
});
