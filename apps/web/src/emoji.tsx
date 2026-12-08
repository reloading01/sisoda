import { searchEmojis, skinTones, type ExpressionsResponse, type ServerEmoji, type SkinTone } from '@sisoda/shared';
import { defaultEmojiDataResolver, EmojiPicker } from 'frimousse';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, useCurrentUser } from './api';
import { updatePreferences } from './favorites';
import { ClockIcon } from './icons';

// Served from our own origin (see vite.config.ts); the CSP blocks the default CDN.
const emojibaseUrl = '/emojibase';
const width = 360;
const height = 420;
const margin = 8;

// Emojibase groups in display order, keyed by the English label the picker gives each header.
const groups = [
  { key: 'smileys', label: 'Smileys & emotion', icon: '😀' },
  { key: 'people', label: 'People & body', icon: '👋' },
  { key: 'nature', label: 'Animals & nature', icon: '🐻' },
  { key: 'food', label: 'Food & drink', icon: '🍔' },
  { key: 'travel', label: 'Travel & places', icon: '🚗' },
  { key: 'activities', label: 'Activities', icon: '⚽' },
  { key: 'objects', label: 'Objects', icon: '💡' },
  { key: 'symbols', label: 'Symbols', icon: '❤️' },
  { key: 'flags', label: 'Flags', icon: '🏳️' },
] as const;
type GroupKey = (typeof groups)[number]['key'];

interface EmojiEntry {
  emoji: string;
  label: string;
  tags: string[];
  shortcodes: string[];
  // Turkish search words; the dataset itself is English only.
  keywords: string[];
  // The same emoji in each skin tone, for those that have them.
  skins?: Partial<Record<SkinTone, string>> | undefined;
}

export const withTone = (entry: EmojiEntry, tone: SkinTone) => (tone !== 'none' && entry.skins?.[tone]) || entry.emoji;

const expressionsKey = ['expressions'] as const;

// Emoji and stickers of every server the user is in; usable in any server and in DMs.
export function useExpressions() {
  return useQuery({
    queryKey: expressionsKey,
    queryFn: async () => (await api<ExpressionsResponse>('/api/users/me/expressions')).servers,
    staleTime: 5 * 60 * 1000,
  });
}

const bare = (emoji: string) => emoji.replaceAll('\uFE0F', '');

// Emojibase order, limited to what this device can draw, with GitHub-style shortcodes (":thumbsup:").
export function useEmojiIndex(enabled: boolean) {
  return useQuery({
    queryKey: ['emoji-index'],
    enabled,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      const [data, res, { EMOJI_KEYWORDS_TR }] = await Promise.all([
        defaultEmojiDataResolver('en', { emojibaseUrl, signal }),
        fetch(`${emojibaseUrl}/en/shortcodes/github.json`, { signal }),
        import('@sisoda/shared/emojiKeywordsTr'),
      ]);
      if (!res.ok) throw new Error(`emoji shortcodes: ${res.status}`);
      const turkishKeywords = new Map(Object.entries(EMOJI_KEYWORDS_TR).map(([emoji, words]) => [bare(emoji), words]));
      const byHexcode = (await res.json()) as Record<string, string | string[]>;
      const shortcodes = new Map(
        Object.entries(byHexcode).map(([hexcode, names]) => [
          bare(String.fromCodePoint(...hexcode.split('-').map((hex) => parseInt(hex, 16)))),
          Array.isArray(names) ? names : [names],
        ]),
      );
      return data.emojis.map(
        (e): EmojiEntry => ({
          emoji: e.emoji,
          label: e.label,
          tags: e.tags,
          shortcodes: shortcodes.get(bare(e.emoji)) ?? [],
          keywords: turkishKeywords.get(bare(e.emoji)) ?? [],
          skins: e.skins,
        }),
      );
    },
  }).data;
}

// Same key and size as the Android app, newest first; holds unicode and <:name:id> server emoji.
const recentKey = 'sisoda.recentEmojis';
const RECENT_MAX = 24;
const quickDefaults = ['👍', '❤️', '😂', '😮', '😢'];

