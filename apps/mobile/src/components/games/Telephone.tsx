import {
  advanceDue,
  TELEPHONE_PLAYERS_MAX,
  TELEPHONE_PLAYERS_MIN,
  TELEPHONE_POINTS_MAX,
  TELEPHONE_TEXT_MAX,
  type DrawStroke,
  type TelephoneActivity,
  type TelephoneEntry,
} from '@sisoda/shared';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text, TextInput, View, type LayoutChangeEvent } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import { useCurrentUser } from '../../api';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';
import { Avatar, Button } from '../ui';
import { canvasHeight, DrawToolbar, Paper, useDrawing, type CanvasOp } from './canvas';
import { GameFrame, serverNow, useAct, useStyles as useGameStyles, useTicker, type PersonOf } from './common';

export function TelephoneStage({
  activity,
  prompt,
  focused,
  canControl,
  personOf,
  onUnfocus,
}: {
  activity: TelephoneActivity;
  prompt: TelephoneEntry | null;
  focused: boolean;
  canControl: boolean;
  personOf: PersonOf;
  onUnfocus: () => void;
}) {
  const styles = useStyles();
  const game = useGameStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const { error, act } = useAct();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [text, setText] = useState('');
  const [strokes, setStrokes] = useState<DrawStroke[]>([]);
  const { channelId, players, phase, step, phaseEndsAt, done, reveal, shown } = activity;
  const working = phase === 'write' || phase === 'draw' || phase === 'guess';
  const now = serverNow(useTicker(working && phaseEndsAt !== null));
  const left = phaseEndsAt ? Math.max(0, Math.ceil((Date.parse(phaseEndsAt) - now) / 1000)) : 0;
  const isPlayer = players.includes(me.id);
  const handedIn = done.includes(me.id);
  const nameOf = (id: string | null) => (id ? (personOf(id)?.name ?? t('voiceExtras.activity.someone')) : '');
  const points = strokes.reduce((sum, s) => sum + s.points.length, 0);
  const width = Math.max(0, Math.min(size.width, ((size.height - 160) * 1000) / canvasHeight));
  const pen = useDrawing({
    width,
    enabled: focused && canControl && phase === 'draw' && !handedIn && points < TELEPHONE_POINTS_MAX,
    turn: `${step}`,
    onOp: (op: CanvasOp) => setStrokes((current) => (op.op === 'stroke' ? [...current, op.stroke] : op.op === 'undo' ? current.slice(0, -1) : [])),
  });

  useEffect(() => {
    setText('');
    setStrokes([]);
  }, [step, phase]);

  const sent = useRef<{ key: string; at: number } | null>(null);
  useEffect(() => {
    if (!canControl || !working || left > 0 || !phaseEndsAt || !advanceDue(sent.current, phaseEndsAt, now)) return;
    sent.current = { key: phaseEndsAt, at: now };
    void act({ channelId, type: 'advance' });
  }, [canControl, working, left, phaseEndsAt, now, channelId, act]);

  const entryView = (entry: TelephoneEntry) =>
    entry.strokes ? (
      <Paper strokes={entry.strokes} live={null} width={width} />
    ) : (
      <Text style={styles.entry}>{entry.text || t('voiceExtras.telephone.blank')}</Text>
    );

  return (
    <GameFrame
      title={t('voiceExtras.activity.telephone')}
      meta={working ? `${t(`voiceExtras.telephone.steps.${phase}`)} · ${left}` : undefined}
      channelId={channelId}
      focused={focused}
      canControl={canControl}
      act={act}
      onUnfocus={onUnfocus}
      error={error}
    >
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ flexGrow: 1, gap: space.sm }} onLayout={(e: LayoutChangeEvent) => setSize(e.nativeEvent.layout)}>
        <View style={styles.players}>
          {players.map((id) => {
            const person = personOf(id);
            return (
              <View key={id} style={styles.chip}>
                {person && <Avatar user={person.user} size={20} />}
                <Text numberOfLines={1} style={styles.chipText}>
                  {nameOf(id)}
                </Text>
                {working && done.includes(id) && <Text style={[styles.chipText, { color: colors.success }]}>{t('voiceExtras.telephone.ready')}</Text>}
              </View>
            );
          })}
        </View>

        {(phase === 'lobby' || phase === 'over') && (
          <View style={{ gap: space.sm }}>
            <Text style={game.note}>{phase === 'over' ? t('voiceExtras.telephone.over') : t('voiceExtras.telephone.about')}</Text>
            {players.length < TELEPHONE_PLAYERS_MIN && <Text style={game.note}>{t('voiceExtras.telephone.needPlayers', { count: TELEPHONE_PLAYERS_MIN })}</Text>}
            {focused && canControl && (
              <View style={styles.actions}>
                <Button
                  title={isPlayer ? t('voiceExtras.activity.leaveGame') : t('voiceExtras.activity.joinGame')}
                  variant="secondary"
                  disabled={!isPlayer && players.length >= TELEPHONE_PLAYERS_MAX}
                  onPress={() => void act({ channelId, type: 'seat', take: !isPlayer })}
                />
                {isPlayer && (
                  <Button
                    title={phase === 'over' ? t('voiceExtras.telephone.again') : t('voiceExtras.activity.begin')}
                    disabled={players.length < TELEPHONE_PLAYERS_MIN}
                    onPress={() => void act({ channelId, type: 'begin' })}
                  />
                )}
              </View>
            )}
          </View>
        )}

        {working && (!isPlayer || handedIn) && (
          <Text accessibilityLiveRegion="polite" style={game.status}>
            {isPlayer ? t('voiceExtras.telephone.waiting', { done: done.length, total: players.length }) : t('voiceExtras.telephone.watching')}
          </Text>
        )}

        {focused && working && isPlayer && !handedIn && phase !== 'draw' && (
          <View style={{ gap: space.sm, alignItems: 'center' }}>
            {phase === 'guess' && prompt?.strokes && width > 0 && <Paper strokes={prompt.strokes} live={null} width={width} />}
            <TextInput
              value={text}
              onChangeText={setText}
              maxLength={TELEPHONE_TEXT_MAX}
              placeholder={phase === 'write' ? t('voiceExtras.telephone.writePlaceholder') : t('voiceExtras.telephone.guessPlaceholder')}
              placeholderTextColor={colors.faint}
              style={styles.input}
            />
            <Button
              title={t('voiceExtras.telephone.handIn')}
              disabled={!text.trim() || !canControl}
              onPress={() => void act({ channelId, type: 'telephone', move: { do: 'write', text: text.trim() } })}
            />
          </View>
        )}

        {focused && working && isPlayer && !handedIn && phase === 'draw' && (
          <View style={{ gap: space.sm, alignItems: 'center' }}>
            <Text style={game.status}>{t('voiceExtras.telephone.drawThis', { text: prompt?.text || t('voiceExtras.telephone.blank') })}</Text>
            {width > 0 && (
              <GestureDetector gesture={pen.gesture}>
                <Paper strokes={strokes} live={pen.live} width={width} />
              </GestureDetector>
            )}
            <DrawToolbar pen={pen} />
            <Button title={t('voiceExtras.telephone.handIn')} disabled={!canControl} onPress={() => void act({ channelId, type: 'telephone', move: { do: 'draw', strokes } })} />
          </View>
        )}

        {phase === 'reveal' && reveal && shown && (
          <View style={{ gap: space.sm, alignItems: 'center' }}>
            <Text style={game.note}>{t('voiceExtras.telephone.chainOf', { name: nameOf(players[reveal.chain] ?? null), entry: reveal.entry + 1, entries: players.length })}</Text>
            <Text style={game.status}>
              {t(shown.strokes ? 'voiceExtras.telephone.drew' : reveal.entry === 0 ? 'voiceExtras.telephone.wrote' : 'voiceExtras.telephone.guessed', { name: nameOf(shown.by) })}
            </Text>
            {width > 0 && entryView(shown)}
            {focused && canControl && isPlayer && <Button title={t('voiceExtras.telephone.next')} onPress={() => void act({ channelId, type: 'telephone', move: { do: 'next' } })} />}
          </View>
        )}
      </ScrollView>
    </GameFrame>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    players: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
    chip: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: 180, backgroundColor: colors.raised, borderRadius: radius.lg, paddingHorizontal: space.sm, paddingVertical: 3 },
    chipText: { flexShrink: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
    actions: { flexDirection: 'row', justifyContent: 'center', gap: space.sm },
    input: {
      alignSelf: 'stretch',
      minHeight: 44,
      color: colors.text,
      fontSize: font.base,
      fontFamily: fonts.regular,
      backgroundColor: colors.field,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: space.md,
    },
    entry: { color: colors.text, fontSize: font.xl, fontFamily: fonts.bold, textAlign: 'center' },
  }),
);
