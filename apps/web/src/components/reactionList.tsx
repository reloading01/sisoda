import type { ReactionSummary, ReactionUsersResponse } from '@sisoda/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import type { ChatMessage } from '../chat';
import { Avatar, Dialog, FormError, secondaryButton, tabListKeyDown } from '../ui';
import { CustomEmoji, nameOf, useChat } from './messageContent';
import { SparkleIcon } from './superReactions';

const PAGE = 50;
export const reactionKey = (r: Pick<ReactionSummary, 'emoji' | 'burst'>) => `${r.burst ? 'b' : 'n'}${r.emoji}`;

export function ReactionFace({ emoji, small }: { emoji: string; small?: boolean }) {
  const custom = /^<a?:(\w+):([0-9a-f-]{36})>$/.exec(emoji);
  return custom ? <CustomEmoji id={custom[2]!} name={custom[1]!} small={small} /> : <span>{emoji}</span>;
}

function ReactorList({ message, reaction }: { message: ChatMessage; reaction: ReactionSummary }) {
  const { t } = useTranslation(['reading', 'common']);
  const chat = useChat();
  const users = useInfiniteQuery({
    queryKey: ['reactors', message.id, reactionKey(reaction), reaction.count],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: String(PAGE), burst: String(reaction.burst) });
      if (pageParam) params.set('after', pageParam);
      return api<ReactionUsersResponse>(
        `/api/channels/${message.channelId}/messages/${message.id}/reactions/${encodeURIComponent(reaction.emoji)}?${params}`,
      );
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.users.length === PAGE ? page.users.at(-1)?.id : undefined),
  });
  const list = users.data?.pages.flatMap((p) => p.users) ?? [];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {users.isPending && <p className="py-2 text-sm text-muted">{t('common:common.loading')}</p>}
      <FormError message={users.error?.message} />
      <ul className="flex flex-col">
        {list.map((user) => (
          <li key={user.id} className="flex h-11 items-center gap-3 rounded-md px-2 transition-colors duration-(--sis-duration-fast) ease-sis hover:bg-hover">
            <Avatar user={user} size="sm" />
            <span className="min-w-0 flex-1 truncate font-medium">{nameOf(chat, user)}</span>
            {nameOf(chat, user) !== user.username && <span className="truncate text-xs text-faint">{user.username}</span>}
          </li>
        ))}
      </ul>
      {users.hasNextPage && (
        <button type="button" className={`${secondaryButton} mt-2`} disabled={users.isFetchingNextPage} onClick={() => users.fetchNextPage()}>
          {t('inbox.more')}
        </button>
      )}
    </div>
  );
}

// One tab per emoji (super reactions apart), each listing who reacted with it.
export function ReactionsDialog({ message, initial, onClose }: { message: ChatMessage; initial?: string; onClose: () => void }) {
  const { t } = useTranslation(['reading', 'common']);
  const id = useId();
  const keys = message.reactions.map(reactionKey);
  const [selected, setSelected] = useState(initial && keys.includes(initial) ? initial : keys[0]);
  const current = message.reactions.find((r) => reactionKey(r) === selected) ?? message.reactions[0];
  return (
    <Dialog title={t('reactions.title')} onClose={onClose}>
      {current ? (
        <div className="flex h-[min(24rem,60dvh)] flex-col gap-2">
          <div role="tablist" aria-label={t('reactions.title')} className="flex shrink-0 gap-1 overflow-x-auto border-b border-border pb-1">
            {message.reactions.map((reaction) => {
              const key = reactionKey(reaction);
              const active = key === reactionKey(current);
              return (
                <button
                  key={key}
                  id={`${id}-${key}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-label={t(reaction.burst ? 'reactions.tabSuper' : 'reactions.tab', { emoji: reaction.emoji, count: reaction.count })}
                  tabIndex={active ? 0 : -1}
                  onClick={() => setSelected(key)}
                  onKeyDown={(e) => tabListKeyDown(e, keys, reactionKey(current), setSelected, (k) => `${id}-${k}`)}
                  className={`flex h-8 shrink-0 items-center gap-1 rounded-lg border px-2 text-sm transition-colors duration-(--sis-duration-fast) ease-sis ${
                    active ? 'border-accent bg-accent-soft text-text' : 'border-transparent text-muted hover:bg-hover'
                  }`}
                >
                  <ReactionFace emoji={reaction.emoji} small />
                  {reaction.burst && <SparkleIcon />}
                  <span className="text-xs">{reaction.count}</span>
                </button>
              );
            })}
          </div>
          <div role="tabpanel" aria-labelledby={`${id}-${reactionKey(current)}`} className="flex min-h-0 flex-1 flex-col">
            <ReactorList key={reactionKey(current)} message={message} reaction={current} />
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted">{t('reactions.none')}</p>
      )}
    </Dialog>
  );
}