function recentEmojis(): string[] {
  const value: unknown = JSON.parse(localStorage.getItem(recentKey) ?? '[]');
  return Array.isArray(value) ? value.filter((e): e is string => typeof e === 'string') : [];
}

export function rememberEmoji(emoji: string) {
  localStorage.setItem(recentKey, JSON.stringify([emoji, ...recentEmojis().filter((e) => e !== emoji)].slice(0, RECENT_MAX)));
}

// The long-press sheet's reaction row: recent unicode emoji, topped up with common ones.
export function quickReactions(count = 5) {
  const recent = recentEmojis().filter((e) => !e.startsWith('<'));
  return [...new Set([...recent, ...quickDefaults])].slice(0, count);
}

const groupButton =
  'flex size-8 shrink-0 items-center justify-center rounded-md text-lg leading-none text-muted opacity-60 grayscale transition-[opacity,filter,background-color,color] duration-(--sis-duration-fast) ease-sis hover:bg-hover hover:text-text hover:opacity-100 hover:grayscale-0 aria-[current=true]:bg-hover aria-[current=true]:text-text aria-[current=true]:opacity-100 aria-[current=true]:grayscale-0';

// Anchored to the button that opened it; on narrow screens it becomes a bottom sheet.
const customToken = (emoji: ServerEmoji) => `<${emoji.animated ? 'a' : ''}:${emoji.name}:${emoji.id}>`;
const toneSamples: Record<SkinTone, string> = {
  none: '✋',
  light: '✋🏻',
  'medium-light': '✋🏼',
  medium: '✋🏽',
  'medium-dark': '✋🏾',
  dark: '✋🏿',
};

