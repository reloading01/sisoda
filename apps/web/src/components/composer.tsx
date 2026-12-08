import {
  ATTACHMENT_MAX_BYTES,
  BULK_DELETE_MAX,
  commandLeaves,
  commandPath,
  displayNameOf,
  hasPermission,
  Permission,
  ATTACHMENTS_PER_MESSAGE,
  MENTION_PATTERN,
  MESSAGE_MAX_LENGTH,
  SPOILER_PREFIX,
  nicknameSchema,
  searchEmojis,
  timestampMarkup,
  timestampStyles,
  type TimestampStyle,
  type Attachment,
  type AttachmentResponse,
  type CommandLeaf,
  type PublicUser,
  type Role,
  type ServerEmoji,
  type ServerSticker,
} from '@sisoda/shared';
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api, ApiError, queryClient, upload, useCurrentUser } from '../api';
import { useAppearance } from '../appearance';
import { deliver, encodeMentions, removeMessage, upsertMessage, useTypingUsers, type ChatMessage } from '../chat';
import { EmojiPopover, useEmojiIndex, useExpressions, withTone } from '../emoji';
import { formatBytes, formatDateTime, formatRemaining, formatTimestamp, useNow } from '../format';
import { issueMessage } from '../i18n';
import { readableColor, serverKeys } from '../servers';
import { socket } from '../socket';
import { Avatar, BotBadge, ConfirmDialog, Dialog, DialogActions, Field, FormError, Menu, optionCard, primaryButton, secondaryButton, type MenuItem } from '../ui';
import { ClockIcon, CloseIcon, PlugIcon, PlusIcon, SendIcon, SmileIcon, UploadIcon } from '../icons';
import { useKeybind } from '../keybinds';
import { InviteDialog } from './dialogs';
import { GifDialog, GifIcon, useGifsEnabled } from './gifs';
import { openCreatePoll, PollIcon } from './polls';
import { StickerIcon, StickerPanel } from '../pages/stickers';
import { ScheduledDialog, TimeDialog } from './reminders';
import { scheduleMessage, useScheduledMessages } from '../reminders';
import { AltTextDialog, InlineMarkdown, mentionableRoles, nameOf, useChat } from './messageContent';
import { builtinCommands, CommandForm, useServerCommands, type BuiltinCommand, type ServerCommand } from './slashCommands';
import { openCreateThread, ThreadIcon } from './threads';

const typingEmitIntervalMs = 3000;
const draftKey = (channelId: string) => `sisoda-draft:${channelId}`;
// When this tab last sent a message per channel, for the slow mode countdown.
const lastSentAt = new Map<string, number>();

// "@name" suggests people (and @everyone/@here), ":name" this server's custom emoji then standard ones, a leading
// "/name" Sisoda's built-in commands and the slash commands of the server's bots.
type Candidate =
  | { kind: 'user'; user: PublicUser }
  | { kind: 'everyone' | 'here' }
  | { kind: 'role'; role: Role }
  | { kind: 'emoji'; emoji: ServerEmoji }
  | { kind: 'unicode'; name: string; emoji: string }
  | { kind: 'builtin'; command: BuiltinCommand }
  | { kind: 'command'; command: ServerCommand; leaf: CommandLeaf };
type CommandCandidate = Extract<Candidate, { kind: 'builtin' | 'command' }>;
const insertionOf = (c: Exclude<Candidate, CommandCandidate>) => {
  if (c.kind === 'user') return `@${c.user.username} `;
  if (c.kind === 'emoji') return `<:${c.emoji.name}:${c.emoji.id}> `;
  if (c.kind === 'unicode') return `${c.emoji} `;
  if (c.kind === 'role') return `@${c.role.name} `;
  return `@${c.kind} `;
};
const keyOf = (c: Candidate) => {
  if (c.kind === 'user') return c.user.id;
  if (c.kind === 'emoji') return c.emoji.id;
  if (c.kind === 'unicode') return `unicode:${c.name}`;
  if (c.kind === 'role') return `role:${c.role.id}`;
  if (c.kind === 'command') return `${c.command.id}:${commandPath(c.command.name, c.leaf)}`;
  if (c.kind === 'builtin') return `builtin:${c.command.name}`;
  return c.kind;
};
// Markdown source; the shrug's backslash and underscores are escaped so they show as typed.
const decorations: Partial<Record<BuiltinCommand['name'], string>> = {
  shrug: '¯\\\\\\_(ツ)\\_/¯',
  tableflip: '(╯°□°)╯︵ ┻━┻',
  unflip: '┬─┬ノ( º _ ºノ)',
};

const pad = (n: number) => String(n).padStart(2, '0');
// The value of a datetime-local input: local time, minutes precision.
const localInputValue = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

