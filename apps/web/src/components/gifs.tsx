import { searchKlipy, shareKlipy, type GifResult, type MessageResponse } from '@sisoda/shared';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, useMe } from '../api';
import { upsertMessage } from '../chat';
import { noteOwnMessage } from '../unread';
import { useMediaAppearance } from '../appearance';
import { AnimatedImage, escapeHandledElsewhere, FormError, inputClass, secondaryButton } from '../ui';
import { ChevronLeftIcon } from '../icons';

const searchDelayMs = 300;
const favoritesKey = 'sisoda-klipy-favorites';
const favoritesLimit = 60;
const categories = ['hello', 'lol', 'love', 'congrats', 'birthday', 'sad', 'wow', 'dance'] as const;

function readFavorites(): GifResult[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(favoritesKey) ?? '[]');
    return Array.isArray(parsed) ? (parsed as GifResult[]) : [];
  } catch (err) {
    console.warn('Ignoring unreadable GIF favorites', err);
    return [];
  }
}

function useFavorites() {
  const [favorites, setFavorites] = useState(readFavorites);
  const toggle = (gif: GifResult) =>
    setFavorites((current) => {
      const next = current.some((g) => g.slug === gif.slug)
        ? current.filter((g) => g.slug !== gif.slug)
        : [gif, ...current].slice(0, favoritesLimit);
      localStorage.setItem(favoritesKey, JSON.stringify(next));
      return next;
    });
  return { favorites, toggle };
}

function useGifSearch() {
  const { i18n } = useTranslation();
  const appKey = useGifKey();
  const meId = useMe().data?.id ?? '';
  return (q: string, page = 1) =>
    searchKlipy(appKey!, { q, page, customerId: meId, locale: i18n.language.startsWith('en') ? 'en' : 'tr' });
}

// A browsing tile: a label over a dimmed GIF, like the categories of a sticker shelf.
function CategoryTile({ label, cover, onClick }: { label: string; cover: string | undefined; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group/tile relative flex h-20 items-center justify-center overflow-hidden rounded-md bg-sunken text-base font-semibold text-white"
    >
      {cover && (
        <img
          src={cover}
          alt=""
          loading="lazy"
          className="absolute inset-0 size-full object-cover opacity-45 transition-opacity duration-(--sis-duration-fast) ease-sis group-hover/tile:opacity-65"
        />
      )}
      <span className="relative drop-shadow">{label}</span>
    </button>
  );
}

function CoverTile({ term, label, onPick }: { term: string; label: string; onPick: (term: string) => void }) {
  const searchGifs = useGifSearch();
  // Cached for the session.
  const cover = useQuery({
    queryKey: ['gif-cover', term],
    queryFn: async () => (await searchGifs(term)).gifs[0]?.previewUrl ?? null,
    staleTime: Infinity,
  }).data;
  return <CategoryTile label={label} cover={cover ?? undefined} onClick={() => onPick(term)} />;
}

function StarIcon({ filled }: { filled: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width={16} height={16} fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={2} strokeLinejoin="round" aria-hidden>
      <path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z" />
    </svg>
  );
}

