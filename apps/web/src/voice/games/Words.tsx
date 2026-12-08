import { letterPoints, wordsLetterSchema, WORDS_CENTER, WORDS_LETTERS, WORDS_PREMIUMS, WORDS_SEATS, WORDS_SIZE, wordsScore, type WordsActivity, type WordsPlacement } from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ghostButton, primaryButton, secondaryButton } from '../../ui';
import { act, type Run } from '../activity';
import { Seat, useSeats } from './GameSeat';

const premiumClass = {
  L2: 'bg-[var(--sis-tint-0)]/45 text-text',
  L3: 'bg-[var(--sis-tint-0)] text-white',
  W2: 'bg-[var(--sis-tint-4)]/45 text-text',
  W3: 'bg-[var(--sis-tint-4)] text-white',
} as const;
const letters = Object.keys(WORDS_LETTERS).filter((l) => l !== '?');

// Board tiles size their letters to the board; rack tiles pass their own sizes.
function Tile({
  letter,
  blank = false,
  fresh = false,
  text = 'text-[min(3.6cqw,3.6cqh)]',
  small = 'text-[min(1.5cqw,1.5cqh)]',
}: {
  letter: string;
  blank?: boolean;
  fresh?: boolean;
  text?: string;
  small?: string;
}) {
  return (
    <span
      aria-hidden
      className={`relative flex size-full items-center justify-center rounded-[3px] bg-[#f4f6f8] ${text} leading-none font-bold text-[#1c232b] ring-1 ring-[#8a95a2] ${
        fresh ? 'outline-2 outline-offset-[-2px] outline-accent' : ''
      }`}
    >
      {letter === '?' ? '' : letter}
      {!blank && letter !== '?' && (
        <span className={`absolute right-[6%] bottom-[2%] font-semibold ${small}`}>{letterPoints(letter)}</span>
      )}
    </span>
  );
}

