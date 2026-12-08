import type { MyBan, MyBansResponse } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { api, errorText, queryClient } from '../../../api';
import { SettingsScreen } from '../../../components/SettingsList';
import { Button, EmptyState, ErrorText, Field, ListSkeleton, ServerIcon, Sheet, sheetScroll } from '../../../components/ui';
import { formatDateTime } from '../../../format';
import { myBansKey } from '../../../serverAdmin';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

function AppealSheet({ ban, onClose }: { ban: MyBan | null; onClose: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setText('');
    setError(null);
    onClose();
  };
  const send = async () => {
    if (!ban) return;
    setBusy(true);
    setError(null);
    try {
      await api<void>(`/api/servers/${ban.server.id}/appeal`, { method: 'POST', body: { text } });
      await queryClient.invalidateQueries({ queryKey: myBansKey });
      close();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet visible={!!ban} onClose={close}>
      <ScrollView showsVerticalScrollIndicator={false} style={sheetScroll} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheet}>
        {ban && (
          <>
            <Text style={styles.sheetTitle}>{t('serverAdmin.myBans.appealTitle', { name: ban.server.name })}</Text>
            <Text style={styles.muted}>{t('serverAdmin.myBans.appealHint')}</Text>
            <Field label={t('serverAdmin.myBans.appealText')} value={text} onChangeText={setText} maxLength={1000} multiline />
            {error && <ErrorText>{error}</ErrorText>}
            <Button title={t('serverAdmin.myBans.send')} busy={busy} disabled={text.trim().length < 10} onPress={() => void send()} />
          </>
        )}
      </ScrollView>
    </Sheet>
  );
}

// Servers the user is banned from, with the appeal form where the server takes appeals.
export default function MyBans() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const bans = useQuery({ queryKey: myBansKey, queryFn: () => api<MyBansResponse>('/api/users/me/bans') });
  const [appealing, setAppealing] = useState<MyBan | null>(null);
  const empty = bans.data && bans.data.bans.length === 0 && bans.data.accepted.length === 0;
  return (
    <SettingsScreen title={t('serverAdmin.myBans.title')}>
      <Text style={styles.muted}>{t('serverAdmin.myBans.intro')}</Text>
      {bans.isPending && <ListSkeleton rows={3} avatar />}
      {bans.error && <ErrorText>{bans.error.message}</ErrorText>}
      {empty && <EmptyState title={t('serverAdmin.myBans.empty')} />}
      {bans.data?.accepted.map((a) => (
        <View key={a.id} style={[styles.card, { borderColor: colors.success }]}>
          <ServerIcon server={a.server} size={40} />
          <View style={styles.body}>
            <Text style={styles.name}>{a.server.name}</Text>
            <Text style={[styles.muted, { color: colors.success }]}>{t('serverAdmin.myBans.accepted')}</Text>
            {a.response && <Text style={styles.muted}>{a.response}</Text>}
          </View>
        </View>
      ))}
      {bans.data?.bans.map((ban) => (
        <View key={ban.server.id} style={styles.card}>
          <ServerIcon server={ban.server} size={40} />
          <View style={styles.body}>
            <Text style={styles.name}>{ban.server.name}</Text>
            <Text style={styles.meta}>
              {t('serverAdmin.myBans.bannedAt', { date: formatDateTime(ban.bannedAt) })}
              {ban.reason ? ` · ${t('serverAdmin.myBans.reason', { reason: ban.reason })}` : ''}
            </Text>
            {ban.appeal ? (
              <>
                <Text style={[styles.muted, ban.appeal.status === 'REJECTED' && { color: colors.danger }]}>
                  {t(`serverAdmin.myBans.appeal.${ban.appeal.status}`)}
                </Text>
                {ban.appeal.response && <Text style={styles.response}>{ban.appeal.response}</Text>}
              </>
            ) : ban.appealsEnabled ? (
              <View style={{ alignSelf: 'flex-start' }}>
                <Button title={t('serverAdmin.myBans.appealAction')} variant="secondary" onPress={() => setAppealing(ban)} />
              </View>
            ) : (
              <Text style={styles.meta}>{t('serverAdmin.myBans.noAppeals')}</Text>
            )}
          </View>
        </View>
      ))}
      <AppealSheet ban={appealing} onClose={() => setAppealing(null)} />
    </SettingsScreen>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  muted: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 20 },
  card: { flexDirection: 'row', gap: space.md, padding: space.lg, borderRadius: radius.card, backgroundColor: colors.raised, borderWidth: 1, borderColor: 'transparent' },
  body: { flex: 1, gap: space.xs },
  name: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  meta: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  response: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, borderLeftWidth: 2, borderLeftColor: colors.border, paddingLeft: space.sm },
  sheet: { padding: space.lg, gap: space.md },
  sheetTitle: { color: colors.text, fontSize: font.lg, fontFamily: fonts.bold },
}));