// Columns rather than rows, so GIFs of different heights stack without gaps.
function GifGrid({ gifs, favorites, disabled, onSend, onToggleFavorite }: {
  gifs: GifResult[];
  favorites: GifResult[];
  disabled: boolean;
  onSend: (gif: GifResult) => void;
  onToggleFavorite: (gif: GifResult) => void;
}) {
  const { t } = useTranslation();
  return (
    <ul className="columns-2 gap-1.5">
      {gifs.map((gif) => {
        const favorite = favorites.some((g) => g.slug === gif.slug);
        const favoriteLabel = t(favorite ? 'gif.removeFavorite' : 'gif.addFavorite');
        return (
          <li key={gif.slug} className="group relative mb-1.5 break-inside-avoid">
            <button
              type="button"
              aria-label={t('gif.send', { title: gif.title })}
              disabled={disabled}
              onClick={() => onSend(gif)}
              className="block w-full overflow-hidden rounded-md bg-sunken hover:outline-2 hover:outline-accent disabled:opacity-60"
              style={{ aspectRatio: `${gif.width} / ${gif.height}` }}
            >
              <img src={gif.previewUrl} alt={gif.title} loading="lazy" className="size-full object-cover" />
            </button>
            <button
              type="button"
              aria-label={favoriteLabel}
              title={favoriteLabel}
              aria-pressed={favorite}
              onClick={() => onToggleFavorite(gif)}
              className={`absolute top-1 right-1 flex size-7 items-center justify-center rounded-md bg-sunken/80 hover:text-accent ${
                favorite ? 'text-accent' : 'text-text opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100'
              }`}
            >
              <StarIcon filled={favorite} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function GifDialog({ channelId, initialQuery, onClose, onSent }: {
  channelId: string;
  initialQuery: string;
  onClose: () => void;
  onSent: () => void;
}) {
  const { t } = useTranslation();
  const [input, setInput] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery);
  // What shows while the search box is empty: the shelf of categories, trending or favorites.
  const [browse, setBrowse] = useState<'shelf' | 'trending' | 'favorites'>('shelf');
  const { favorites, toggle } = useFavorites();
  const searchGifs = useGifSearch();
  const appKey = useGifKey();
  const meId = useMe().data?.id ?? '';
  useEffect(() => {
    const timer = setTimeout(() => setQuery(input.trim()), searchDelayMs);
    return () => clearTimeout(timer);
  }, [input]);

  const listing = query !== '' || browse === 'trending';
  const gifs = useInfiniteQuery({
    queryKey: ['gifs', query],
    queryFn: ({ pageParam }) => searchGifs(query, pageParam),
    initialPageParam: 1,
    getNextPageParam: (page) => page.next ?? undefined,
    enabled: listing,
  });
  const send = useMutation({
    mutationFn: (gif: GifResult) =>
      api<MessageResponse>(`/api/channels/${channelId}/messages`, { method: 'POST', body: { content: gif.url, nonce: crypto.randomUUID() } }),
    onSuccess: ({ message }, gif) => {
      shareKlipy(appKey!, gif.slug, meId, query);
      upsertMessage(message);
      noteOwnMessage(message.channelId, message.id);
      onSent();
      onClose();
    },
  });
  const results = gifs.data?.pages.flatMap((page) => page.gifs) ?? [];
  const back = input !== '' || browse !== 'shelf';
  const panel = useRef<HTMLDivElement>(null);
  // Closes like a popover: Esc, or a press outside it other than on the GIF button that toggles it.
  useEffect(() => {
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Element;
      if (!panel.current?.contains(target) && !target.closest('[data-gif-toggle]') && !target.closest('dialog[open]')) onClose();
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !escapeHandledElsewhere(e)) {
        e.preventDefault();
        onClose();
      }
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);
  const grid = (list: GifResult[]) => (
    <GifGrid gifs={list} favorites={favorites} disabled={send.isPending} onSend={(gif) => send.mutate(gif)} onToggleFavorite={toggle} />
  );

  return (
    <div
      ref={panel}
      role="dialog"
      aria-label={t('gif.title')}
      className="sis-pop-in absolute right-4 bottom-full z-20 mb-2 flex h-[min(28rem,65dvh)] w-[min(26rem,calc(100%-2rem))] flex-col gap-2 rounded-lg border border-border bg-raised p-2 shadow-pop [--sis-pop-origin:bottom] max-sm:left-4 max-sm:w-auto"
    >
      <div className="flex items-center gap-1.5">
        {back && (
          <button
            type="button"
            aria-label={t('gif.back')}
            title={t('gif.back')}
            onClick={() => {
              setInput('');
              setQuery('');
              setBrowse('shelf');
            }}
            className="flex size-9 shrink-0 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-text"
          >
            <ChevronLeftIcon />
          </button>
        )}
        <input
          type="search"
          aria-label={t('gif.search')}
          placeholder={t('gif.search')}
          autoFocus
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            if (!e.target.value) setBrowse('shelf');
          }}
          className={`${inputClass} min-w-0 flex-1`}
        />
      </div>
      <FormError message={gifs.error?.message ?? send.error?.message} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!listing && browse === 'shelf' && (
          <div className="grid grid-cols-2 gap-1.5">
            <CategoryTile label={t('gif.favorites')} cover={favorites[0]?.previewUrl} onClick={() => setBrowse('favorites')} />
            <CoverTile term="" label={t('gif.trending')} onPick={() => setBrowse('trending')} />
            {categories.map((key) => {
              const label = t(`gif.categories.${key}`);
              return <CoverTile key={key} term={label} label={label} onPick={setInput} />;
            })}
          </div>
        )}
        {!listing && browse === 'favorites' &&
          (favorites.length === 0 ? <p className="text-sm text-muted">{t('gif.favoritesEmpty')}</p> : grid(favorites))}
        {listing && (
          <>
            {gifs.isPending && <p className="text-sm text-muted">{t('common.loading')}</p>}
            {gifs.data && results.length === 0 && <p className="text-sm text-muted">{t('gif.empty')}</p>}
            {grid(results)}
            {gifs.hasNextPage && (
              <div className="pt-1">
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={gifs.isFetchingNextPage}
                  onClick={() => gifs.fetchNextPage()}
                >
                  {gifs.isFetchingNextPage ? t('common.loading') : t('gif.more')}
                </button>
              </div>
            )}
          </>
        )}
      </div>
      <p className="text-right text-xs text-faint">{t('gif.powered')}</p>
    </div>
  );
}

// Null until the API hands out a KLIPY key; the GIF button stays hidden without one.
function useGifKey() {
  return (
    useQuery({
      queryKey: ['gif-config'],
      queryFn: () => api<{ appKey: string | null }>('/api/gifs/config'),
      staleTime: Infinity,
    }).data?.appKey ?? null
  );
}

export const useGifsEnabled = () => useGifKey() !== null;

// A message that is only a KLIPY media URL shows as the GIF, loaded from KLIPY as its terms require.
export function KlipyGif({ url }: { url: string }) {
  const { t } = useTranslation();
  const { autoplayGifs } = useMediaAppearance();
  return (
    <AnimatedImage
      still={!autoplayGifs}
      src={url}
      alt={t('gif.alt')}
      loading="lazy"
      referrerPolicy="no-referrer"
      className="mt-1 block max-h-80 max-w-[min(400px,100%)] rounded-md bg-sunken"
    />
  );
}

export function GifIcon() {
  return (
    <span aria-hidden className="rounded-sm border border-current px-0.5 text-[10px] leading-3 font-semibold">
      GIF
    </span>
  );
}