export function Words({ serverId, activity, rack, canControl, run }: { serverId: string; activity: WordsActivity; rack: string[] | null; canControl: boolean; run: Run }) {
  const { t } = useTranslation('voice');
  const { channelId, players, phase, board, blanks, inGame, turn, bag, racks, points, lastMove, result, score } = activity;
  const { seat, names, nameOf, seatButton } = useSeats(serverId, activity, canControl, run);
  // Tiles laid this turn, by rack position, before they are sent.
  const [pending, setPending] = useState<(WordsPlacement & { from: number })[]>([]);
  const [picked, setPicked] = useState<number | null>(null);
  const [blankFor, setBlankFor] = useState<{ from: number; index: number } | null>(null);
  const [swapping, setSwapping] = useState<number[] | null>(null);
  const myTurn = canControl && phase === 'playing' && seat === turn && inGame[seat];
  const tiles = rack ?? [];
  const used = new Set(pending.map((p) => p.from));
  const preview = pending.length ? wordsScore(board, blanks, pending) : null;
  const seatName = (i: number) => nameOf(i, t('words.seat', { n: i + 1 }));
  const seated = players.filter(Boolean).length;
  const fresh = new Set(lastMove?.cells ?? []);

  function clear() {
    setPending([]);
    setPicked(null);
    setBlankFor(null);
  }

  function onCell(index: number) {
    const placed = pending.find((p) => p.index === index);
    if (placed) return setPending(pending.filter((p) => p !== placed));
    if (picked === null || board[index] !== '') return;
    if (tiles[picked] === '?') return setBlankFor({ from: picked, index });
    setPending([...pending, { from: picked, index, letter: tiles[picked]!, blank: false }]);
    setPicked(null);
  }

  function send() {
    const placement = pending.map(({ index, letter, blank }) => ({ index, letter: wordsLetterSchema.parse(letter), blank }));
    void act({ channelId, type: 'words', move: { do: 'place', tiles: placement } }, run).then((code) => !code && clear());
  }

  const status =
    phase === 'lobby'
      ? seated < 2
        ? t('words.needPlayers')
        : t('words.ready')
      : phase === 'over'
        ? result && result.winners.length === 1
          ? result.winners[0] === seat
            ? t('game.youWon')
            : t('game.won', { name: seatName(result.winners[0]!) })
          : t('game.draw')
        : myTurn
          ? t('game.yourTurn')
          : t('game.turn', { name: seatName(turn) });

  const last =
    lastMove &&
    (lastMove.kind === 'place'
      ? t('words.played', { name: seatName(lastMove.seat), words: lastMove.words.join(', '), count: lastMove.points })
      : t(lastMove.kind === 'pass' ? 'words.passed' : 'words.swapped', { name: seatName(lastMove.seat) }));

  return (
    <div className="absolute inset-0 flex flex-col gap-2 overflow-y-auto p-3 pb-12 @2xl:flex-row">
      <div className="flex shrink-0 flex-col gap-2 @2xl:w-64">
        <ul aria-label={t('words.players')} className="grid grid-cols-2 gap-x-3 gap-y-1.5 @2xl:grid-cols-1">
          {[...Array(WORDS_SEATS).keys()].map((i) => (
            <li key={i} className="min-w-0">
              <Seat
                person={names[i] ?? null}
                active={phase === 'playing' && turn === i}
                ring="ring-accent"
                label={
                  phase === 'lobby'
                    ? t('words.wins', { count: score[i] ?? 0 })
                    : `${t('words.points', { count: points[i] ?? 0 })}${inGame[i] ? ` · ${t('words.tiles', { count: racks[i] ?? 0 })}` : ''}`
                }
              >
                {seatButton(i)}
              </Seat>
            </li>
          ))}
        </ul>
        <p role="status" className={`text-sm font-semibold ${myTurn || phase !== 'playing' ? 'text-text' : 'text-muted'}`}>
          {status}
        </p>
        {phase !== 'lobby' && <p className="text-xs text-muted">{t('words.bag', { count: bag })}</p>}
        {last && <p className="text-xs text-muted">{last}</p>}
        {phase !== 'playing' && canControl && seat !== -1 && (
          <button type="button" className={`${primaryButton} self-start`} disabled={seated < 2} onClick={() => void act({ channelId, type: 'begin' }, run)}>
            {phase === 'over' ? t('words.again') : t('words.begin')}
          </button>
        )}
        {phase === 'lobby' && <p className="text-xs text-faint">{t('words.rules')}</p>}
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center gap-2">
        <div className="relative aspect-square w-full shrink-0 @2xl:aspect-auto @2xl:min-h-0 @2xl:flex-1 @2xl:shrink" style={{ containerType: 'size' }}>
          <div
            role="group"
            aria-label={t('words.board')}
            className="absolute top-1/2 left-1/2 grid -translate-1/2 grid-cols-15 gap-px rounded-md bg-border p-px"
            style={{ width: 'min(100cqw, 100cqh)', height: 'min(100cqw, 100cqh)' }}
          >
            {board.map((letter, index) => {
              const placed = pending.find((p) => p.index === index);
              const premium = WORDS_PREMIUMS[index];
              const row = Math.floor(index / WORDS_SIZE) + 1;
              const col = (index % WORDS_SIZE) + 1;
              return (
                <button
                  key={index}
                  type="button"
                  aria-label={
                    letter || placed
                      ? t('words.cellLetter', { row, col, letter: letter || placed!.letter })
                      : t('words.cell', { row, col, premium: premium ? t(`words.premium.${premium}`) : '' })
                  }
                  disabled={!myTurn || (letter !== '' && !placed) || (!placed && picked === null)}
                  onClick={() => onCell(index)}
                  className={`relative flex items-center justify-center text-[min(1.7cqw,1.7cqh)] font-semibold ${
                    premium ? premiumClass[premium] : index === WORDS_CENTER ? 'bg-accent-soft' : 'bg-sunken'
                  }`}
                >
                  {letter ? (
                    <Tile letter={letter} blank={blanks.includes(index)} fresh={fresh.has(index)} />
                  ) : placed ? (
                    <Tile letter={placed.letter} blank={placed.blank} fresh />
                  ) : premium ? (
                    <span aria-hidden>{t(`words.premiumShort.${premium}`)}</span>
                  ) : index === WORDS_CENTER ? (
                    <span aria-hidden className="size-1/3 rotate-45 bg-accent/60" />
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
        {blankFor && (
          <div role="dialog" aria-label={t('words.blankLetter')} className="flex max-w-md flex-wrap justify-center gap-1 rounded-lg bg-surface p-2 shadow-[var(--sis-shadow)]">
            {letters.map((letter) => (
              <button
                key={letter}
                type="button"
                className="size-8 rounded-md bg-raised font-bold hover:bg-hover"
                onClick={() => {
                  setPending([...pending, { from: blankFor.from, index: blankFor.index, letter, blank: true }]);
                  setBlankFor(null);
                  setPicked(null);
                }}
              >
                {letter}
              </button>
            ))}
          </div>
        )}
        {rack && inGame[seat] && phase === 'playing' && (
          <>
            {preview && (
              <p className="text-xs text-muted" aria-live="polite">
                {typeof preview === 'string'
                  ? t(`words.problems.${preview}`)
                  : t('words.preview', { words: preview.words.map((w) => w.word).join(', '), count: preview.points })}
              </p>
            )}
            <div role="group" aria-label={t('words.rack')} className="flex gap-1">
              {tiles.map((letter, i) => {
                const chosen = swapping ? swapping.includes(i) : picked === i;
                return (
                  <button
                    key={i}
                    type="button"
                    aria-label={letter === '?' ? t('words.blank') : t('words.tile', { letter, count: letterPoints(letter) })}
                    aria-pressed={chosen}
                    disabled={used.has(i) || (!myTurn && !swapping)}
                    onClick={() =>
                      swapping ? setSwapping(chosen ? swapping.filter((s) => s !== i) : [...swapping, i]) : setPicked(picked === i ? null : i)
                    }
                    className={`size-10 rounded-md @md:size-11 ${used.has(i) ? 'opacity-30' : ''} ${chosen ? '-translate-y-1 outline-2 outline-accent' : ''}`}
                  >
                    <Tile letter={letter} text="text-lg" small="text-[9px]" />
                  </button>
                );
              })}
            </div>
            {myTurn && (
              <div className="flex flex-wrap justify-center gap-1.5">
                {swapping ? (
                  <>
                    <button
                      type="button"
                      className={`${primaryButton} h-8 px-3`}
                      disabled={swapping.length === 0 || bag < 7}
                      onClick={() =>
                        void act({ channelId, type: 'words', move: { do: 'swap', tiles: swapping.map((i) => (tiles[i] === '?' ? '?' : wordsLetterSchema.parse(tiles[i]))) } }, run).then(
                          (code) => !code && setSwapping(null),
                        )
                      }
                    >
                      {t('words.swapConfirm', { count: swapping.length })}
                    </button>
                    <button type="button" className={`${ghostButton} h-8 px-2`} onClick={() => setSwapping(null)}>
                      {t('activity.cancel')}
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" className={`${primaryButton} h-8 px-3`} disabled={!preview || typeof preview === 'string'} onClick={send}>
                      {t('words.play')}
                    </button>
                    <button type="button" className={`${secondaryButton} h-8 px-3`} disabled={pending.length === 0} onClick={clear}>
                      {t('words.takeBack')}
                    </button>
                    <button
                      type="button"
                      className={`${secondaryButton} h-8 px-3`}
                      disabled={bag < 7}
                      onClick={() => {
                        clear();
                        setSwapping([]);
                      }}
                    >
                      {t('words.swap')}
                    </button>
                    <button type="button" className={`${ghostButton} h-8 px-2`} onClick={() => void act({ channelId, type: 'words', move: { do: 'pass' } }, run)}>
                      {t('words.pass')}
                    </button>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