// Picks a moment and a style and inserts <t:unix:style>, which each reader sees in their own time zone.
function TimestampDialog({ onInsert, onClose }: { onInsert: (markup: string) => void; onClose: () => void }) {
  const { t } = useTranslation('messageView');
  const [value, setValue] = useState(() => {
    const next = new Date();
    next.setMinutes(0, 0, 0);
    next.setHours(next.getHours() + 1);
    return localInputValue(next);
  });
  const [style, setStyle] = useState<TimestampStyle>('f');
  const date = new Date(value);
  const valid = !Number.isNaN(date.getTime());
  return (
    <Dialog onClose={onClose} title={t('timestamp.title')}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) onInsert(timestampMarkup(date, style));
        }}
      >
        <Field label={t('timestamp.when')} type="datetime-local" required value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
        <fieldset className="flex flex-col gap-1.5">
          <legend className="pb-1.5 text-sm font-medium text-muted">{t('timestamp.style')}</legend>
          {timestampStyles.map((option) => (
            <label key={option} className={optionCard}>
              <input type="radio" name="style" value={option} checked={style === option} onChange={() => setStyle(option)} className="accent-accent" />
              <span className="min-w-0 flex-1 truncate text-text">{valid ? formatTimestamp(date.getTime(), option) : '—'}</span>
              <span className="shrink-0 text-xs text-faint">{t(`timestamp.styles.${option}`)}</span>
            </label>
          ))}
        </fieldset>
        <p className="text-xs text-faint">{t('timestamp.hint')}</p>
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('actions.cancel', { ns: 'common' })}
          </button>
          <button type="submit" className={primaryButton} disabled={!valid}>
            {t('timestamp.insert')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

interface PendingUpload {
  id: string;
  file: File;
  progress: number;
  attachment?: Attachment;
  error?: string;
  controller: AbortController;
}

function readDraft(channelId: string) {
  return localStorage.getItem(draftKey(channelId)) ?? '';
}

function writeDraft(channelId: string, text: string) {
  if (text) localStorage.setItem(draftKey(channelId), text);
  else localStorage.removeItem(draftKey(channelId));
}

// The composer on screen, so "Mention" in a user menu can type into it.
let mentionTarget: ((username: string) => void) | null = null;
export const canMention = () => mentionTarget !== null;
export const insertMention = (username: string) => mentionTarget?.(username);

const toolButton =
  'flex size-8 shrink-0 items-center justify-center rounded-md text-muted transition-colors duration-(--sis-duration-fast) ease-sis hover:text-text aria-expanded:text-text disabled:opacity-60 pointer-coarse:size-10';
const plusButton = `${toolButton} group/plus`;

export function Composer({
  channelId,
  placeholder,
  replyTo,
  onCancelReply,
  onSent,
  onEditLast,
  textareaRef,
  slowModeSeconds,
  voiceButton,
}: {
  channelId: string;
  placeholder: string;
  replyTo: ChatMessage | null;
  onCancelReply: () => void;
  onSent: () => void;
  // Starts editing the user's latest message; false when there is none.
  onEditLast: () => boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  slowModeSeconds: number;
  voiceButton?: ReactNode;
}) {
  const { t } = useTranslation();
  const { t: tRead } = useTranslation('reading');
  const { t: tAdmin } = useTranslation('serverAdmin');
  const me = useCurrentUser();
  const chat = useChat();
  const { users, emojis, canAttach, canMentionEveryone } = chat;
  const roles = mentionableRoles(chat);
  // Emoji of the user's other servers work here too, after the current server's.
  const expressions = useExpressions().data;
  const otherEmojis = expressions?.flatMap((server) => server.emojis).filter((e) => !emojis.some((own) => own.id === e.id)) ?? [];
  const listboxId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const emojiButton = useRef<HTMLButtonElement>(null);
  const moreHost = useRef<HTMLSpanElement>(null);
  const [gifQuery, setGifQuery] = useState<string | null>(null);
  const gifsEnabled = useGifsEnabled();
  // The emoji button is hidden below sm; the popover then anchors to the "+" menu button.
  const emojiAnchor = () =>
    emojiButton.current?.checkVisibility() ? emojiButton.current : moreHost.current?.querySelector('button');
  const commands = useServerCommands(chat.serverId, channelId).data;
  // Below sm the GIF and emoji buttons are hidden, so the menu offers them.
  const narrow = window.matchMedia('(width < 40rem)').matches;
  const moreItems: MenuItem[] = [
    ...(canAttach ? [{ label: t('chat.addFile'), icon: <UploadIcon />, onSelect: () => fileInput.current?.click() }] : []),
    ...(chat.canCreateThreads
      ? [{ label: t('threads.create', { ns: 'community' }), icon: <ThreadIcon />, onSelect: () => openCreateThread(channelId) }]
      : []),
    { label: t('polls.create', { ns: 'community' }), icon: <PollIcon />, onSelect: () => openCreatePoll({ id: channelId }) },
    { label: t('timestamp.menu', { ns: 'messageView' }), icon: <ClockIcon />, onSelect: () => setTimestampOpen(true) },
    {
      label: tRead('scheduled.action'),
      icon: <ClockIcon />,
      onSelect: () => {
        if (!trimmed || uploads.length > 0) return setCommandError(tRead('scheduled.needText'));
        setCommandError(null);
        setScheduling(true);
      },
    },
    ...(commands?.length
      ? [{ label: t('chat.useApps'), icon: <PlugIcon />, onSelect: () => insertAt('/', 0, 0) }]
      : []),
    ...(narrow && canAttach && gifsEnabled
      ? [{ label: t('gif.button'), icon: <GifIcon />, separatorBefore: true, onSelect: () => setGifQuery('') }]
      : []),
    ...(narrow
      ? [{ label: t('stickers.button', { ns: 'expressions' }), icon: <StickerIcon />, onSelect: () => setStickersOpen(true) }]
      : []),
    ...(narrow
      ? [{ label: t('emoji.add'), icon: <SmileIcon />, separatorBefore: !(canAttach && gifsEnabled), onSelect: () => setEmojiOpen(true) }]
      : []),
  ];
  const [scheduling, setScheduling] = useState(false);
  const [scheduledNote, setScheduledNote] = useState<string | null>(null);
  const [scheduledOpen, setScheduledOpen] = useState(false);
  const scheduledHere = useScheduledMessages().data?.filter((s) => s.channelId === channelId) ?? [];
  const lastTypingEmit = useRef(0);
  const [text, setText] = useState(() => readDraft(channelId));
  const [uploads, setUploads] = useState<PendingUpload[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [stickersOpen, setStickersOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [mention, setMention] = useState<{ trigger: '@' | ':' | '/'; start: number; query: string; index: number } | null>(
    null,
  );
  const [command, setCommand] = useState<{ command: ServerCommand; leaf: CommandLeaf; typed?: string } | null>(null);
  const [commandError, setCommandError] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [timestampOpen, setTimestampOpen] = useState(false);
  const [altFor, setAltFor] = useState<string | null>(null);
  // The reply whose "@ ON" was switched off; a new reply pings again, as on Discord.
  const [unpingedReply, setUnpingedReply] = useState<string | null>(null);
  const replyAuthorId = replyTo?.author && replyTo.author.id !== me.id ? replyTo.author.id : null;
  const replyPing = !!replyAuthorId && unpingedReply !== replyTo?.id;
  const [confirming, setConfirming] = useState<{ title: string; message: string; label: string; run: () => Promise<unknown> } | null>(
    null,
  );
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [confirmPending, setConfirmPending] = useState(false);
  const allowed = (bit: bigint) => chat.serverId !== null && hasPermission(chat.permissions, bit);
  const commandAllowed: Record<BuiltinCommand['name'], boolean> = {
    ban: allowed(Permission.BAN_MEMBERS),
    clear: allowed(Permission.MANAGE_MESSAGES),
    gif: canAttach && gifsEnabled,
    invite: allowed(Permission.CREATE_INVITE),
    kick: allowed(Permission.KICK_MEMBERS),
    me: true,
    nick: chat.serverId !== null,
    poll: true,
    shrug: true,
    slowmode: allowed(Permission.MANAGE_CHANNELS),
    spoiler: true,
    tableflip: true,
    thread: chat.canCreateThreads,
    timeout: allowed(Permission.MODERATE_MEMBERS),
    // DMs have no permission bits; there anyone may use it.
    tts: chat.serverId === null || allowed(Permission.SEND_TTS),
    unflip: true,
  };
  const builtins = builtinCommands.filter((c) => commandAllowed[c.name]);

  const emojiIndex = useEmojiIndex(mention?.trigger === ':');
  const query = mention?.query.toLocaleLowerCase('tr-TR') ?? '';
  let candidates: Candidate[] = [];
  if (mention?.trigger === '@') {
    candidates = [
      ...(canMentionEveryone ? (['everyone', 'here'] as const).filter((kind) => kind.startsWith(query)).map((kind) => ({ kind })) : []),
      ...[...users.values()]
        .filter((u) => u.username.startsWith(query) || chat.names.get(u.id)?.toLocaleLowerCase('tr-TR').startsWith(query))
        .sort((a, b) => a.username.localeCompare(b.username))
        .slice(0, 6)
        .map((user) => ({ kind: 'user' as const, user })),
      ...roles
        .filter((role) => role.name.toLocaleLowerCase('tr-TR').startsWith(query))
        .slice(0, 4)
        .map((role) => ({ kind: 'role' as const, role })),
    ];
  } else if (mention?.trigger === ':') {
    const seenEmoji = new Set<string>();
    candidates = [
      ...searchEmojis([...emojis, ...otherEmojis], query, (e) => [e.name]).map((emoji) => ({ kind: 'emoji' as const, emoji })),
      ...searchEmojis(
        (emojiIndex ?? []).flatMap((e) => [...e.keywords, ...e.shortcodes].map((name) => ({ name, emoji: withTone(e, me.preferences.emojiSkinTone) }))),
        query,
        (e) => [e.name],
      )
        .filter((e) => !seenEmoji.has(e.emoji) && !!seenEmoji.add(e.emoji))
        .map((e) => ({ kind: 'unicode' as const, ...e })),
    ].slice(0, 8);
  } else if (mention?.trigger === '/') {
    candidates = [
      ...builtins.filter((c) => c.name.startsWith(query)).map((c) => ({ kind: 'builtin' as const, command: c })),
      ...(commands ?? [])
        .flatMap((c) => commandLeaves(c).map((leaf) => ({ kind: 'command' as const, command: c, leaf })))
        .filter((c) => commandPath(c.command.name, c.leaf).startsWith(query))
        .sort(
          (a, b) =>
            a.command.bot.username.localeCompare(b.command.bot.username) ||
            commandPath(a.command.name, a.leaf).localeCompare(commandPath(b.command.name, b.leaf)),
        ),
    ];
  }
  const autocompleteOpen = candidates.length > 0;
  const activeIndex = mention ? Math.min(mention.index, candidates.length - 1) : 0;

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = 'auto';
    // An empty box measures its placeholder, which wraps in narrow panels; keep it one line then.
    if (text) textarea.style.height = `${Math.min(textarea.scrollHeight, window.innerHeight * 0.4)}px`;
  }, [text, textareaRef]);

  // With a mouse and keyboard the box takes focus when the channel opens, and typing on the page lands in it.
  const finePointer = window.matchMedia('(pointer: fine)').matches;
  useEffect(() => {
    if (!finePointer) return;
    // A menu, dialog or field opened while the channel loaded keeps its focus.
    const busy = 'input, textarea, select, [contenteditable], dialog, [role=dialog], [role=menu], [role=listbox]';
    if (!document.activeElement?.closest(busy)) textareaRef.current?.focus({ preventScroll: true });
    function onKeyDown(e: globalThis.KeyboardEvent) {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
      const interactive = 'input, textarea, select, button, a[href], [contenteditable], dialog, [role=dialog], [role=menu], [role=listbox]';
      if (document.activeElement?.closest(interactive)) return;
      textareaRef.current?.focus();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [textareaRef, finePointer]);

  // With a thread open beside the channel there are two composers; the one holding focus answers.
  const composerRoot = useRef<HTMLDivElement>(null);
  const askedHere = () => {
    const focused = document.activeElement?.closest('[data-composer]');
    return !focused || focused === composerRoot.current;
  };
  useKeybind('toggleEmoji', () => {
    if (!askedHere()) return false;
    setEmojiOpen((open) => !open);
  });
  useKeybind('toggleStickers', () => {
    if (!askedHere()) return false;
    setStickersOpen((open) => !open);
  });
  useKeybind('toggleGif', () => {
    if (!askedHere() || !canAttach || !gifsEnabled) return false;
    setGifQuery((open) => (open === null ? '' : null));
  });
  useKeybind('uploadFile', () => {
    if (!askedHere() || !canAttach) return false;
    fileInput.current?.click();
  });

  const uploadsRef = useRef(uploads);
  uploadsRef.current = uploads;
  useEffect(() => () => uploadsRef.current.forEach((u) => u.controller.abort()), []);

  function updateText(next: string, caret: number) {
    setText(next);
    setCommandError(null);
    writeDraft(channelId, next);
    const before = next.slice(0, caret);
    const at = /(?:^|\s)@([\p{L}0-9_.]*)$/u.exec(before);
    const colon = /(?:^|\s):([a-zA-Z0-9_]{2,32})$/.exec(before);
    // Up to two spaces, so subcommands ("/game start", "/game admin reset") match too.
    const slash = /^\/(\S*(?: \S*){0,2})$/.exec(before);
    const match = at ?? colon ?? slash;
    setMention(
      match ? { trigger: at ? '@' : colon ? ':' : '/', start: caret - match[1]!.length - 1, query: match[1]!, index: 0 } : null,
    );
    if (next.trim() && Date.now() - lastTypingEmit.current > typingEmitIntervalMs) {
      lastTypingEmit.current = Date.now();
      socket.emit('typing:start', { channelId });
    }
  }

  function insertAt(insertion: string, start: number, end: number) {
    const next = text.slice(0, start) + insertion + text.slice(end);
    const caret = start + insertion.length;
    updateText(next, caret);
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      textarea?.focus();
      textarea?.setSelectionRange(caret, caret);
    });
  }

  // Re-registered on every render so the insertion sees the current text.
  useEffect(() => {
    const target = (username: string) => {
      const caret = textareaRef.current?.selectionStart ?? text.length;
      const gap = caret > 0 && !/\s/.test(text[caret - 1] ?? '') ? ' ' : '';
      insertAt(`${gap}@${username} `, caret, caret);
    };
    mentionTarget = target;
    return () => {
      if (mentionTarget === target) mentionTarget = null;
    };
  });

  function pick(candidate: Candidate) {
    if (!mention) return;
    if (candidate.kind === 'command') {
      setCommand({ command: candidate.command, leaf: candidate.leaf });
      clearText();
      return;
    }
    if (candidate.kind === 'builtin') {
      if (candidate.command.text === 'none') {
        runBuiltin(candidate.command, '');
        clearText();
      } else {
        insertAt(`/${candidate.command.name} `, 0, mention.start + 1 + mention.query.length);
      }
      return;
    }
    const caret = mention.start + 1 + mention.query.length;
    insertAt(insertionOf(candidate), mention.start, caret);
    setMention(null);
  }

  function addFiles(files: FileList | File[]) {
    if (!canAttach) return;
    setFileError(null);
    const list = [...files];
    if (uploads.length + list.length > ATTACHMENTS_PER_MESSAGE) {
      setFileError(t('chat.tooManyFiles', { count: ATTACHMENTS_PER_MESSAGE }));
      return;
    }
    const tooBig = list.find((file) => file.size > ATTACHMENT_MAX_BYTES);
    if (tooBig) {
      setFileError(t('chat.fileTooLarge', { name: tooBig.name, size: formatBytes(ATTACHMENT_MAX_BYTES) }));
      return;
    }
    for (const file of list) {
      const item: PendingUpload = { id: crypto.randomUUID(), file, progress: 0, controller: new AbortController() };
      setUploads((current) => [...current, item]);
      const update = (patch: Partial<PendingUpload>) =>
        setUploads((current) => current.map((u) => (u.id === item.id ? { ...u, ...patch } : u)));
      const body = new FormData();
      body.append('file', file);
      upload<AttachmentResponse>(`/api/channels/${channelId}/attachments`, body, {
        onProgress: (progress) => update({ progress }),
        signal: item.controller.signal,
      }).then(
        ({ attachment }) => update({ attachment, progress: 1 }),
        (err: unknown) => {
          if (err instanceof DOMException && err.name === 'AbortError') return;
          update({ error: err instanceof Error ? err.message : String(err) });
        },
      );
    }
  }

  function removeUpload(id: string) {
    setUploads((current) => {
      current.find((u) => u.id === id)?.controller.abort();
      return current.filter((u) => u.id !== id);
    });
  }

  // The SPOILER_ prefix is in the stored file name, so marking one uploads it again under the new name.
  function toggleSpoiler(item: PendingUpload) {
    const name = item.file.name.startsWith(SPOILER_PREFIX) ? item.file.name.slice(SPOILER_PREFIX.length) : SPOILER_PREFIX + item.file.name;
    removeUpload(item.id);
    addFiles([new File([item.file], name, { type: item.file.type })]);
  }

  const uploading = uploads.some((u) => !u.attachment && !u.error);
  const failedUpload = uploads.some((u) => u.error);
  const trimmed = text.trim();
  const tooLong = trimmed.length > MESSAGE_MAX_LENGTH;
  const slowModeEnd = slowModeSeconds > 0 ? (lastSentAt.get(channelId) ?? 0) + slowModeSeconds * 1000 : 0;
  const now = useNow(slowModeEnd > Date.now());
  const slowModeLeft = Math.max(0, slowModeEnd - now);
  const canSendNow = !uploading && !failedUpload && !tooLong && slowModeLeft === 0;
  const canSend = canSendNow && (trimmed.length > 0 || uploads.length > 0);

  function clearText() {
    setText('');
    writeDraft(channelId, '');
    setMention(null);
  }

  // Returns the text to post, null when the command did its work without a message, or undefined
  // when it can't run and the text should stay in the box.
  function runBuiltin(builtin: BuiltinCommand, arg: string): string | null | undefined {
    if (builtin.text === 'required' && !arg) {
      setCommandError(t('slash.needsText'));
      return undefined;
    }
    const serverId = chat.serverId!;
    const fail = (err: unknown) => setCommandError(err instanceof Error ? err.message : String(err));
    // "@name rest" or "name rest": a person in this server by username or nickname.
    const target = () => {
      const [first = '', ...rest] = arg.split(/\s+/);
      const wanted = first.replace(/^@/, '').toLocaleLowerCase('tr-TR');
      const user = [...users.values()].find(
        (u) => u.username === wanted || chat.names.get(u.id)?.toLocaleLowerCase('tr-TR') === wanted,
      );
      if (!user) setCommandError(t('slash.noSuchMember', { name: first }));
      return user && { user, rest: rest.join(' ') };
    };
    const wholeNumber = (raw: string, min: number, max: number) => {
      const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
      if (value >= min && value <= max) return value;
      setCommandError(t('slash.badNumber', { min, max }));
      return null;
    };
    const confirm = (key: 'clear' | 'kick' | 'ban', values: Record<string, string | number>, run: () => Promise<unknown>) => {
      setConfirmError(null);
      setConfirming({
        title: t(`slash.confirm.${key}.title`),
        message: t(`slash.confirm.${key}.message`, values),
        label: t(`slash.confirm.${key}.label`),
        run,
      });
    };
    switch (builtin.name) {
      case 'clear': {
        const count = wholeNumber(arg, 1, BULK_DELETE_MAX);
        if (count === null) return undefined;
        confirm('clear', { count }, () =>
          api<unknown>(`/api/channels/${channelId}/messages/bulk-delete`, { method: 'POST', body: { count } }),
        );
        return null;
      }
      case 'kick':
      case 'ban': {
        const found = target();
        if (!found) return undefined;
        const reason = found.rest || null;
        const name = nameOf(chat, found.user);
        if (builtin.name === 'kick') {
          confirm('kick', { name }, () =>
            api<unknown>(`/api/servers/${serverId}/members/${found.user.id}`, { method: 'DELETE', body: { reason } }),
          );
        } else {
          confirm('ban', { name }, () =>
            api<unknown>(`/api/servers/${serverId}/bans/${found.user.id}`, { method: 'PUT', body: { reason } }),
          );
        }
        return null;
      }
      case 'timeout': {
        const found = target();
        if (!found) return undefined;
        const minutes = wholeNumber(found.rest, 1, 60 * 24 * 28);
        if (minutes === null) return undefined;
        api<unknown>(`/api/servers/${serverId}/members/${found.user.id}/timeout`, { method: 'PUT', body: { minutes } }).catch(
          fail,
        );
        return null;
      }
      case 'slowmode': {
        const seconds = wholeNumber(arg, 0, 21600);
        if (seconds === null) return undefined;
        api<unknown>(`/api/servers/${serverId}/channels/${channelId}`, {
          method: 'PATCH',
          body: { slowModeSeconds: seconds },
        }).catch(fail);
        return null;
      }
      case 'invite':
        setInviteOpen(true);
        return null;
      case 'me':
        return `_${arg}_`;
      case 'spoiler':
        return `||${arg}||`;
      case 'tts':
        return arg;
      case 'shrug':
      case 'tableflip':
      case 'unflip':
        return [arg, decorations[builtin.name]].filter(Boolean).join(' ');
      case 'gif':
        setGifQuery(arg);
        return null;
      case 'poll':
        openCreatePoll({ id: channelId });
        return null;
      case 'thread':
        openCreateThread(channelId);
        return null;
      case 'nick': {
        const parsed = nicknameSchema.safeParse(arg);
        if (!parsed.success) {
          setCommandError(issueMessage(parsed.error.issues[0]?.message) ?? null);
          return undefined;
        }
        api<unknown>(`/api/servers/${serverId}/members/me/nickname`, { method: 'PATCH', body: { nickname: parsed.data } }).then(
          () => queryClient.invalidateQueries({ queryKey: serverKeys.members(serverId) }),
          fail,
        );
        return null;
      }
    }
  }

  // A sticker goes out with whatever is typed, which is then sent as plain text, never as a command.
  function send(sticker?: ServerSticker) {
    if (sticker ? !canSendNow : !canSend) return;
    const typed = !sticker && /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed);
    const builtin = typed && builtins.find((c) => c.name === typed[1]);
    const tts = builtin ? builtin.name === 'tts' : false;
    let body = trimmed;
    // A bot command typed out in full runs like one picked from the list, the rest going in its first option.
    const typedCommand =
      typed &&
      !builtin &&
      (commands ?? [])
        .flatMap((c) => commandLeaves(c).map((leaf) => ({ command: c, leaf, path: `/${commandPath(c.name, leaf)}` })))
        .filter(({ path }) => trimmed === path || trimmed.startsWith(`${path} `))
        .sort((a, b) => b.path.length - a.path.length)[0];
    if (typedCommand) {
      setCommand({ command: typedCommand.command, leaf: typedCommand.leaf, typed: trimmed.slice(typedCommand.path.length).trim() });
      clearText();
      return;
    }
    if (builtin) {
      const result = runBuiltin(builtin, typed[2]?.trim() ?? '');
      if (result === undefined) return;
      if (result === null) {
        clearText();
        return;
      }
      body = result;
    }
    if (slowModeSeconds > 0) lastSentAt.set(channelId, Date.now());
    const content = encodeMentions(body, users.values(), roles);
    const nonce = crypto.randomUUID();
    const message: ChatMessage = {
      id: `local:${nonce}`,
      channelId,
      author: { id: me.id, username: me.username, displayName: me.displayName, avatarUrl: me.avatarUrl, bot: me.bot, tag: me.tag },
      content,
      createdAt: new Date().toISOString(),
      editedAt: null,
      pinnedAt: null,
      replyTo: replyTo && {
        id: replyTo.id,
        author: replyTo.author,
        webhookName: replyTo.webhook?.name ?? null,
        dailyQuestion: replyTo.system?.type === 'DAILY_QUESTION',
        content: replyTo.content.slice(0, 200),
      },
      attachments: uploads.flatMap((u) => (u.attachment ? [u.attachment] : [])),
      reactions: [],
      mentionIds: [...new Set([...[...content.matchAll(MENTION_PATTERN)].map((m) => m[1]!), ...(replyPing ? [replyAuthorId!] : [])])],
      mentionRoleIds: [],
      everyoneMention: null,
      embeds: [],
      poll: null,
      thread: null,
      webhook: null,
      richEmbeds: [],
      components: [],
      interaction: null,
      forward: null,
      publishedAt: null,
      crosspost: null,
      sticker: sticker ? { id: sticker.id, name: sticker.name, url: sticker.url } : null,
      system: null,
      silent: false,
      suppressEmbeds: false,
      tts,
      nonce,
      localState: 'sending',
    };
    upsertMessage(message);
    const sentUploads = uploads;
    void deliver(message).then((err) => {
      // An AutoMod block hands the message back to the composer with the server's notice.
      if (!(err instanceof ApiError) || err.code !== 'AUTOMOD_BLOCKED') return;
      removeMessage(channelId, message.id);
      setCommandError(err.message);
      if (readDraft(channelId)) return;
      writeDraft(channelId, trimmed);
      setText(trimmed);
      setUploads((current) => (current.length > 0 ? current : sentUploads));
    });
    clearText();
    setUploads([]);
    onCancelReply();
    onSent();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (autocompleteOpen && mention) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const step = e.key === 'ArrowDown' ? 1 : -1;
        setMention({ ...mention, index: (activeIndex + step + candidates.length) % candidates.length });
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const choice = candidates[activeIndex];
        if (choice) pick(choice);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMention(null);
        return;
      }
    }
    if (e.key === 'ArrowUp' && !text && !command && uploads.length === 0 && onEditLast()) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape' && replyTo) {
      e.preventDefault();
      onCancelReply();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    if (!canAttach || e.clipboardData.files.length === 0) return;
    e.preventDefault();
    addFiles(e.clipboardData.files);
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files.length > 0) addFiles(e.dataTransfer.files);
  }

  const replyName =
    replyTo?.system?.type === 'DAILY_QUESTION'
      ? t('question.title', { ns: 'rituals' })
      : replyTo?.author
        ? nameOf(chat, replyTo.author)
        : (replyTo?.webhook?.name ?? t('chat.unknownUser'));
  const altAttachment = altFor ? uploads.find((u) => u.id === altFor)?.attachment : undefined;

  return (
    <div
      ref={composerRoot}
      data-composer
      className="relative shrink-0 px-4 pb-1"
      onDragOver={(e) => {
        if (!canAttach || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={onDrop}
    >
      {autocompleteOpen && mention?.trigger === '/' && (
        <CommandSuggestions
          id={listboxId}
          candidates={candidates as CommandCandidate[]}
          activeIndex={activeIndex}
          onPick={pick}
          onActivate={(index) => setMention({ ...mention, index })}
        />
      )}
      {autocompleteOpen && mention?.trigger !== '/' && (
        <ul
          id={listboxId}
          role="listbox"
          aria-label={t(mention?.trigger === ':' ? 'emoji.suggestions' : 'chat.mentionSuggestions')}
          className="sis-pop-in absolute right-4 bottom-full left-4 mb-1 flex max-h-64 flex-col overflow-y-auto rounded-lg border border-border bg-raised p-1.5 shadow-pop [--sis-pop-origin:bottom]"
        >
          {candidates.map((candidate, i) => (
            <li
              key={keyOf(candidate)}
              id={`${listboxId}-${i}`}
              role="option"
              aria-selected={i === activeIndex}
              onPointerDown={(e) => {
                e.preventDefault();
                pick(candidate);
              }}
              className="flex h-9 cursor-pointer items-center gap-2 rounded-md px-2 text-sm font-medium aria-selected:bg-hover"
            >
              {candidate.kind === 'user' ? (
                <>
                  <Avatar user={candidate.user} size="sm" />
                  {nameOf(chat, candidate.user)}
                  {candidate.user.bot && <BotBadge />}
                  {chat.names.get(candidate.user.id) !== candidate.user.username && chat.names.has(candidate.user.id) && (
                    <span className="truncate text-xs text-faint">{candidate.user.username}</span>
                  )}
                </>
              ) : candidate.kind === 'unicode' ? (
                <>
                  <span aria-hidden className="flex size-6 items-center justify-center text-xl leading-none">
                    {candidate.emoji}
                  </span>
                  :{candidate.name}:
                </>
              ) : candidate.kind === 'emoji' ? (
                <>
                  <img src={candidate.emoji.url} alt="" className="size-6 object-contain" />:{candidate.emoji.name}:
                </>
              ) : candidate.kind === 'role' ? (
                <>
                  <span
                    aria-hidden
                    className="flex size-5 items-center justify-center rounded-md bg-hover text-xs font-semibold"
                    style={{ color: readableColor(candidate.role.color) }}
                  >
                    @
                  </span>
                  <span className="truncate font-medium" style={{ color: readableColor(candidate.role.color) }}>
                    @{candidate.role.name}
                  </span>
                  <span className="ml-auto shrink-0 text-xs text-faint">{t('chat.mentionRole')}</span>
                </>
              ) : candidate.kind === 'everyone' || candidate.kind === 'here' ? (
                <>
                  <span aria-hidden className="flex size-5 items-center justify-center rounded-md bg-raised text-xs text-muted">
                    @
                  </span>
                  @{candidate.kind}
                  <span className="truncate text-xs text-faint">
                    {t(candidate.kind === 'everyone' ? 'chat.mentionEveryone' : 'chat.mentionHere')}
                  </span>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <div className={`rounded-lg border bg-raised focus-within:outline-1 focus-within:outline-focus ${dragging ? 'border-accent' : 'border-transparent'}`}>
        {replyTo && (
          <div className="flex items-center gap-2 rounded-t-lg bg-sunken/30 py-1.5 pr-2 pl-4 text-sm text-muted">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">
                <Trans t={t} i18nKey="chat.replyingTo" values={{ name: replyName }} components={{ b: <strong className="font-semibold text-text" /> }} />
              </span>
              {replyTo.content && (
                <span className="truncate text-xs text-faint">
                  <InlineMarkdown content={replyTo.content} />
                </span>
              )}
            </span>
            {replyAuthorId && (
              <button
                type="button"
                aria-pressed={replyPing}
                aria-label={t('chat.replyPing')}
                title={t(replyPing ? 'chat.replyPingOn' : 'chat.replyPingOff', { name: replyName })}
                onClick={() => setUnpingedReply(replyPing ? replyTo!.id : null)}
                className="shrink-0 rounded-full border border-border px-2 py-0.5 text-xs font-semibold text-muted hover:bg-hover hover:text-text aria-pressed:border-accent/60 aria-pressed:text-accent"
              >
                {t(replyPing ? 'chat.replyPingOnShort' : 'chat.replyPingOffShort')}
              </button>
            )}
            <button
              type="button"
              aria-label={t('chat.cancelReply')}
              title={t('chat.cancelReply')}
              onClick={onCancelReply}
              className="group/close flex size-7 shrink-0 items-center justify-center rounded-full"
            >
              <span className="flex size-[18px] items-center justify-center rounded-full bg-muted text-raised transition-colors duration-(--sis-duration-fast) ease-sis group-hover/close:bg-text [&_svg]:size-3">
                <CloseIcon />
              </span>
            </button>
          </div>
        )}
        {uploads.length > 0 && (
          <ul className="flex flex-wrap gap-2 border-b border-field-border/20 p-2">
            {uploads.map((item) => (
              <li
                key={item.id}
                className={`flex max-w-56 items-center gap-2 rounded-md border bg-canvas px-2 py-1 text-xs ${
                  item.error ? 'border-danger' : 'border-border'
                }`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-text">{item.file.name}</span>
                  {item.error ? (
                    <span className="block text-danger">{item.error}</span>
                  ) : item.attachment ? (
                    <span className="block text-faint">{formatBytes(item.file.size)}</span>
                  ) : (
                    <progress
                      value={item.progress}
                      max={1}
                      aria-label={t('chat.uploading', { name: item.file.name })}
                      className="block h-1 w-full accent-accent"
                    />
                  )}
                </span>
                {item.file.type.startsWith('image/') && (
                  <button
                    type="button"
                    aria-pressed={item.file.name.startsWith(SPOILER_PREFIX)}
                    title={tAdmin('media.markSpoiler')}
                    onClick={() => toggleSpoiler(item)}
                    className="h-6 shrink-0 rounded-sm px-1.5 text-[11px] font-semibold text-muted hover:bg-hover hover:text-text aria-pressed:bg-accent-soft aria-pressed:text-text"
                  >
                    {tAdmin('media.spoiler')}
                  </button>
                )}
                {item.attachment?.contentType.startsWith('image/') && (
                  <button
                    type="button"
                    aria-label={t('alt.edit', { ns: 'messageView', name: item.file.name })}
                    title={item.attachment.description ?? t('alt.edit', { ns: 'messageView', name: item.file.name })}
                    onClick={() => setAltFor(item.id)}
                    className={`flex h-6 shrink-0 items-center rounded-sm px-1 text-[0.7rem] font-semibold hover:bg-hover ${
                      item.attachment.description ? 'text-text' : 'text-muted'
                    }`}
                  >
                    ALT
                  </button>
                )}
                <button
                  type="button"
                  aria-label={t('chat.removeFile', { name: item.file.name })}
                  onClick={() => removeUpload(item.id)}
                  className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted hover:bg-hover hover:text-text"
                >
                  <CloseIcon />
                </button>
              </li>
            ))}
          </ul>
        )}
        {command ? (
          <CommandForm
            key={keyOf({ kind: 'command', ...command })}
            command={command.command}
            leaf={command.leaf}
            typed={command.typed}
            channelId={channelId}
            onCancel={() => {
              setCommand(null);
              requestAnimationFrame(() => textareaRef.current?.focus());
            }}
            onDone={() => {
              setCommand(null);
              onSent();
              requestAnimationFrame(() => textareaRef.current?.focus());
            }}
          />
        ) : (
        <div className="flex items-end gap-1 px-2 py-2">
          <span ref={moreHost} className="contents">
            <Menu label={t('chat.moreActions')} items={moreItems} buttonClassName={plusButton} up>
              <span className="flex size-6 items-center justify-center rounded-full bg-muted text-raised transition-colors duration-(--sis-duration-fast) ease-sis group-hover/plus:bg-text group-aria-expanded/plus:bg-text [&_svg]:size-4 [&_svg]:stroke-[2.5]">
                <PlusIcon />
              </span>
            </Menu>
          </span>
          {/* On a touch screen the send button takes the microphone's place once there is text, as on Discord. */}
          <span className={canSend ? 'contents pointer-coarse:hidden' : 'contents'}>{voiceButton}</span>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            aria-label={t('chat.messageInput')}
            data-focus-fallback={finePointer || undefined}
            placeholder={placeholder}
            aria-autocomplete="list"
            aria-controls={autocompleteOpen ? listboxId : undefined}
            aria-activedescendant={autocompleteOpen ? `${listboxId}-${activeIndex}` : undefined}
            onChange={(e) => updateText(e.target.value, e.target.selectionStart)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onBlur={() => setMention(null)}
            className="sis-bare-input max-h-[40vh] min-h-8 flex-1 resize-none bg-transparent px-1 py-1.5 text-base text-text placeholder:truncate placeholder:text-faint"
          />
          {canAttach && gifsEnabled && (
            <button
              type="button"
              className={`${toolButton} max-sm:hidden`}
              aria-label={t('gif.button')}
              title={t('gif.button')}
              data-gif-toggle
              aria-expanded={gifQuery !== null}
              onClick={() => setGifQuery((open) => (open === null ? '' : null))}
            >
              <GifIcon />
            </button>
          )}
          <button
            type="button"
            className={`${toolButton} max-sm:hidden`}
            aria-label={t('stickers.button', { ns: 'expressions' })}
            title={t('stickers.button', { ns: 'expressions' })}
            data-sticker-toggle
            aria-expanded={stickersOpen}
            onClick={() => setStickersOpen((open) => !open)}
          >
            <StickerIcon />
          </button>
          <button
            ref={emojiButton}
            type="button"
            className={`${toolButton} hover:text-accent aria-expanded:text-accent`}
            aria-label={t('emoji.add')}
            title={t('emoji.add')}
            aria-expanded={emojiOpen}
            onClick={() => setEmojiOpen((open) => !open)}
          >
            <SmileIcon />
          </button>
          {/* Phones have no Enter to rely on; the press keeps focus so the keyboard stays open. */}
          {canSend && (
            <button
              type="button"
              className={`${toolButton} text-accent! pointer-fine:hidden`}
              aria-label={t('chat.sendMessage')}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => send()}
            >
              <SendIcon />
            </button>
          )}
        </div>
        )}
      </div>
      {inviteOpen && chat.serverId && <InviteDialog serverId={chat.serverId} onClose={() => setInviteOpen(false)} />}
      {scheduling && (
        <TimeDialog
          title={tRead('scheduled.title')}
          submitLabel={tRead('scheduled.submit')}
          initial={new Date(Date.now() + 60 * 60_000)}
          onSubmit={async (sendAt) => {
            await scheduleMessage(channelId, { content: encodeMentions(trimmed, users.values(), roles), replyToId: replyTo?.id ?? null, sendAt });
            clearText();
            onCancelReply();
            setScheduledNote(tRead('scheduled.scheduledFor', { time: formatDateTime(sendAt) }));
            setTimeout(() => setScheduledNote(null), 5000);
          }}
          onClose={() => setScheduling(false)}
        />
      )}
      {scheduledOpen && <ScheduledDialog channelId={channelId} onClose={() => setScheduledOpen(false)} />}
      {timestampOpen && (
        <TimestampDialog
          onClose={() => setTimestampOpen(false)}
          onInsert={(markup) => {
            setTimestampOpen(false);
            const caret = textareaRef.current?.selectionStart ?? text.length;
            const gap = caret > 0 && !/\s/.test(text[caret - 1] ?? '') ? ' ' : '';
            insertAt(`${gap}${markup} `, caret, caret);
          }}
        />
      )}
      {altAttachment && (
        <AltTextDialog
          channelId={channelId}
          attachments={[altAttachment]}
          onSaved={(saved) => setUploads((current) => current.map((u) => (u.id === altFor ? { ...u, attachment: saved } : u)))}
          onClose={() => setAltFor(null)}
        />
      )}
      {confirming && (
        <ConfirmDialog
          title={confirming.title}
          message={confirming.message}
          confirmLabel={confirming.label}
          pending={confirmPending}
          error={confirmError}
          onClose={() => setConfirming(null)}
          onConfirm={() => {
            setConfirmPending(true);
            confirming.run().then(
              () => setConfirming(null),
              (err: unknown) => setConfirmError(err instanceof Error ? err.message : String(err)),
            ).finally(() => setConfirmPending(false));
          }}
        />
      )}
      {gifQuery !== null && (
        <GifDialog channelId={channelId} initialQuery={gifQuery} onClose={() => setGifQuery(null)} onSent={onSent} />
      )}
      {stickersOpen && (
        <StickerPanel
          serverId={chat.serverId}
          disabled={!canSendNow}
          onClose={() => setStickersOpen(false)}
          onPick={(sticker) => {
            send(sticker);
            setStickersOpen(false);
          }}
        />
      )}
      {emojiOpen && emojiAnchor() && (
        <EmojiPopover
          anchor={emojiAnchor()!}
          serverEmojis={emojis}
          onClose={() => setEmojiOpen(false)}
          onSelect={(emoji) => {
            const textarea = textareaRef.current;
            const start = textarea?.selectionStart ?? text.length;
            const end = textarea?.selectionEnd ?? text.length;
            insertAt(emoji, start, end);
          }}
        />
      )}
      <div className="flex min-h-5 items-center gap-3 px-1 text-xs">
        <TypingLine channelId={channelId} />
        {scheduledHere.length > 0 && (
          <button
            type="button"
            onClick={() => setScheduledOpen(true)}
            className="flex shrink-0 items-center gap-1 text-muted hover:text-text"
          >
            <ClockIcon />
            {tRead('scheduled.bar', { count: scheduledHere.length })}
          </button>
        )}
        {scheduledNote && <span role="status" className="shrink-0 text-muted">{scheduledNote}</span>}
        {slowModeSeconds > 0 && (
          <span className={`ml-auto shrink-0 ${slowModeLeft > 0 ? 'text-text' : 'text-faint'}`}>
            {slowModeLeft > 0
              ? t('chat.slowModeWait', { time: formatRemaining(slowModeLeft) })
              : t('chat.slowMode', { time: formatRemaining(slowModeSeconds * 1000) })}
          </span>
        )}
        {tooLong && (
          <span className="ml-auto text-danger">
            {t('chat.tooLong', { count: trimmed.length - MESSAGE_MAX_LENGTH })}
          </span>
        )}
      </div>
      <FormError message={fileError ?? commandError} />
    </div>
  );
}

// Built-ins first, then each server bot's commands; the rail on the left jumps to a source's group.
function CommandSuggestions({ id, candidates, activeIndex, onPick, onActivate }: {
  id: string;
  candidates: CommandCandidate[];
  activeIndex: number;
  onPick: (candidate: CommandCandidate) => void;
  onActivate: (index: number) => void;
}) {
  const { t } = useTranslation();
  const list = useRef<HTMLUListElement>(null);
  const sourceOf = (c: CommandCandidate) => {
    if (c.kind === 'command') return { id: c.command.bot.id, name: displayNameOf(c.command.bot), user: c.command.bot };
    return { id: 'builtin', name: t('slash.builtin'), user: null };
  };
  const groups: { source: ReturnType<typeof sourceOf>; first: number }[] = [];
  candidates.forEach((candidate, i) => {
    const source = sourceOf(candidate);
    if (groups.at(-1)?.source.id !== source.id) groups.push({ source, first: i });
  });
  const activeGroup = groups.findLast((g) => g.first <= activeIndex);

  useEffect(() => {
    document.getElementById(`${id}-${activeIndex}`)?.scrollIntoView({ block: 'nearest' });
  }, [id, activeIndex]);

  const sourceIcon = ({ user }: (typeof groups)[number]['source'], size: string) =>
    user ? <Avatar user={user} size="sm" /> : <span aria-hidden className={`sis-logo sis-logo-mark block ${size}`} />;

  return (
    <div className="sis-pop-in absolute right-4 bottom-full left-4 mb-1 flex max-h-80 overflow-hidden rounded-lg border border-border bg-raised shadow-pop [--sis-pop-origin:bottom]">
      {groups.length > 1 && (
        <div className="flex shrink-0 flex-col gap-1 overflow-y-auto border-r border-border bg-surface p-1.5 max-sm:hidden">
          {groups.map((group) => (
            <button
              key={group.source.id}
              type="button"
              tabIndex={-1}
              aria-label={group.source.name}
              title={group.source.name}
              onPointerDown={(e) => {
                e.preventDefault();
                onActivate(group.first);
                list.current?.querySelector(`[data-group="${group.first}"]`)?.scrollIntoView({ block: 'start' });
              }}
              className={`flex size-9 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-text ${
                group === activeGroup ? 'bg-hover text-text' : ''
              }`}
            >
              {sourceIcon(group.source, 'size-5')}
            </button>
          ))}
        </div>
      )}
      <ul ref={list} id={id} role="listbox" aria-label={t('commands.suggestions', { ns: 'developers' })} className="min-w-0 flex-1 overflow-y-auto p-1">
        {candidates.map((candidate, i) => {
          const group = groups.find((g) => g.first === i);
          const name = candidate.kind === 'builtin' ? candidate.command.name : commandPath(candidate.command.name, candidate.leaf);
          const description = candidate.kind === 'builtin' ? t(`slash.${candidate.command.name}`) : candidate.leaf.description;
          return (
            <Fragment key={keyOf(candidate)}>
              {group && (
                <li
                  role="presentation"
                  data-group={i}
                  className="flex items-center gap-2 px-2 pt-2 pb-1 text-xs font-semibold text-muted"
                >
                  {sourceIcon(group.source, 'size-4')}
                  {group.source.name}
                </li>
              )}
              <li
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === activeIndex}
                onPointerDown={(e) => {
                  e.preventDefault();
                  onPick(candidate);
                }}
                onPointerMove={() => i !== activeIndex && onActivate(i)}
                className="flex cursor-pointer flex-col rounded-md px-2 py-1.5 aria-selected:bg-hover"
              >
                <span className="font-mono text-sm font-medium text-text">
                  /{name}
                  {candidate.kind === 'builtin' && candidate.command.text !== 'none' && (
                    <span className="ml-2 font-sans font-normal text-faint">{t(`slash.args.${candidate.command.name}`)}</span>
                  )}
                </span>
                <span className="truncate text-sm text-muted">{description}</span>
              </li>
            </Fragment>
          );
        })}
      </ul>
    </div>
  );
}

function TypingLine({ channelId }: { channelId: string }) {
  const { t } = useTranslation();
  const chat = useChat();
  const { showTyping } = useAppearance();
  const names = useTypingUsers(channelId)
    .filter((id) => id !== chat.meId)
    .map((id) => {
      const user = chat.users.get(id);
      return user ? nameOf(chat, user) : t('chat.unknownUser');
    });
  if (!showTyping) return null;
  const name = <strong className="font-semibold text-text" />;
  return (
    <span aria-live="polite" className="flex min-w-0 items-center gap-1.5 text-muted">
      {names.length > 0 && (
        <span aria-hidden className="flex shrink-0 items-center gap-0.5">
          {[0, 150, 300].map((delay) => (
            <span key={delay} className="size-1 rounded-full bg-muted motion-safe:animate-bounce" style={{ animationDelay: `${delay}ms` }} />
          ))}
        </span>
      )}
      <span className="truncate">
        {names.length === 1 && <Trans t={t} i18nKey="chat.typingOne" values={{ a: names[0] }} components={{ b: name }} />}
        {names.length === 2 && <Trans t={t} i18nKey="chat.typingTwo" values={{ a: names[0], b: names[1] }} components={{ b: name }} />}
        {names.length > 2 && t('chat.typingMany')}
      </span>
    </span>
  );
}
