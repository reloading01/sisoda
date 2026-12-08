import { systemPreferences } from 'electron';
import { uIOhook, UiohookKey } from 'uiohook-napi';
import type { PushToTalkState, PushToTalkStatus } from './api';

// KeyboardEvent.code names that differ from uiohook's; the rest match after dropping "Key"/"Digit".
const aliases: Record<string, string> = {
  ControlLeft: 'Ctrl',
  ControlRight: 'CtrlRight',
  AltLeft: 'Alt',
  ShiftLeft: 'Shift',
  MetaLeft: 'Meta',
};

function keycodeFor(code: string) {
  const name = aliases[code] ?? code.replace(/^(Key|Digit)/, '');
  return Object.hasOwn(UiohookKey, name) ? UiohookKey[name as keyof typeof UiohookKey] : undefined;
}

let wantedCode: string | null = null;
let keycode: number | null = null;
let held = false;
let running = false;
let status: PushToTalkStatus = 'off';
let notify: (pressed: boolean) => void = () => {};

function release() {
  if (!held) return;
  held = false;
  notify(false);
}

uIOhook.on('keydown', (e) => {
  if (e.keycode !== keycode || held) return;
  held = true;
  notify(true);
});
uIOhook.on('keyup', (e) => {
  if (e.keycode === keycode) release();
});

export function onPushToTalk(callback: (pressed: boolean) => void) {
  notify = callback;
}

export function setPushToTalkKey(code: string | null): PushToTalkStatus {
  status = startHook(code);
  return status;
}

export function pushToTalkState(): PushToTalkState {
  return {
    status,
    accessibility: process.platform === 'darwin' ? systemPreferences.isTrustedAccessibilityClient(false) : null,
  };
}

function startHook(code: string | null): PushToTalkStatus {
  wantedCode = code;
  release();
  keycode = code === null ? null : (keycodeFor(code) ?? null);
  if (keycode === null) {
    stopPushToTalk();
    return code === null ? 'off' : 'unsupported-key';
  }
  // Prompts once; the user grants it in System Settings and we retry on the next focus.
  if (process.platform === 'darwin' && !systemPreferences.isTrustedAccessibilityClient(false)) {
    systemPreferences.isTrustedAccessibilityClient(true);
    return 'needs-permission';
  }
  if (running) return 'on';
  try {
    uIOhook.start();
  } catch (err) {
    console.error('Starting the global push-to-talk hook failed', err);
    return 'unavailable';
  }
  running = true;
  return 'on';
}

// Called on focus: picks up an Accessibility grant made since the last attempt, without prompting again.
export function retryPushToTalk() {
  if (wantedCode === null || keycode === null || running) return;
  if (process.platform === 'darwin' && !systemPreferences.isTrustedAccessibilityClient(false)) return;
  setPushToTalkKey(wantedCode);
}

export function stopPushToTalk() {
  release();
  if (!running) return;
  running = false;
  uIOhook.stop();
}
