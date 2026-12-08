import { z } from 'zod';

// Base, color and gradient themes; each is a palette in apps/web/src/index.css.
export const baseThemes = ['dark', 'darker', 'black', 'light'] as const;
export const colorThemes = ['forest', 'dusk', 'sea', 'sand'] as const;
export const gradientThemes = ['aurora', 'ember', 'dawn'] as const;
export const appThemes = [...baseThemes, ...colorThemes, ...gradientThemes] as const;
export type AppTheme = (typeof appThemes)[number];
export const lightThemes: readonly AppTheme[] = ['light', 'sand', 'dawn'];

// Actions with a rebindable shortcut. A combo is "Mod+Shift+M": Mod is Ctrl (Cmd on macOS), then
// Alt and Shift, then the key (a letter, digit, "/" or a KeyboardEvent.key name like ArrowUp).
export const keybindActions = [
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
  'search',
  'togglePins',
  'toggleMembers',
  'focusComposer',
  'toggleEmoji',
  'toggleGif',
  'toggleStickers',
  'uploadFile',
  'markChannelRead',
  'markServerRead',
  'jumpToUnread',
  'toggleMute',
  'toggleDeafen',
  'toggleCamera',
  'toggleScreenShare',
  'leaveVoice',
  'startCall',
  'answerCall',
  'declineCall',
] as const;
export type KeybindAction = (typeof keybindActions)[number];
export const defaultKeybinds: Record<KeybindAction, string> = {
  quickSwitcher: 'Mod+K',
  shortcuts: 'Mod+/',
  previousChannel: 'Alt+ArrowUp',
  nextChannel: 'Alt+ArrowDown',
  previousServer: 'Mod+Alt+ArrowUp',
  nextServer: 'Mod+Alt+ArrowDown',
  previousUnreadChannel: 'Alt+Shift+ArrowUp',
  nextUnreadChannel: 'Alt+Shift+ArrowDown',
  previousMentionChannel: 'Mod+Alt+Shift+ArrowUp',
  nextMentionChannel: 'Mod+Alt+Shift+ArrowDown',
  historyBack: 'Mod+[',
  historyForward: 'Mod+]',
  openHome: 'Mod+Alt+H',
  openFriends: 'Mod+Alt+F',
  openUnreads: 'Mod+Alt+U',
  inbox: 'Mod+I',
  openSaved: 'Mod+Alt+S',
  newGroupDm: 'Mod+Alt+N',
  openSettings: 'Mod+,',
  search: 'Mod+F',
  togglePins: 'Mod+P',
  toggleMembers: 'Mod+U',
  focusComposer: 'Alt+T',
  toggleEmoji: 'Mod+E',
  toggleGif: 'Mod+G',
  toggleStickers: 'Mod+S',
  uploadFile: 'Mod+Shift+U',
  markChannelRead: 'Alt+Shift+R',
  markServerRead: 'Mod+Alt+Shift+R',
  jumpToUnread: 'Alt+PageUp',
  toggleMute: 'Mod+Shift+M',
  toggleDeafen: 'Mod+Shift+D',
  toggleCamera: 'Alt+V',
  toggleScreenShare: 'Alt+S',
  leaveVoice: 'Mod+Shift+L',
  startCall: "Mod+'",
  answerCall: 'Mod+Enter',
  declineCall: 'Mod+Shift+Enter',
};
export const keybindSchema = z
  .string()
  .max(40)
  .regex(/^(Mod\+)?(Alt\+)?(Shift\+)?([A-Z0-9/.,;'\-=[\]`\\]|F([1-9]|1[0-2])|Arrow(Up|Down|Left|Right)|Enter|Space|Backspace|Delete|Home|End|PageUp|PageDown|Insert)$/, {
    error: 'Kısayol geçersiz.',
  })
  .refine((combo) => combo.includes('+') || /^F\d/.test(combo), { error: 'Kısayolda Ctrl, Alt veya Shift olmalı.' });

// Text emoticons shown as emoji; only whole words, so addresses and code stay as typed.
const emoticons: Record<string, string> = {
  ':)': '🙂', ':-)': '🙂', ':(': '🙁', ':-(': '🙁', ':D': '😀', ':-D': '😀', ';)': '😉', ';-)': '😉',
  ':P': '😛', ':-P': '😛', ':p': '😛', ':O': '😮', ':-O': '😮', ":'(": '😢', ':*': '😘', ':|': '😐', ':-|': '😐',
  ':/': '😕', ':-/': '😕', 'xD': '😆', 'XD': '😆', 'B)': '😎', '>:(': '😠', '<3': '❤️',
};
const emoticonPattern = new RegExp(
  `(?<![^\\s])(${Object.keys(emoticons).map((key) => key.replace(/[()*|/\\\-]/g, '\\$&')).join('|')})(?![^\\s.,!?])`,
  'g',
);
export const emoticonsToEmoji = (text: string) => text.replace(emoticonPattern, (match) => emoticons[match] ?? match);

export const messageSpacings = ['tight', 'normal', 'wide'] as const;
export const spoilerModes = ['click', 'always'] as const;

const appearanceFields = {
  theme: z.enum(appThemes),
  density: z.enum(['comfortable', 'compact']),
  // null follows the device's prefers-reduced-motion setting.
  reducedMotion: z.boolean().nullable(),
  // Read /tts messages aloud with speech synthesis.
  tts: z.boolean(),
  // 0 is grayscale, 1 the palette as designed.
  saturation: z.number().min(0).max(1),
  // How far muted text and borders move toward the text color; 0 is the palette as designed.
  contrast: z.number().min(0).max(1),
  // null follows the device's prefers-contrast: more.
  highContrast: z.boolean().nullable(),
  roleColors: z.boolean(),
  // Off: GIFs, animated emoji and stickers stay still until hovered.
  autoplayGifs: z.boolean(),
  autoplayEmoji: z.boolean(),
  autoplayStickers: z.boolean(),
  linkPreviews: z.boolean(),
  // Space between message groups; compact mode keeps it tighter.
  messageSpacing: z.enum(messageSpacings),
  // 'always' shows spoilers (text and images) without a click.
  spoilers: z.enum(spoilerModes),
  // Caption with the image description under attached images.
  showAltText: z.boolean(),
  showReactions: z.boolean(),
  showTyping: z.boolean(),
  // Convert emoticons like :) to emoji when messages are shown.
  emoticons: z.boolean(),
  // Tint messages that mention or reply to you.
  highlightMentions: z.boolean(),
  // Messages of only emoji are shown large.
  bigEmoji: z.boolean(),
  // null uses the language's own clock.
  clock: z.enum(['12', '24']).nullable(),
  // Only rebound actions; null turns an action's shortcut off.
  keybinds: z.partialRecord(z.enum(keybindActions), keybindSchema.nullable()),
};

// Account-wide look and shortcuts (UserPreferences.appearance), shared by every device.
export type AppearanceSettings = z.infer<z.ZodObject<typeof appearanceFields>>;
export const defaultAppearance: AppearanceSettings = {
  theme: 'dark',
  density: 'comfortable',
  reducedMotion: null,
  tts: false,
  saturation: 1,
  contrast: 0,
  highContrast: null,
  roleColors: true,
  autoplayGifs: true,
  autoplayEmoji: true,
  autoplayStickers: true,
  linkPreviews: true,
  messageSpacing: 'normal',
  spoilers: 'click',
  showAltText: false,
  showReactions: true,
  showTyping: true,
  emoticons: false,
  highlightMentions: true,
  bigEmoji: true,
  clock: null,
  keybinds: {},
};

// PATCH body: only the fields that change; keybinds replace the stored map as a whole.
export const updateAppearanceSchema = z.object(appearanceFields).partial();

// A stored row field by field: anything missing or no longer valid reads as its default.
export function readAppearance(raw: unknown): AppearanceSettings {
  const stored = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const entries = Object.entries(appearanceFields).map(([key, schema]) => {
    const parsed = schema.safeParse(stored[key]);
    return [key, parsed.success ? parsed.data : defaultAppearance[key as keyof AppearanceSettings]];
  });
  return Object.fromEntries(entries) as AppearanceSettings;
}
