import {
  isTextChannelType,
  displayNameOf,
  hasVoiceRoom,
  searchHasValues,
  type JumpToDateResponse,
  type Message,
  type PublicUser,
  type SearchHas,
  type SearchResponse,
} from '@sisoda/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { api } from '../api';
import { plainSnippet } from '../chat';
import { formatDateTime } from '../format';
import { useKeybind } from '../keybinds';
import { displayName, useMembers, useServer } from '../servers';
import { Avatar, ErrorDialog, Field, FormError, primaryButton, secondaryButton, useContextMenu, useCopy } from '../ui';
import { ArrowUpRightIcon, CloseIcon, CopyIcon, IdIcon, LinkIcon, PlusIcon } from '../icons';
import { isWide, RightPanel, useRightPanel } from './rightPanel';

// A search result with the right-click actions that make sense away from the chat.
function ResultItem({
  message,
  text,
  path,
  onJump,
  children,
}: {
  message: Message;
  text: string;
  path: string;
  onJump: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const clipboard = useCopy();
  const contextMenu = useContextMenu(t('chat.messageMenu'), () => [
    { label: t('chat.jumpToMessage'), icon: <ArrowUpRightIcon />, onSelect: onJump },
    { label: t('chat.copyText'), icon: <CopyIcon />, separatorBefore: true, onSelect: () => void clipboard.copy('text', text) },
    { label: t('chat.copyLink'), icon: <LinkIcon />, onSelect: () => void clipboard.copy('link', `${window.location.origin}${path}?message=${message.id}`) },
    { label: t('chat.copyId'), icon: <IdIcon />, separatorBefore: true, onSelect: () => void clipboard.copy('id', message.id) },
  ]);
  return (
    <li {...contextMenu.handlers}>
      {children}
      {contextMenu.menu}
      {clipboard.error && <ErrorDialog message={clipboard.error} onClose={clipboard.reset} />}
    </li>
  );
}

export function SearchIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" aria-hidden>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function Highlighted({ text, query }: { text: string; query: string }) {
  const terms = query.split(/\s+/).filter(Boolean).map(escapeRegExp);
  if (terms.length === 0) return <>{text}</>;
  const pattern = new RegExp(`(${terms.join('|')})`, 'giu');
  return (
    <>
      {text.split(pattern).map((part, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="rounded-sm bg-accent-soft font-semibold text-text">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

// channelId of a server scope: the channel on screen, which "jump to date" opens.
type Scope = { kind: 'server'; serverId: string; channelId?: string } | { kind: 'dm'; channelId: string; recipients: PublicUser[] };

const filterKeys = ['from', 'mentions', 'in', 'has', 'pinned', 'before', 'after'] as const;
type FilterKey = (typeof filterKeys)[number];

interface Filters {
  authorId: string | null;
  mentionsId: string | null;
  channelId: string | null;
  has: SearchHas[];
  pinned: boolean;
  // Local days as YYYY-MM-DD; turned into instants at the viewer's own midnight when searching.
  after: string | null;
  before: string | null;
}
const noFilters: Filters = { authorId: null, mentionsId: null, channelId: null, has: [], pinned: false, after: null, before: null };
const hasAnyFilter = (f: Filters) => !!(f.authorId || f.mentionsId || f.channelId || f.has.length || f.pinned || f.after || f.before);

const pad = (n: number) => String(n).padStart(2, '0');
const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function parseDay(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return isoDay(date) === value ? date : null;
}
const daysAgo = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return isoDay(d);
};

// The filter being typed at the end of the box, e.g. "from:uy".
const tokenAtEnd = /(^|\s)(from|mentions|in|has|pinned|before|after):(\S*)$/i;
const tokensAnywhere = /(^|\s)(from|mentions|in|has|pinned|before|after):(\S+)(?=\s|$)/gi;

// Opens the channel on screen at the first message of a chosen day.
function JumpToDate({ channelId, path, onDone }: { channelId: string; path: string; onDone: () => void }) {
  const { t } = useTranslation('reading');
  const navigate = useNavigate();
  const [day, setDay] = useState(() => isoDay(new Date()));
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  async function jump(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const date = parseDay(day);
    if (!date) return;
    setPending(true);
    setError(null);
    try {
      const { messageId } = await api<JumpToDateResponse>(`/api/channels/${channelId}/jump?date=${encodeURIComponent(date.toISOString())}`);
      if (!messageId) {
        setError(t('search.jump.empty'));
        return;
      }
      onDone();
      navigate(path, { state: { jumpTo: messageId } });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPending(false);
    }
  }
  return (
    <form onSubmit={(e) => void jump(e)} className="flex flex-col gap-3 px-3 pt-1 pb-3">
      <p className="text-sm text-muted">{t('search.jump.hint')}</p>
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <Field label={t('search.jump.day')} type="date" required value={day} max={isoDay(new Date())} onChange={(e) => setDay(e.target.value)} autoFocus />
        </div>
        <button type="submit" className={primaryButton} disabled={pending || !parseDay(day)}>
          {t('search.jump.go')}
        </button>
      </div>
      <FormError message={error} />
    </form>
  );
}

interface Suggestion {
  key: string;
  label: string;
  detail?: string | undefined;
  apply: () => void;
}

// Header search box; results open in the right panel. Picking a result opens its
// channel and scrolls to the message (see the jumpTo handling in MessageList). Typing from:, in:,
// has:, before: or after: suggests values; picked ones become removable chips.
export function MessageSearch({ scope }: { scope: Scope }) {
  const { t, i18n } = useTranslation();
  const { t: tr } = useTranslation('reading');
  const navigate = useNavigate();
  const serverId = scope.kind === 'server' ? scope.serverId : '';
  const server = useServer(serverId, !!serverId).data;
  const members = useMembers(serverId, !!serverId).data;
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const panel = useRightPanel('search');
  const open = panel.isOpen;
  const [filters, setFilters] = useState<Filters>(noFilters);
  const [focused, setFocused] = useState<'header' | 'panel' | null>(null);
  const [active, setActive] = useState(-1);
  const [dismissed, setDismissed] = useState(false);
  const [jumping, setJumping] = useState(false);
  const jumpChannelId = scope.channelId ?? null;
  const jumpPath = scope.kind === 'server' ? `/app/servers/${scope.serverId}/${scope.channelId}` : `/app/dm/${scope.channelId}`;
  const panelId = useId();
  const inputRefs = useRef<Partial<Record<'header' | 'panel', HTMLInputElement | null>>>({});
  const listId = useId();
  const lower = (text: string) => text.toLocaleLowerCase(i18n.language);

  const people =
    scope.kind === 'server'
      ? (members ?? []).map((m) => ({ id: m.user.id, name: displayName(m), username: m.user.username }))
      : scope.recipients.map((u) => ({ id: u.id, name: displayNameOf(u), username: u.username }));
  people.sort((a, b) => a.name.localeCompare(b.name, i18n.language));
  const users = new Map<string, PublicUser>(
    scope.kind === 'server' ? (members ?? []).map((m) => [m.user.id, m.user]) : scope.recipients.map((u) => [u.id, u]),
  );
  const nameOf = (user: PublicUser) => people.find((p) => p.id === user.id)?.name ?? displayNameOf(user);
  const searchableChannels = server?.channels.filter((c) => isTextChannelType(c.type) || hasVoiceRoom(c.type)) ?? [];
  const channelLabel = (c: { name: string; type: string }) => (isTextChannelType(c.type) ? `#${c.name}` : c.name);
  const keys = filterKeys.filter((key) => key !== 'in' || scope.kind === 'server');
  const searching = query.length > 0 || hasAnyFilter(filters);

  const path = scope.kind === 'server' ? `/api/servers/${scope.serverId}/search` : `/api/dms/${scope.channelId}/search`;
  const results = useInfiniteQuery({
    queryKey: ['search', path, query, filters],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ q: query });
      if (filters.authorId) params.set('authorId', filters.authorId);
      if (filters.mentionsId) params.set('mentionsId', filters.mentionsId);
      if (filters.pinned) params.set('pinned', 'true');
      if (filters.channelId) params.set('channelId', filters.channelId);
      if (filters.has.length) params.set('has', filters.has.join(','));
      const after = filters.after && parseDay(filters.after);
      if (after) params.set('since', new Date(after.getFullYear(), after.getMonth(), after.getDate() + 1).toISOString());
      const before = filters.before && parseDay(filters.before);
      if (before) params.set('until', before.toISOString());
      if (pageParam) params.set('before', pageParam);
      return api<SearchResponse>(`${path}?${params}`);
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.hasMore ? page.messages.at(-1)?.id : undefined),
    enabled: open && searching,
  });
  const messages = results.data?.pages.flatMap((page) => page.messages) ?? [];

  useEffect(() => {
    if (!open) setJumping(false);
  }, [open]);

  useKeybind('search', () => {
    if (isWide()) inputRefs.current.header?.select();
    else if (open) inputRefs.current.panel?.select();
    else panel.open();
  });

  const showPanel = () => {
    if (!open) panel.open();
  };
  const hidePanel = () => {
    if (open) panel.close();
  };

  const hasLabel = (value: SearchHas) => tr(`search.has.${value}`);
  const dateOptions = [
    { value: daysAgo(0), detail: tr('search.dates.today') },
    { value: daysAgo(1), detail: tr('search.dates.yesterday') },
    { value: daysAgo(7), detail: tr('search.dates.week') },
    { value: daysAgo(30), detail: tr('search.dates.month') },
  ];

  // Values a filter accepts for what was typed after "key:"; exact = only full matches (on submit).
  function valuesFor(key: FilterKey, typed: string, exact: boolean): { label: string; detail?: string; set: (f: Filters) => Filters }[] {
    const v = lower(typed.replace(/^[#@]/, ''));
    const fits = (...names: string[]) => names.some((n) => (exact ? lower(n) === v : lower(n).includes(v)));
    switch (key) {
      case 'from':
        return people
          .filter((p) => fits(p.name, p.username))
          .slice(0, 8)
          .map((p) => ({ label: p.name, detail: p.name === p.username ? undefined : p.username, set: (f) => ({ ...f, authorId: p.id }) }));
      case 'mentions':
        return people
          .filter((p) => fits(p.name, p.username))
          .slice(0, 8)
          .map((p) => ({ label: p.name, detail: p.name === p.username ? undefined : p.username, set: (f) => ({ ...f, mentionsId: p.id }) }));
      case 'pinned':
        return filters.pinned || !fits('true', tr('search.pinnedValue')) ? [] : [{ label: tr('search.pinnedValue'), set: (f) => ({ ...f, pinned: true }) }];
      case 'in':
        return searchableChannels
          .filter((c) => fits(c.name))
          .slice(0, 8)
          .map((c) => ({ label: channelLabel(c), set: (f) => ({ ...f, channelId: c.id }) }));
      case 'has':
        return searchHasValues
          .filter((value) => !filters.has.includes(value) && fits(value, hasLabel(value)))
          .map((value) => ({ label: hasLabel(value), set: (f) => ({ ...f, has: f.has.includes(value) ? f.has : [...f.has, value] }) }));
      case 'before':
      case 'after': {
        const typedDay = parseDay(typed) ? [{ value: typed, detail: undefined }] : [];
        const options = exact ? typedDay : [...typedDay, ...dateOptions.filter((d) => d.value.startsWith(typed) && d.value !== typed)];
        return options.map((d) => ({ label: d.value, detail: d.detail, set: (f) => ({ ...f, [key]: d.value }) }));
      }
    }
  }

  function run(text: string, next: Filters) {
    setJumping(false);
    setFilters(next);
    if (!text && !hasAnyFilter(next)) return;
    setQuery(text);
    showPanel();
  }

  const token = tokenAtEnd.exec(input);
  const trailingWord = /(^|\s)([^\s:]*)$/.exec(input)?.[2] ?? null;
  let suggestions: Suggestion[] = [];
  if (token) {
    const key = lower(token[2] ?? '') as FilterKey;
    const before = input.slice(0, token.index + (token[1]?.length ?? 0));
    suggestions = keys.includes(key)
      ? valuesFor(key, token[3] ?? '', false).map((value, i) => ({
          key: `${key}-${i}`,
          label: value.label,
          detail: value.detail,
          apply: () => {
            setInput(before);
            setActive(-1);
            run(before.trim(), value.set(filters));
          },
        }))
      : [];
  } else if (trailingWord !== null) {
    suggestions = keys
      .filter((key) => key.startsWith(lower(trailingWord)))
      .map((key) => ({
        key,
        label: `${key}:`,
        detail: tr(`search.keyHints.${key}`),
        apply: () => {
          setInput(input.slice(0, input.length - trailingWord.length) + `${key}:`);
          setActive(0);
        },
      }));
    if (!input.trim()) {
      suggestions.push({
        key: 'phrase',
        label: '"…"',
        detail: tr('search.phraseHint'),
        apply: () => {
          setInput('"');
          setActive(-1);
        },
      });
    }
    if (jumpChannelId && !input.trim()) {
      suggestions.push({
        key: 'jump',
        label: tr('search.jump.label'),
        detail: tr('search.jump.detail'),
        apply: () => {
          setDismissed(true);
          setJumping(true);
          showPanel();
        },
      });
    }
  }
  const listOpen = focused !== null && !dismissed && (suggestions.length > 0 || !!token);

  function changeInput(value: string) {
    setInput(value);
    setDismissed(false);
    setActive(tokenAtEnd.test(value) ? 0 : -1);
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    let next = filters;
    const text = input
      .replace(tokensAnywhere, (whole, space: string, key: string, value: string) => {
        const match = keys.includes(lower(key) as FilterKey) ? valuesFor(lower(key) as FilterKey, value, true)[0] : undefined;
        if (!match) return whole;
        next = match.set(next);
        return space;
      })
      .replace(/\s+/g, ' ')
      .trim();
    setInput(text);
    setDismissed(true);
    run(text, next);
  }

  function onInputKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Backspace' && input === '' && hasAnyFilter(filters)) {
      const chips = chipsOf(filters);
      chips.at(-1)?.remove();
      return;
    }
    if (!listOpen || suggestions.length === 0) {
      if (e.key === 'Escape' && listOpen) {
        e.preventDefault();
        setDismissed(true);
      }
      return;
    }
    const n = suggestions.length;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => (i + 1) % n);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (i <= 0 ? n - 1 : i - 1));
    } else if ((e.key === 'Enter' || e.key === 'Tab') && active >= 0) {
      e.preventDefault();
      suggestions[active]?.apply();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setDismissed(true);
    }
  }

  function chipsOf(f: Filters) {
    const chips: { key: string; label: string; remove: () => void }[] = [];
    const keyLabel = (key: FilterKey) => tr(`search.keys.${key}`);
    const without = (patch: Partial<Filters>) => () => run(query, { ...f, ...patch });
    if (f.authorId) {
      const person = people.find((p) => p.id === f.authorId);
      chips.push({ key: 'from', label: `${keyLabel('from')}: ${person?.name ?? t('chat.unknownUser')}`, remove: without({ authorId: null }) });
    }
    if (f.mentionsId) {
      const person = people.find((p) => p.id === f.mentionsId);
      chips.push({ key: 'mentions', label: `${keyLabel('mentions')}: ${person?.name ?? t('chat.unknownUser')}`, remove: without({ mentionsId: null }) });
    }
    if (f.pinned) chips.push({ key: 'pinned', label: tr('search.pinnedChip'), remove: without({ pinned: false }) });
    if (f.channelId) {
      const channel = searchableChannels.find((c) => c.id === f.channelId);
      chips.push({ key: 'in', label: `${keyLabel('in')}: ${channel ? channelLabel(channel) : t('chat.unknownUser')}`, remove: without({ channelId: null }) });
    }
    for (const value of f.has) {
      chips.push({ key: `has-${value}`, label: `${keyLabel('has')}: ${hasLabel(value)}`, remove: without({ has: f.has.filter((h) => h !== value) }) });
    }
    for (const key of ['after', 'before'] as const) {
      const day = f[key] && parseDay(f[key]);
      if (day) {
        const shown = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }).format(day);
        chips.push({ key, label: `${keyLabel(key)}: ${shown}`, remove: without({ [key]: null }) });
      }
    }
    return chips;
  }
  const chips = chipsOf(filters);

  const threads = new Map((results.data?.pages ?? []).flatMap((page) => page.threads).map((t) => [t.id, t]));

  function pathOf(message: Message) {
    const thread = threads.get(message.channelId);
    if (scope.kind !== 'server') return `/app/dm/${message.channelId}`;
    return thread
      ? `/app/servers/${scope.serverId}/${thread.parentId}/threads/${thread.id}`
      : `/app/servers/${scope.serverId}/${message.channelId}`;
  }

  // Beside the channel the results stay open, as in Discord. On a phone a channel message closes
  // them; a thread opens over them, and its Back returns here.
  function jump(message: Message) {
    if (!isWide() && !threads.has(message.channelId)) hidePanel();
    navigate(pathOf(message), { state: { jumpTo: message.id } });
  }

  // "#genel", "Sohbet" (a voice channel's chat) or "#genel / konu" for a thread.
  function placeOf(channelId: string) {
    const channelName = (id: string) => {
      const channel = server?.channels.find((c) => c.id === id);
      return channel && channelLabel(channel);
    };
    const thread = threads.get(channelId);
    if (!thread) return channelName(channelId);
    const parent = channelName(thread.parentId);
    return parent ? `${parent} / ${thread.name}` : thread.name;
  }

  const searchInput = (className: string, where: 'header' | 'panel', autoFocus?: boolean) => {
    const showList = listOpen && focused === where;
    return (
      <form role="search" onSubmit={submit} className={className}>
        <span className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-faint">
          <SearchIcon />
        </span>
        <input
          ref={(el) => {
            inputRefs.current[where] = el;
          }}
          type="search"
          aria-label={t('search.label')}
          placeholder={t('search.label')}
          autoFocus={autoFocus}
          autoComplete="off"
          value={input}
          onChange={(e) => changeInput(e.target.value)}
          onKeyDown={onInputKeyDown}
          onFocus={() => {
            setFocused(where);
            setDismissed(false);
          }}
          onBlur={() => setFocused(null)}
          aria-autocomplete="list"
          aria-controls={showList ? listId : open ? panelId : undefined}
          aria-activedescendant={showList && active >= 0 && suggestions[active] ? `${listId}-${active}` : undefined}
          className="h-8 w-full rounded-md border border-field-border bg-field pr-2 pl-7 text-sm text-text placeholder:text-faint [&::-webkit-search-cancel-button]:appearance-none"
        />
        {showList && (
          <ul
            id={listId}
            role="listbox"
            aria-label={tr('search.suggestions')}
            className="absolute top-full right-0 z-40 mt-1 max-h-72 w-full min-w-64 overflow-y-auto rounded-md border border-border bg-raised py-1 shadow-pop"
          >
            {suggestions.length === 0 && <li className="px-2 py-1.5 text-sm text-muted">{tr('search.noMatch')}</li>}
            {suggestions.map((suggestion, i) => (
              <li
                key={suggestion.key}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                // Keeps focus in the input so the list stays open and typing can go on.
                onMouseDown={(e) => e.preventDefault()}
                onClick={suggestion.apply}
                onMouseMove={() => setActive(i)}
                className={`flex cursor-pointer items-baseline gap-2 px-2 py-1.5 text-sm ${i === active ? 'bg-hover text-text' : ''}`}
              >
                <span className="shrink-0 font-medium">{suggestion.label}</span>
                {suggestion.detail && <span className="min-w-0 truncate text-xs text-muted">{suggestion.detail}</span>}
              </li>
            ))}
          </ul>
        )}
      </form>
    );
  };

  // Results come newest first; neighbours from the same channel share one heading.
  const groups: { place: string | undefined; messages: Message[] }[] = [];
  for (const message of messages) {
    const last = groups.at(-1);
    if (last && last.messages[0]?.channelId === message.channelId) last.messages.push(message);
    else groups.push({ place: placeOf(message.channelId), messages: [message] });
  }

  // Starts a filter in whichever box is on screen, e.g. "from:" to pick a person.
  function addFilterKey(key: FilterKey) {
    changeInput(`${input.trim() ? `${input.trimEnd()} ` : ''}${key}:`);
    inputRefs.current[isWide() ? 'header' : 'panel']?.focus();
  }
  const isSet = { from: !!filters.authorId, in: !!filters.channelId, has: false, pinned: filters.pinned };
  const quickKeys = (['from', 'in', 'has', 'pinned'] as const).filter((key) => keys.includes(key) && !isSet[key]);

  let body: ReactNode = null;
  if (jumping && jumpChannelId) {
    body = <JumpToDate channelId={jumpChannelId} path={jumpPath} onDone={hidePanel} />;
  } else if (searching) {
    body = (
      <>
        {results.isPending && <p className="px-4 py-2 text-sm text-muted">{t('common.loading')}</p>}
        <div className="px-4">
          <FormError message={results.error?.message} />
        </div>
        {results.data && (
          <p className="px-4 pb-1 text-xs text-faint">
            {messages.length === 0 ? t('search.empty') : t('search.count', { count: results.data.pages[0]?.total ?? 0 })}
          </p>
        )}
        {groups.map((group, index) => (
          <section key={`${group.messages[0]?.id}-${index}`} aria-label={group.place} className="pt-2">
            {group.place && <h3 className="truncate px-4 pb-1 text-xs font-semibold text-muted">{group.place}</h3>}
            <ul className="flex flex-col gap-1 px-2">
              {group.messages.map((message) => {
                const text = plainSnippet(message.content || (message.forward?.content ?? ''), users, t('chat.unknownUser'));
                const files = message.forward?.attachments ?? message.attachments;
                return (
                  <ResultItem key={message.id} message={message} text={text} path={pathOf(message)} onJump={() => jump(message)}>
                    <div className="group relative rounded-md border border-border bg-surface hover:bg-hover">
                      <button type="button" onClick={() => jump(message)} className="flex w-full gap-2 px-2.5 py-2 text-left">
                        {message.author && <Avatar user={message.author} size="sm" />}
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-baseline gap-x-2 pr-12 text-xs">
                            <span className="font-semibold text-text">
                              {message.author ? nameOf(message.author) : t('chat.deletedUser')}
                            </span>
                            <time dateTime={message.createdAt} className="text-faint">
                              {formatDateTime(message.createdAt)}
                            </time>
                          </span>
                          <span className="line-clamp-3 text-sm break-words whitespace-pre-wrap">
                            <Highlighted text={text.slice(0, 300)} query={query} />
                          </span>
                          {files.length > 0 && (
                            <span className="block truncate text-xs text-faint">
                              {files.map((a) => a.filename).join(', ')}
                            </span>
                          )}
                        </span>
                      </button>
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-hidden
                        onClick={() => jump(message)}
                        className="absolute top-1.5 right-1.5 rounded-sm bg-raised px-1.5 py-0.5 text-xs font-medium text-muted opacity-0 group-hover:opacity-100 hover:text-text pointer-coarse:opacity-100"
                      >
                        {tr('search.jumpShort')}
                      </button>
                    </div>
                  </ResultItem>
                );
              })}
            </ul>
          </section>
        ))}
        {results.hasNextPage && (
          <div className="px-4 py-2">
            <button
              type="button"
              className={secondaryButton}
              disabled={results.isFetchingNextPage}
              onClick={() => results.fetchNextPage()}
            >
              {results.isFetchingNextPage ? t('common.loading') : t('search.more')}
            </button>
          </div>
        )}
      </>
    );
  }

  return (
    <>
      {searchInput('relative hidden w-44 lg:block xl:w-56', 'header')}
      <button
        type="button"
        aria-label={t('search.label')}
        title={t('search.label')}
        aria-expanded={open}
        onClick={panel.toggle}
        className={`flex size-8 items-center justify-center rounded-md hover:bg-hover hover:text-text lg:hidden ${
          open ? 'text-text' : 'text-muted'
        }`}
      >
        <SearchIcon />
      </button>
      {open && (
        <RightPanel
          id="search"
          label={t('search.results')}
          focus="none"
          closeLabel={t('search.close')}
          title={
            <>
              <span className="shrink-0 text-faint">
                <SearchIcon />
              </span>
              <span className="truncate">{jumping ? tr('search.jump.label') : t('search.results')}</span>
            </>
          }
        >
          <div id={panelId} className="flex min-h-0 flex-1 flex-col">
            <div className="flex flex-col gap-2 px-4 pt-3 pb-2">
              {searchInput('relative lg:hidden', 'panel', true)}
              <ul aria-label={tr('search.filters')} className="flex flex-wrap items-center gap-1.5">
                {chips.map((chip) => (
                  <li key={chip.key} className="inline-flex h-7 items-center gap-0.5 rounded-md border border-accent/50 bg-accent-soft pr-0.5 pl-2 text-xs">
                    {chip.label}
                    <button
                      type="button"
                      aria-label={tr('search.removeFilter', { filter: chip.label })}
                      title={tr('search.removeFilter', { filter: chip.label })}
                      onClick={chip.remove}
                      className="flex size-6 items-center justify-center rounded text-muted hover:bg-hover hover:text-text"
                    >
                      <CloseIcon />
                    </button>
                  </li>
                ))}
                {!jumping &&
                  quickKeys.map((key) => (
                    <li key={key}>
                      <button
                        type="button"
                        onClick={() => addFilterKey(key)}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-dashed border-border px-2 text-xs text-muted hover:border-solid hover:bg-hover hover:text-text [&_svg]:size-3.5"
                      >
                        <PlusIcon />
                        {tr(`search.keys.${key}`)}
                      </button>
                    </li>
                  ))}
              </ul>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto pb-[max(0.5rem,env(safe-area-inset-bottom))]">{body}</div>
          </div>
        </RightPanel>
      )}
    </>
  );
}
