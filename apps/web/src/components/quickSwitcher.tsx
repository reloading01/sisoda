import { displayNameOf, isTextChannelType } from '@sisoda/shared';
import { useQueries } from '@tanstack/react-query';
import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { useCurrentUser } from '../api';
import { serverDetailQuery, useServers } from '../servers';
import { cachedThreads } from '../threadLookup';
import { dmName, otherRecipients, useDms, useOpenDm, useRelationships } from '../social';
import { wikiListQuery, wikiPath } from '../wiki';
import { BookIcon } from './messageContent';
import { Avatar, Dialog, FormError, ServerIcon } from '../ui';
import { ChannelTypeIcon, HashIcon, UsersIcon } from '../icons';
import { isUnread, useEffectiveUnread } from '../unread';

interface Target {
  key: string;
  kind: 'server' | 'channel' | 'thread' | 'dm' | 'friend' | 'wiki';
  label: string;
  detail?: string;
  icon: ReactNode;
  // The prefix that narrows the list to this kind: # text, ! voice, @ people, * servers, ? guide pages.
  prefix: '#' | '!' | '@' | '*' | '?';
  // In the server being viewed.
  current?: boolean;
  // The server a channel, thread or wiki page belongs to, shown with its icon so same-named ones differ.
  server?: { id: string; name: string; iconUrl: string | null } | undefined;
  // The channel or DM whose unread state lifts it up the list.
  unreadId?: string;
  go: () => void;
}

const maxResults = 12;

// Higher is better; -1 = no match. Prefix beats substring beats a scattered subsequence.
function score(query: string, text: string) {
  const t = text.toLocaleLowerCase('tr-TR');
  const index = t.indexOf(query);
  if (index === 0) return 1000 - t.length;
  if (index > 0) return 500 - index;
  let from = 0;
  let gaps = 0;
  for (const ch of query) {
    const found = t.indexOf(ch, from);
    if (found === -1) return -1;
    gaps += found - from;
    from = found + 1;
  }
  return 100 - gaps;
}