// Anchored to the button that opened it; on narrow screens it becomes a bottom sheet. Server emoji
// lists the current server's (serverEmojis) first, then those of the user's other servers.
export function EmojiPopover({
  anchor,
  onSelect,
  onClose,
  serverEmojis = [],
  title,
}: {
  anchor: HTMLElement;
  // Unicode emoji, or <:name:id> for a server emoji.
  onSelect: (emoji: string) => void;
  onClose: () => void;
  serverEmojis?: ServerEmoji[];
  // Shown above the picker, like "Süper tepki ekle".
  title?: string | undefined;
}) {
  const { t } = useTranslation();
  const { t: tRead } = useTranslation('reading');
  const tone = useCurrentUser().preferences.emojiSkinTone;
  const [choosingTone, setChoosingTone] = useState(false);
  const others = useExpressions().data ?? [];
  const here = new Set(serverEmojis.map((e) => e.id));
  const serverGroups = [
    ...(serverEmojis.length > 0 ? [{ id: 'here', name: null as string | null, emojis: serverEmojis }] : []),
    ...others.map((s) => ({ id: s.id, name: s.name as string | null, emojis: s.emojis.filter((e) => !here.has(e.id)) })).filter((g) => g.emojis.length > 0),
  ];
  const allCustom = new Map(serverGroups.flatMap((g) => g.emojis).map((e) => [customToken(e), e]));
  // Server emoji stay in the recents only while the user can still use them.
  const recent = recentEmojis().filter((e) => !e.startsWith('<') || allCustom.has(e));
  const hasServer = serverGroups.length > 0;
  const [section, setSection] = useState<'recent' | 'server' | GroupKey>(recent.length > 0 ? 'recent' : 'smileys');
  const [jump, setJump] = useState<{ key: GroupKey } | null>(null);
  const [filter, setFilter] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const narrow = window.innerWidth < width + margin * 4;
  const columns = narrow ? 8 : 9;
  const [search, setSearch] = useState('');
  const [active, setActive] = useState(0);
  const searching = search.trim() !== '';
  const index = useEmojiIndex(true);
  const shortcodes = useMemo(() => new Map((index ?? []).map((e) => [bare(e.emoji), e.shortcodes[0]])), [index]);
  const shortcodeOf = (emoji: string) => {
    const code = shortcodes.get(bare(emoji).replace(/[\u{1F3FB}-\u{1F3FF}]/gu, ''));
    return code ? `:${code}:` : undefined;
  };
  const results = searching ? searchEmojis(index ?? [], search, (e) => [...e.keywords, e.label, ...e.shortcodes], (e) => e.tags) : [];
  // The server list has its own filter; recents sit under the main search, which stays usable.
  const overlay = section === 'server';

  function pick(emoji: string) {
    rememberEmoji(emoji);
    onSelect(emoji);
    onClose();
  }

  function onSearchKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[e.key];
    if (step && results.length > 0) {
      e.preventDefault();
      setActive(Math.min(Math.max(active + step, 0), results.length - 1));
    } else if (e.key === 'Enter' && results[active]) {
      e.preventDefault();
      pick(withTone(results[active], tone));
    }
  }

  useLayoutEffect(() => {
    if (narrow) return;
    const rect = anchor.getBoundingClientRect();
    const left = Math.min(Math.max(margin, rect.right - width), window.innerWidth - width - margin);
    const above = rect.top - height - margin;
    const top = above >= margin ? above : Math.min(rect.bottom + margin, window.innerHeight - height - margin);
    setPosition({ left, top });
  }, [anchor, narrow]);

  useEffect(() => {
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node;
      if (!ref.current?.contains(target) && !anchor.contains(target)) onClose();
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      onClose();
      anchor.focus();
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [anchor, onClose]);

  useEffect(() => {
    const viewport = viewportRef.current;
    const group = jump && viewport?.querySelector(`[data-group="${jump.key}"]`)?.parentElement;
    if (!viewport || !group) return;
    viewport.scrollTop += group.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
  }, [jump]);

  function onViewportScroll() {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const top = viewport.getBoundingClientRect().top + 1;
    let current: GroupKey | null = null;
    for (const header of viewport.querySelectorAll<HTMLElement>('[data-group]')) {
      if ((header.parentElement?.getBoundingClientRect().top ?? Infinity) <= top) current = header.dataset.group as GroupKey;
    }
    if (current) setSection(current);
  }

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={title ?? t('emoji.title')}
      className={`sis-pop-in fixed z-40 flex flex-col overflow-hidden rounded-lg border border-border bg-raised shadow-pop ${
        narrow ? 'inset-x-2 bottom-2 h-[min(420px,65vh)] [--sis-pop-origin:bottom]' : ''
      }`}
      style={narrow ? undefined : { width, height, left: position?.left ?? -9999, top: position?.top ?? -9999 }}
    >
      {title && <p className="border-b border-border px-3 py-1.5 text-xs font-semibold text-accent">{title}</p>}
      <div className="flex min-h-0 flex-1">
        <div
          role="toolbar"
          aria-label={t('emoji.groupNav')}
          aria-orientation="vertical"
          className="flex w-11 shrink-0 flex-col items-center gap-0.5 overflow-y-auto bg-sunken/30 py-1.5"
        >
          {recent.length > 0 && (
            <button
              type="button"
              aria-label={t('emoji.recent')}
              title={t('emoji.recent')}
              aria-current={section === 'recent'}
              onClick={() => setSection('recent')}
              className={groupButton}
            >
              <ClockIcon />
            </button>
          )}
          {hasServer && (
            <button
              type="button"
              aria-label={t('emoji.server')}
              title={t('emoji.server')}
              aria-current={section === 'server'}
              onClick={() => setSection('server')}
              className={groupButton}
            >
              <img src={serverGroups[0]!.emojis[0]!.url} alt="" className="size-5 object-contain" />
            </button>
          )}
          {(recent.length > 0 || hasServer) && <span aria-hidden className="my-1 h-px w-5 shrink-0 bg-field-border/40" />}
          {groups.map((group) => (
            <button
              key={group.key}
              type="button"
              aria-label={t(`emoji.groups.${group.key}`)}
              title={t(`emoji.groups.${group.key}`)}
              aria-current={section === group.key}
              onClick={() => {
                setSection(group.key);
                setJump({ key: group.key });
              }}
              className={groupButton}
            >
              <span aria-hidden>{group.icon}</span>
            </button>
          ))}
        </div>
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          {section === 'server' && (
            <div className="absolute inset-0 z-10 flex flex-col rounded-b-lg bg-raised">
              <div className="p-2">
                <input
                  autoFocus
                  type="search"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder={t('emoji.searchServer')}
                  aria-label={t('emoji.searchServer')}
                  className="h-8 w-full rounded-md border border-field-border bg-field px-2 text-sm text-text placeholder:text-faint"
                />
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
                {serverGroups.map((group) => {
                  const shown = group.emojis.filter((e) => e.name.toLowerCase().includes(filter.trim().toLowerCase()));
                  if (shown.length === 0) return null;
                  return (
                    <section key={group.id} aria-label={group.name ?? t('emoji.server')}>
                      {(group.name || serverGroups.length > 1) && (
                        <p className="truncate px-1.5 pt-1 pb-1 text-xs font-semibold text-faint">{group.name ?? t('emoji.thisServer')}</p>
                      )}
                      <div className="grid auto-rows-min grid-cols-8 gap-0.5">
                        {shown.map((emoji) => (
                          <button
                            key={emoji.id}
                            type="button"
                            title={`:${emoji.name}:`}
                            aria-label={`:${emoji.name}:`}
                            onClick={() => pick(customToken(emoji))}
                            className="flex size-8 items-center justify-center rounded-md hover:bg-hover"
                          >
                            <img src={emoji.url} alt="" loading="lazy" className="size-6 object-contain" />
                          </button>
                        ))}
                      </div>
                    </section>
                  );
                })}
              </div>
            </div>
          )}
          <div className="flex items-center gap-1 p-2" inert={overlay}>
            <input
              autoFocus={!overlay}
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setActive(0);
              }}
              onKeyDown={onSearchKeyDown}
              placeholder={t('emoji.searchHint')}
              aria-label={t('emoji.search')}
              autoComplete="off"
              spellCheck={false}
              className="h-8 min-w-0 flex-1 rounded-md border border-field-border bg-field px-2 text-sm text-text placeholder:text-faint"
            />
            <div className="relative">
              <button
                type="button"
                aria-label={tRead('skinTone.label')}
                title={tRead('skinTone.label')}
                aria-expanded={choosingTone}
                onClick={() => setChoosingTone(!choosingTone)}
                className="flex size-8 items-center justify-center rounded-md text-lg hover:bg-hover"
              >
                {toneSamples[tone]}
              </button>
              {choosingTone && (
                <div
                  role="radiogroup"
                  aria-label={tRead('skinTone.label')}
                  className="absolute top-full right-0 z-20 mt-1 flex gap-0.5 rounded-md border border-border bg-raised p-1 shadow-pop"
                >
                  {skinTones.map((value) => (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={tone === value}
                      aria-label={tRead(`skinTone.tones.${value}`)}
                      title={tRead(`skinTone.tones.${value}`)}
                      onClick={() => {
                        setChoosingTone(false);
                        updatePreferences({ emojiSkinTone: value }).catch((err: unknown) => console.error('Saving the skin tone failed', err));
                      }}
                      className="flex size-8 items-center justify-center rounded-md text-lg hover:bg-hover aria-checked:bg-accent-soft"
                    >
                      {toneSamples[value]}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
          <EmojiPicker.Root
            className="flex min-h-0 w-full flex-1 flex-col"
            skinTone={tone}
            locale="en"
            emojibaseUrl={emojibaseUrl}
            columns={columns}
            onEmojiSelect={({ emoji }) => pick(emoji)}
          >
            <div className="relative flex min-h-0 flex-1 flex-col">
              {section === 'recent' && !searching && (
                <div className="absolute inset-0 z-10 flex flex-col overflow-y-auto rounded-b-lg bg-raised px-1.5 pb-2">
                  <p className="px-1.5 pt-2 pb-1 text-xs font-semibold text-faint">{t('emoji.recent')}</p>
                  <div className="grid auto-rows-min gap-0.5" style={{ gridTemplateColumns: `repeat(${columns}, 2rem)` }}>
                    {recent.map((emoji) => {
                      const custom = /^<a?:(\w+):([0-9a-f-]{36})>$/.exec(emoji);
                      return (
                        <button
                          key={emoji}
                          type="button"
                          title={custom ? `:${custom[1]}:` : emoji}
                          aria-label={custom ? `:${custom[1]}:` : emoji}
                          onClick={() => pick(emoji)}
                          className="flex size-8 items-center justify-center rounded-md text-xl hover:bg-hover"
                        >
                          {custom ? (
                            <img src={allCustom.get(emoji)?.url} alt="" loading="lazy" className="size-6 object-contain" />
                          ) : (
                            emoji
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              {searching && (
                <div className="absolute inset-0 z-10 overflow-y-auto bg-raised px-1.5 pb-2">
                  {results.length === 0 ? (
                    <p className="flex h-full items-center justify-center text-sm text-muted">{index ? t('emoji.empty') : t('common.loading')}</p>
                  ) : (
                    <div
                      role="grid"
                      aria-label={t('emoji.search')}
                      aria-colcount={columns}
                      className="grid gap-0.5 select-none"
                      style={{ gridTemplateColumns: `repeat(${columns}, 2rem)` }}
                    >
                      {results.map((entry, i) => (
                        <button
                          key={entry.emoji}
                          type="button"
                          role="gridcell"
                          aria-label={entry.label}
                          title={entry.shortcodes[0] ? `:${entry.shortcodes[0]}:` : entry.label}
                          data-active={i === active ? '' : undefined}
                          tabIndex={-1}
                          onPointerEnter={() => setActive(i)}
                          onClick={() => pick(withTone(entry, tone))}
                          className="flex size-8 items-center justify-center rounded-md text-xl data-[active]:bg-hover"
                        >
                          {withTone(entry, tone)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {/* Stays laid out under the overlays so a group can be scrolled to as soon as it is picked. */}
              <EmojiPicker.Viewport
                ref={viewportRef}
                inert={overlay || searching || section === 'recent'}
                onScroll={onViewportScroll}
                className="relative min-h-0 flex-1"
              >
                <EmojiPicker.Loading className="absolute inset-0 flex items-center justify-center text-sm text-muted">
                  {t('common.loading')}
                </EmojiPicker.Loading>
                <EmojiPicker.Empty className="absolute inset-0 flex items-center justify-center text-sm text-muted">
                  {t('emoji.empty')}
                </EmojiPicker.Empty>
                <EmojiPicker.List
                  className="pb-2 select-none"
                  components={{
                    CategoryHeader: ({ category, ...props }) => {
                      const group = groups.find((g) => g.label === category.label);
                      return (
                        <div className="bg-raised px-3 pt-2 pb-1 text-xs font-semibold text-faint" data-group={group?.key} {...props}>
                          {group ? t(`emoji.groups.${group.key}`) : category.label}
                        </div>
                      );
                    },
                    Row: ({ children, ...props }) => (
                      <div className="scroll-my-1 px-1.5" {...props}>
                        {children}
                      </div>
                    ),
                    Emoji: ({ emoji, ...props }) => (
                      <button
                        className="flex size-8 items-center justify-center rounded-md text-xl data-[active]:bg-hover"
                        {...props}
                      >
                        {emoji.emoji}
                      </button>
                    ),
                  }}
                />
              </EmojiPicker.Viewport>
            </div>
            {!narrow && (
              <EmojiPicker.ActiveEmoji>
                {({ emoji }) => {
                  const shown = searching ? results[active] : emoji;
                  return (
                    <div aria-hidden className="flex h-11 shrink-0 items-center gap-2 border-t border-field-border/20 px-3">
                      {shown && (
                        <>
                          <span className="text-2xl leading-none">{searching && results[active] ? withTone(results[active], tone) : shown.emoji}</span>
                          <span className="min-w-0 truncate text-sm font-medium text-text">
                            {shortcodeOf(shown.emoji) ?? shown.label}
                          </span>
                        </>
                      )}
                    </div>
                  );
                }}
              </EmojiPicker.ActiveEmoji>
            )}
          </EmojiPicker.Root>
        </div>
      </div>
    </div>
  );
}
