import { BOARD_COLUMN_NAME_MAX, BOARD_COLUMNS_MAX, type BoardColumn } from '@sisoda/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { errorText } from '../../api';
import { saveColumns, useBoard } from '../../boards';
import { Section, SettingsScreen } from '../../components/SettingsList';
import { Button, ErrorText, IconButton, ListSkeleton } from '../../components/ui';
import { useServer } from '../../servers';
import { font, fonts, makeStyles, space, useColors } from '../../theme';

// MANAGE_CHANNELS: rename, reorder, add and remove a board's columns.
export default function BoardColumns() {
  const { serverId, channelId } = useLocalSearchParams<{ serverId: string; channelId: string }>();
  const { t } = useTranslation();
  const board = useServer(serverId).data?.channels.find((c) => c.id === channelId);
  const columns = useBoard(channelId).data?.columns;
  return (
    <SettingsScreen title={t('boards.columns.edit')} subtitle={board ? `#${board.name}` : undefined} close>
      {columns ? <ColumnsForm channelId={channelId} columns={columns} /> : <ListSkeleton rows={3} />}
    </SettingsScreen>
  );
}

function ColumnsForm({ channelId, columns }: { channelId: string; columns: BoardColumn[] }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const nextKey = useRef(0);
  const [rows, setRows] = useState<{ id?: string; name: string; key: string }[]>(() => columns.map((c) => ({ ...c, key: c.id })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const swap = (index: number, other: number) =>
    setRows((current) => {
      const next = [...current];
      [next[index], next[other]] = [next[other]!, next[index]!];
      return next;
    });
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await saveColumns(channelId, rows.map(({ id, name }) => (id ? { id, name } : { name })));
      router.back();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <>
      <Section hint={t('boards.columns.hint', { count: BOARD_COLUMNS_MAX })}>
        {rows.map((row, index) => (
          <View key={row.key} style={styles.row}>
            <TextInput
              value={row.name}
              onChangeText={(name) => setRows((current) => current.map((r) => (r.key === row.key ? { ...r, name } : r)))}
              maxLength={BOARD_COLUMN_NAME_MAX}
              accessibilityLabel={t('boards.columns.name', { position: index + 1 })}
              placeholder={t('boards.columns.name', { position: index + 1 })}
              placeholderTextColor={colors.faint}
              selectionColor={colors.accent}
              cursorColor={colors.accent}
              style={styles.input}
            />
            <IconButton icon="arrowUp" size={18} label={t('boards.columns.up', { name: row.name })} disabled={index === 0} onPress={() => swap(index, index - 1)} />
            <IconButton
              icon="arrowDown"
              size={18}
              label={t('boards.columns.down', { name: row.name })}
              disabled={index === rows.length - 1}
              onPress={() => swap(index, index + 1)}
            />
            <IconButton
              icon="close"
              size={18}
              label={t('boards.columns.remove', { name: row.name })}
              disabled={rows.length === 1}
              onPress={() => setRows((current) => current.filter((r) => r.key !== row.key))}
            />
          </View>
        ))}
      </Section>
      {rows.length < BOARD_COLUMNS_MAX && (
        <Button
          title={t('boards.columns.add')}
          variant="secondary"
          onPress={() => setRows((current) => [...current, { name: '', key: `new-${nextKey.current++}` }])}
        />
      )}
      {rows.filter((r) => r.id).length < columns.length && <Text style={styles.note}>{t('boards.columns.removeNote')}</Text>}
      {error && <ErrorText>{error}</ErrorText>}
      <Button title={t('actions.save')} busy={busy} disabled={rows.some((r) => !r.name.trim())} onPress={() => void save()} />
    </>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 56, paddingLeft: space.lg, paddingRight: space.xs },
  input: { flex: 1, minWidth: 0, minHeight: 44, color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
  note: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16, paddingHorizontal: space.xs },
}));