export function QuickSwitcher({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const navigate = useNavigate();
  const listId = useId();
  const servers = useServers().data ?? [];
  const details = useQueries({ queries: servers.map((s) => serverDetailQuery(s.id)) });
  const wikis = useQueries({ queries: servers.map((s) => wikiListQuery(s.id)) });
  const dms = useDms().data ?? [];
  const friends = useRelationships().data?.filter((r) => r.type === 'FRIEND') ?? [];
  const openDm = useOpenDm();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const currentServerId = /^\/app\/servers\/([^/]+)/.exec(useLocation().pathname)?.[1];
  const dmUserIds = new Set(dms.filter((dm) => dm.type === 'DM').flatMap((dm) => dm.recipients.map((u) => u.id)));
  const unread = new Map(useEffectiveUnread()?.map((state) => [state.channelId, state]));

  const go = (to: string) => () => {
    onClose();
    navigate(to);
  };
  const targets: Target[] = [
    ...dms.map((dm) => {
      const [other] = otherRecipients(dm, me.id);
      return {
        key: `dm:${dm.id}`,
        kind: 'dm' as const,
        label: dmName(dm, me.id),
        icon: dm.type === 'DM' && other ? <Avatar user={other} size="sm" /> : <UsersIcon />,
        prefix: '@' as const,
        unreadId: dm.id,
        go: go(`/app/dm/${dm.id}`),
      };
    }),
    ...servers.map((server) => ({
      key: `server:${server.id}`,
      kind: 'server' as const,
      label: server.name,
      icon: <ServerIcon server={server} tiny />,
      prefix: '*' as const,
      go: go(`/app/servers/${server.id}`),
    })),
    ...details.flatMap(({ data: server }) =>
      (server?.channels ?? []).map((channel) => ({
        key: `channel:${channel.id}`,
        kind: 'channel' as const,
        label: channel.name,
        server,
        icon: <ChannelTypeIcon type={channel.type} />,
        prefix: isTextChannelType(channel.type) ? ('#' as const) : ('!' as const),
        current: server?.id === currentServerId,
        unreadId: channel.id,
        go: go(`/app/servers/${server?.id}/${channel.id}`),
      })),
    ),
    // Active threads from lists this tab has loaded (the threads panel, unread roll-ups).
    ...cachedThreads()
      .filter((thread) => !thread.archived)
      .flatMap((thread) => {
        const server = details.find(({ data }) => data?.channels.some((c) => c.id === thread.parentId))?.data;
        const parent = server?.channels.find((c) => c.id === thread.parentId);
        if (!server || !parent) return [];
        return [
          {
            key: `thread:${thread.id}`,
            kind: 'thread' as const,
            label: thread.name,
            detail: `#${parent.name}`,
            server,
            icon: <HashIcon />,
            prefix: '#' as const,
            current: server.id === currentServerId,
            unreadId: thread.id,
            go: go(`/app/servers/${server.id}/${parent.id}/threads/${thread.id}`),
          },
        ];
      }),
    ...wikis.flatMap(({ data }, i) =>
      (data?.pages ?? []).map((page) => ({
        key: `wiki:${page.id}`,
        kind: 'wiki' as const,
        label: page.title,
        server: servers[i],
        icon: <BookIcon />,
        prefix: '?' as const,
        current: page.serverId === currentServerId,
        go: go(wikiPath(page.serverId, page.slug)),
      })),
    ),
    ...friends
      .filter((friend) => !dmUserIds.has(friend.user.id))
      .map((friend) => ({
        key: `friend:${friend.user.id}`,
        kind: 'friend' as const,
        label: displayNameOf(friend.user),
        detail: friend.user.displayName ? friend.user.username : undefined,
        icon: <Avatar user={friend.user} size="sm" />,
        prefix: '@' as const,
        go: () => openDm.mutate([friend.user.id], { onSuccess: onClose }),
      })),
  ];
  const trimmed = query.trim().toLocaleLowerCase('tr-TR');
  const prefix = (['#', '!', '@', '*', '?'] as const).find((p) => trimmed.startsWith(p));
  const needle = prefix ? trimmed.slice(1).trim() : trimmed;
  const pool = prefix ? targets.filter((target) => target.prefix === prefix) : targets;
  // Mentions, then unread messages, lift a match; channels of the server being viewed win what is left.
  const boost = (target: Target) => {
    const state = target.unreadId ? unread.get(target.unreadId) : undefined;
    return (state && state.mentionCount > 0 ? 40 : isUnread(state) ? 20 : 0) + (target.current ? 0.5 : 0);
  };
  const results = (needle ? pool.map((target) => ({ target, score: score(needle, target.label) })) : pool.map((target) => ({ target, score: 0 })))
    .filter((r) => r.score >= 0)
    .map((r) => ({ ...r, score: r.score + boost(r.target) }))
    .sort((a, b) => b.score - a.score)
    .map((r) => r.target)
    .slice(0, maxResults);
  const current = Math.min(active, results.length - 1);
  useEffect(() => document.getElementById(`${listId}-${current}`)?.scrollIntoView({ block: 'nearest' }), [listId, current]);

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step && results.length > 0) {
      e.preventDefault();
      setActive((current + step + results.length) % results.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      results[current]?.go();
    }
  }

  return (
    <Dialog onClose={onClose} title={t('quickSwitcher.title')}>
      <input
        role="combobox"
        aria-label={t('quickSwitcher.input')}
        aria-expanded={results.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={results[current] ? `${listId}-${current}` : undefined}
        autoFocus
        placeholder={t('quickSwitcher.placeholder')}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
        className="h-12 w-full rounded-lg border border-field-border/40 bg-sunken px-4 text-lg text-text placeholder:text-faint hover:border-field-border"
      />
      <ul id={listId} role="listbox" aria-label={t('quickSwitcher.title')} className="-mx-2 flex max-h-80 flex-col gap-px overflow-y-auto">
        {results.map((target, i) => (
          <li
            key={target.key}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === current}
            onPointerDown={(e) => e.preventDefault()}
            onClick={target.go}
            onPointerMove={() => setActive(i)}
            className="flex h-10 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-[0.9375rem] text-muted transition-colors duration-(--sis-duration-fast) aria-selected:bg-text/12 aria-selected:text-text"
          >
            <span className="flex size-5 shrink-0 items-center justify-center text-faint">{target.icon}</span>
            <span className={`min-w-0 truncate font-medium ${target.unreadId && isUnread(unread.get(target.unreadId)) ? 'font-semibold text-text' : ''}`}>{target.label}</span>
            {target.detail && <span className="min-w-0 truncate text-xs text-muted">{target.detail}</span>}
            {target.unreadId && (unread.get(target.unreadId)?.mentionCount ?? 0) > 0 && (
              <span className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-bold text-accent-fg tabular-nums">{unread.get(target.unreadId)?.mentionCount}</span>
            )}
            {target.server ? (
              <span className="ml-auto flex min-w-0 shrink items-center gap-1.5 text-xs text-muted">
                <ServerIcon server={target.server} small />
                <span className="truncate">{target.server.name}</span>
              </span>
            ) : (
              <span className="ml-auto shrink-0 text-xs text-faint">{t(`quickSwitcher.kinds.${target.kind}`)}</span>
            )}
          </li>
        ))}
      </ul>
      {results.length === 0 && <p className="text-sm text-muted">{t('quickSwitcher.empty')}</p>}
      <FormError message={openDm.error?.message} />
      <p className="-mx-6 -mb-6 rounded-b-xl border-t border-border bg-sunken/40 px-6 py-3 text-xs text-faint">{t('quickSwitcher.hint')}</p>
    </Dialog>
  );
}
