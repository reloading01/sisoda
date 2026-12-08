import { onProcessList } from './games';

// OBS Studio and Streamlabs Desktop, by executable name on Windows, macOS and Linux.
const streamingApp = /^(obs|obs32|obs64|streamlabs.*)(\.exe)?$/i;

let running = false;
const listeners = new Set<(running: boolean) => void>();

// Reads the process list game detection already polls, so no second poll runs.
onProcessList((processes) => {
  const next = processes.some((name) => streamingApp.test(name));
  if (next === running) return;
  running = next;
  for (const listener of listeners) listener(running);
});

export const streamingAppRunning = () => running;

export function onStreamingApp(listener: (running: boolean) => void) {
  listeners.add(listener);
}
