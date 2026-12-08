import type { SeatedActivity } from '@sisoda/shared';
import type { TFunction } from 'i18next';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useCurrentUser } from '../../api';
import { Avatar, dangerButton, ghostButton, primaryButton, secondaryButton } from '../../ui';
import { act, usePeople, type Person, type Run } from '../activity';
import { useChannelParticipants } from '../connection';

// A player of a seated game: avatar ringed while on turn, a mark of their side, and seat buttons.
export function Seat({
  person,
  active,
  end = false,
  mark,
  ring,
  label,
  children,
}: {
  person: Person | null;
  active: boolean;
  end?: boolean;
  mark?: ReactNode;
  ring: string;
  label: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useTranslation('voice');
  return (
    <div className={`flex min-w-0 flex-1 items-center gap-2.5 ${end ? 'flex-row-reverse text-right' : ''}`}>
      <span className={`relative flex shrink-0 rounded-full ring-2 ring-offset-2 ring-offset-surface ${active ? ring : 'ring-transparent'}`}>
        {person ? <Avatar user={person.user} size="md" /> : <span className="size-8 rounded-full border-2 border-dashed border-field-border" />}
        {mark && <span className={`absolute -bottom-0.5 ${end ? '-left-0.5' : '-right-0.5'}`}>{mark}</span>}
      </span>
      <span className="min-w-0">
        <span className={`block truncate text-sm font-semibold ${person ? 'text-text' : 'text-faint'}`}>{person?.name ?? t('game.free')}</span>
        <span className={`flex min-h-5 flex-wrap items-center gap-x-2 text-xs whitespace-nowrap text-muted ${end ? 'justify-end' : ''}`}>
          {active ? <span className="font-medium text-text">{t('game.onTurn')}</span> : label}
          {children}
        </span>
      </span>
    </div>
  );
}

// Who sits where, and the sit/leave button of a seat: only the first free seat offers "sit", and a
// seat counts as free once its holder left the voice room, as the API sees it.
export function useSeats(serverId: string, activity: SeatedActivity, canControl: boolean, run: Run) {
  const { t } = useTranslation('voice');
  const me = useCurrentUser();
  const person = usePeople(serverId, activity.channelId);
  const participants = useChannelParticipants(serverId, activity.channelId);
  const { channelId, players } = activity;
  const seat = players.indexOf(me.id);
  const firstFree = players.findIndex((id) => id === null || !participants.some((p) => p.user.id === id));
  const seatButton = (index: number) =>
    canControl &&
    (seat === index ? (
      <button type="button" className={`${ghostButton} h-5 px-1.5 text-xs`} onClick={() => void act({ channelId, type: 'seat', take: false }, run)}>
        {t('game.leave')}
      </button>
    ) : (
      seat === -1 &&
      firstFree === index && (
        <button type="button" className={`${secondaryButton} h-6 px-2.5 text-xs`} onClick={() => void act({ channelId, type: 'seat', take: true }, run)}>
          {t('game.sit')}
        </button>
      )
    ));
  const names = players.map((id) => person(id));
  const nameOf = (index: number, fallback: string) => names[index]?.name ?? fallback;
  return { seat, full: !players.includes(null), names, nameOf, seatButton };
}

// The one-line state of a two-seat game: a result, a missing player, or whose turn it is.
export function seatedStatus(
  t: TFunction<'voice'>,
  { winner, seat, turn, players, nameOf }: { winner: number | 'draw' | null; seat: number; turn: number; players: (string | null)[]; nameOf: (index: number) => string },
) {
  if (winner === 'draw') return t('game.draw');
  if (winner !== null) return winner === seat ? t('game.youWon') : t('game.won', { name: nameOf(winner) });
  if (players.every((p) => p === null)) return t('game.noPlayers');
  if (players.includes(null)) return t('game.waiting');
  return turn === seat ? t('game.yourTurn') : t('game.turn', { name: nameOf(turn) });
}

// Offering or accepting a draw, and resigning after a second click, in two-player board games.
export function DrawResign({ drawOffer, seat, onDraw, onResign }: { drawOffer: number | null; seat: number; onDraw: () => void; onResign: () => void }) {
  const { t } = useTranslation('voice');
  const [confirming, setConfirming] = useState(false);
  const offered = drawOffer !== null && drawOffer !== seat;
  return (
    <>
      <button type="button" className={`${offered ? primaryButton : secondaryButton} h-7 px-3`} disabled={drawOffer === seat} onClick={onDraw}>
        {drawOffer === seat ? t('game.drawOffered') : offered ? t('game.acceptDraw') : t('game.offerDraw')}
      </button>
      {confirming ? (
        <>
          <button type="button" className={`${dangerButton} h-7 px-3`} onClick={onResign}>
            {t('game.resignConfirm')}
          </button>
          <button type="button" className={`${ghostButton} h-7 px-2`} onClick={() => setConfirming(false)}>
            {t('activity.cancel')}
          </button>
        </>
      ) : (
        <button type="button" className={`${ghostButton} h-7 px-2`} onClick={() => setConfirming(true)}>
          {t('game.resign')}
        </button>
      )}
    </>
  );
}
