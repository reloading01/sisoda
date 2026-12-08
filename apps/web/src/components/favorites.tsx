import type { FavoriteChannel } from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink } from 'react-router';
import { useCurrentUser } from '../api';
import { setFavorite, useFavorites } from '../favorites';
import { dmName, useDms } from '../social';
import { isUnread, useEffectiveUnread } from '../unread';
import { ErrorDialog, useContextMenu } from '../ui';
import { ChannelTypeIcon, StarIcon } from '../icons';

function FavoriteRow({ favorite, showServer }: { favorite: FavoriteChannel; showServer: boolean }) {
  const { t } = useTranslation(['reading', 'common']);
  const me = useCurrentUser();
  const dm = useDms().data?.find((c) => c.id === favorite.id);
  const unread = useEffectiveUnread()?.find((s) => s.channelId === favorite.id);
  const [error, setError] = useState<string | null>(null);
  const contextMenu = useContextMenu(t('favorites.title'), () => [
    {
      label: t('favorites.remove'),
      icon: <StarIcon />,
      onSelect: () => void setFavorite(favorite.id, false).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err))),
    },
  ]);
  const isDm = favorite.serverId === null;
  if (isDm && !dm) return null;
  const name = dm ? dmName(dm, me.id) : favorite.name;
  const path = isDm ? `/app/dm/${favorite.id}` : `/app/servers/${favorite.serverId}/${favorite.id}`;
  return (
    <li {...contextMenu.handlers}>
      {contextMenu.menu}
      {error && <ErrorDialog message={error} onClose={() => setError(null)} />}
      <NavLink
        to={path}
        data-nav-item
        className={({ isActive }) =>
          `flex h-9 items-center gap-1.5 rounded-md px-2 text-[0.9375rem] pointer-coarse:h-10 ${
            isActive ? 'bg-accent-soft text-text' : isUnread(unread) ? 'font-semibold text-text hover:bg-hover' : 'text-faint hover:bg-hover hover:text-text'
          }`
        }
      >
        <span className="shrink-0 text-faint">{isDm ? '@' : <ChannelTypeIcon type={favorite.type} />}</span>
        <span className="min-w-0 truncate">{name}</span>
        {showServer && favorite.serverName && <span className="min-w-0 shrink truncate text-xs font-normal text-faint">{favorite.serverName}</span>}
        {!!unread?.mentionCount && (
          <span
            role="img"
            aria-label={t('common:channels.mentions', { count: unread.mentionCount })}
            className="ml-auto flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-accent-fg"
          >
            {unread.mentionCount}
          </span>
        )}
      </NavLink>
    </li>
  );
}

// "Favoriler" on top of the home sidebar (every favorite) and of a server's channel list (its own).
export function FavoritesSection({ serverId }: { serverId?: string }) {
  const { t } = useTranslation('reading');
  const favorites = useFavorites().data?.channels.filter((c) => serverId === undefined || c.serverId === serverId) ?? [];
  if (favorites.length === 0) return null;
  return (
    <section aria-label={t('favorites.title')} className="pb-2">
      <h3 className="px-2 pt-2 pb-1 text-xs font-semibold text-faint">{t('favorites.title')}</h3>
      <ul className="flex flex-col gap-px">
        {favorites.map((favorite) => (
          <FavoriteRow key={favorite.id} favorite={favorite} showServer={serverId === undefined} />
        ))}
      </ul>
    </section>
  );
}
