import assert from 'node:assert/strict';
import { test } from 'node:test';
import { telephoneAdvance, telephoneBegin, telephoneChain, telephoneMove, telephonePrompt, type TelephoneActivity, type TelephoneHidden } from '@sisoda/shared';

const lobby = (players: string[]): TelephoneActivity => ({
  kind: 'telephone',
  channelId: 'c',
  startedBy: players[0]!,
  players,
  phase: 'lobby',
  step: 0,
  phaseEndsAt: null,
  done: [],
  reveal: null,
  shown: null,
});
const stroke = { color: '#e5484d' as const, size: 8 as const, points: [10, 10, 500, 500] };

test('every chain gets one entry from each player, alternating drawing and guessing', () => {
  assert.equal(telephoneBegin(lobby(['a', 'b']), 0), null);
  let { activity, hidden } = telephoneBegin(lobby(['a', 'b', 'c']), 0)!;
  const step = (move: (id: string) => Parameters<typeof telephoneMove>[3]) => {
    for (const id of activity.players) ({ activity, hidden } = telephoneMove(activity, hidden, id, move(id), 0)!);
  };
  step((id) => ({ do: 'write', text: `${id} yazdı` }));
  assert.equal(activity.phase, 'draw');
  // b draws a's prompt: chains move one place each step.
  assert.equal(telephoneChain(3, 1, 1), 0);
  assert.deepEqual(telephonePrompt(activity, hidden, 'b'), { by: 'a', text: 'a yazdı', strokes: null });
  // A drawing step refuses text, and nobody hands in twice.
  assert.equal(telephoneMove(activity, hidden, 'a', { do: 'write', text: 'x' }, 0), null);
  step(() => ({ do: 'draw', strokes: [stroke] }));
  assert.equal(activity.phase, 'guess');
  assert.deepEqual(telephonePrompt(activity, hidden, 'c')?.strokes, [stroke]);
  step((id) => ({ do: 'write', text: `${id} tahmini` }));
  assert.equal(activity.phase, 'reveal');
  assert.deepEqual(
    hidden.chains[0]!.map((e) => e.by),
    ['a', 'b', 'c'],
  );
  assert.deepEqual(activity.shown, { by: 'a', text: 'a yazdı', strokes: null });
  for (let i = 0; i < 8; i++) ({ activity, hidden } = telephoneMove(activity, hidden, 'c', { do: 'next' }, 0)!);
  assert.deepEqual(activity.reveal, { chain: 2, entry: 2 });
  ({ activity, hidden } = telephoneMove(activity, hidden, 'a', { do: 'next' }, 0)!);
  assert.equal(activity.phase, 'over');
});

test('the deadline moves on and fills what is missing with an empty entry', () => {
  let { activity, hidden }: { activity: TelephoneActivity; hidden: TelephoneHidden } = telephoneBegin(lobby(['a', 'b', 'c']), 0)!;
  ({ activity, hidden } = telephoneMove(activity, hidden, 'a', { do: 'write', text: 'kedi' }, 0)!);
  assert.equal(telephoneAdvance(activity, hidden, 1000), null);
  ({ activity, hidden } = telephoneAdvance(activity, hidden, 60_000)!);
  assert.equal(activity.phase, 'draw');
  assert.deepEqual(hidden.chains[1]![0], { by: 'b', text: '', strokes: null });
});
