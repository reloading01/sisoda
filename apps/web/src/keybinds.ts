import { defaultKeybinds, keybindSchema, type AppearanceSettings, type KeybindAction } from '@sisoda/shared';
import { useEffect, useRef } from 'react';

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

const namedKeys = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Enter',
  'Backspace',
  'Delete',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Insert',
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
]);

// The combo a key press makes, in keybindSchema's format; null for a lone modifier or a key it can't
// hold. Letters and digits come from the key's position so Alt on macOS and other layouts don't change
// them; Shift is left out of punctuation, which some layouts (Turkish "/") need Shift to type.
export function comboOf(e: KeyboardEvent) {
  let key: string | null = null;
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (namedKeys.has(e.key)) key = e.key;
  else if (e.key === ' ') key = 'Space';
  else if (e.key.length === 1) key = e.key;
  if (!key) return null;
  const punctuation = key.length === 1 && !/[A-Z0-9]/.test(key);
  const combo = [e.ctrlKey || e.metaKey ? 'Mod' : null, e.altKey ? 'Alt' : null, e.shiftKey && !punctuation ? 'Shift' : null, key]
    .filter(Boolean)
    .join('+');
  return keybindSchema.safeParse(combo).success ? combo : null;
}

// null: the user turned the action's shortcut off.
export const keybindOf = (appearance: AppearanceSettings, action: KeybindAction) =>
  appearance.keybinds[action] === undefined ? defaultKeybinds[action] : appearance.keybinds[action];

export function actionFor(appearance: AppearanceSettings, e: KeyboardEvent) {
  const combo = comboOf(e);
  if (!combo) return null;
  return (Object.keys(defaultKeybinds) as KeybindAction[]).find((action) => keybindOf(appearance, action) === combo) ?? null;
}

// Actions that a mounted component carries out (the composer's pickers, the member list, search...).
// The newest-mounted handler of an action is asked first; one that returns false passes it on.
const handlers = new Map<KeybindAction, Set<() => boolean | void>>();

export function useKeybind(action: KeybindAction, run: () => boolean | void) {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    const handler = () => latest.current();
    const set = handlers.get(action) ?? new Set();
    handlers.set(action, set.add(handler));
    return () => void set.delete(handler);
  }, [action]);
}

// Whether a mounted component took the action.
export function runKeybind(action: KeybindAction) {
  return [...(handlers.get(action) ?? [])].reverse().some((handler) => handler() !== false);
}

// How the settings page and the shortcut list group the rebindable actions.
export const keybindGroups = {
  navigation: [
    'quickSwitcher',
    'shortcuts',
    'previousChannel',
    'nextChannel',
    'previousServer',
    'nextServer',
    'previousUnreadChannel',
    'nextUnreadChannel',
    'previousMentionChannel',
    'nextMentionChannel',
    'historyBack',
    'historyForward',
    'openHome',
    'openFriends',
    'openUnreads',
    'inbox',
    'openSaved',
    'newGroupDm',
    'openSettings',
  ],
  chat: ['search', 'togglePins', 'toggleMembers', 'focusComposer', 'toggleEmoji', 'toggleGif', 'toggleStickers', 'uploadFile', 'markChannelRead', 'markServerRead', 'jumpToUnread'],
  voice: ['toggleMute', 'toggleDeafen', 'toggleCamera', 'toggleScreenShare', 'leaveVoice', 'startCall', 'answerCall', 'declineCall'],
} as const satisfies Record<string, readonly KeybindAction[]>;

// The link a step from the open page lands on, or undefined at the end of the list. With `wanted`
// the step skips links that don't count and wraps around.
export function walkTarget(hrefs: string[], path: string, step: 1 | -1, wanted?: (href: string) => boolean) {
  const current = hrefs.reduce(
    (best, href, i) => ((path === href || path.startsWith(`${href}/`)) && href.length > (hrefs[best]?.length ?? -1) ? i : best),
    -1,
  );
  if (!wanted) return current === -1 ? undefined : hrefs[current + step];
  const from = current === -1 ? (step === 1 ? -1 : hrefs.length) : current;
  for (let i = 1; i <= hrefs.length; i++) {
    const index = (((from + step * i) % hrefs.length) + hrefs.length) % hrefs.length;
    if (index !== current && wanted(hrefs[index]!)) return hrefs[index];
  }
  return undefined;
}

const keyNames = {
  Shift: 'shift',
  Enter: 'enter',
  Escape: 'escape',
  Delete: 'delete',
  ArrowUp: 'arrowUp',
  ArrowDown: 'arrowDown',
  ArrowLeft: 'arrowLeft',
  ArrowRight: 'arrowRight',
  Space: 'space',
  Backspace: 'backspace',
  PageUp: 'pageUp',
} as const;
type KeyName = (typeof keyNames)[keyof typeof keyNames] | 'mod' | 'modMac' | 'alt' | 'altMac';

// The keys to show in <kbd>s: a name to translate (looks shortcuts.keys.*) or the key itself.
export function comboParts(combo: string): ({ name: KeyName } | { text: string })[] {
  return combo.split(/\+(?!$)/).map((part) => {
    if (part === 'Mod') return { name: isMac ? 'modMac' : 'mod' };
    if (part === 'Alt') return { name: isMac ? 'altMac' : 'alt' };
    const name = keyNames[part as keyof typeof keyNames];
    return name ? { name } : { text: part };
  });
}
