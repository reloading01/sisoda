import { displayNameOf, type BanAppeal, type BanAppealsResponse, type ServerDetail } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { api, errorText, queryClient } from '../../../api';
import { SettingsScreen } from '../../../components/SettingsList';
import { Avatar, Button, EmptyState, ErrorText, Field, ListSkeleton, Sheet, sheetScroll } from '../../../components/ui';
import { formatDateTime } from '../../../format';
import { settingsKeys, SettingsGate } from '../../../serverSettings';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

const statuses = ['OPEN', 'ACCEPTED', 'REJECTED'] as const;
const appealsKey = (serverId: string) => ['appeals', serverId] as const;

function AnswerSheet({ serverId, answering, onClose }: { serverId: string; answering: { appeal: BanAppeal; status: 'ACCEPTED' | 'REJECTED' } | null; onClose: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [response, setResponse] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setResponse('');
    setError(null);
    onClose();
  };
  const send = async () => {
    if (!answering) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/servers/${serverId}/appeals/${answering.appeal.id}`, { method: 'PATCH', body: { status: answering.status, response } });
      await queryClient.invalidateQueries({ queryKey: appealsKey(serverId) });
      await queryClient.invalidateQueries({ queryKey: settingsKeys.bans(serverId) });
      close();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const accept = answering?.status === 'ACCEPTED';
  return (
    <Sheet visible={!!answering} onClose={close}>
      <ScrollView showsVerticalScrollIndicator={false} style={sheetScroll} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheet}>
        {answering && (
          <>
            <Text style={styles.sheetTitle}>
              {t(accept ? 'serverAdmin.appeals.acceptTitle' : 'serverAdmin.appeals.rejectTitle', { name: displayNameOf(answering.appeal.user) })}
            </Text>
            <Text style={styles.muted}>{t(accept ? 'serverAdmin.appeals.acceptHint' : 'serverAdmin.appeals.rejectHint')}</Text>
            <Field label={t('serverAdmin.appeals.response')} value={response} onChangeText={setResponse} maxLength={500} multiline />
            {error && <ErrorText>{error}</ErrorText>}
            <Button
              title={t(accept ? 'serverAdmin.appeals.accept' : 'serverAdmin.appeals.reject')}
              variant={accept ? 'primary' : 'danger'}
              busy={busy}
              onPress={() => void send()}
            />
          </>
        )}
      </ScrollView>
    </Sheet>
  );
}

function Appeals({ server }: { server: ServerDetail }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [status, setStatus] = useState<(typeof statuses)[number]>('OPEN');
  const [answering, setAnswering] = useState<{ appeal: BanAppeal; status: 'ACCEPTED' | 'REJECTED' } | null>(null);
  const appeals = useQuery({
    queryKey: [...appealsKey(server.id), status],
    queryFn: async () => (await api<BanAppealsResponse>(`/api/servers/${server.id}/appeals?status=${status}`)).appeals,
  });
  return (
    <SettingsScreen title={t('serverAdmin.appeals.title')} subtitle={server.name}>
      <Text style={styles.muted}>{server.banAppeals ? t('serverAdmin.appeals.reviewIntro') : t('serverAdmin.appeals.offIntro')}</Text>
      <View accessibilityRole="tablist" style={styles.tabs}>
        {statuses.map((s) => (
          <Pressable
            key={s}
            accessibilityRole="tab"
            accessibilityState={{ selected: status === s }}
            onPress={() => setStatus(s)}
            style={[styles.tab, status === s && styles.tabOn]}
          >
            <Text style={[styles.tabText, status === s && { color: colors.text }]}>{t(`serverAdmin.appeals.status.${s}`)}</Text>
          </Pressable>
        ))}
      </View>
      {appeals.isPending && <ListSkeleton rows={3} avatar />}
      {appeals.error && <ErrorText>{appeals.error.message}</ErrorText>}
      {appeals.data?.length === 0 && <EmptyState title={t('serverAdmin.appeals.empty')} />}
      {appeals.data?.map((appeal) => (
        <View key={appeal.id} style={styles.card}>
          <View style={styles.head}>
            <Avatar user={appeal.user} size={36} />
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{displayNameOf(appeal.user)}</Text>
              <Text style={styles.meta}>{formatDateTime(appeal.createdAt)}</Text>
            </View>
          </View>
          {appeal.banReason && <Text style={styles.meta}>{t('serverAdmin.appeals.banReason', { reason: appeal.banReason })}</Text>}
          <Text style={styles.text}>{appeal.text}</Text>
          {appeal.response && <Text style={styles.response}>{appeal.response}</Text>}
          {appeal.status === 'OPEN' ? (
            <View style={styles.actions}>
              <Button title={t('serverAdmin.appeals.accept')} onPress={() => setAnswering({ appeal, status: 'ACCEPTED' })} />
              <Button title={t('serverAdmin.appeals.reject')} variant="secondary" onPress={() => setAnswering({ appeal, status: 'REJECTED' })} />
            </View>
          ) : (
            appeal.resolvedBy && (
              <Text style={styles.meta}>
                {t('serverAdmin.appeals.resolvedBy', { name: displayNameOf(appeal.resolvedBy), date: formatDateTime(appeal.resolvedAt ?? appeal.createdAt) })}
              </Text>
            )
          )}
        </View>
      ))}
      <AnswerSheet serverId={server.id} answering={answering} onClose={() => setAnswering(null)} />
    </SettingsScreen>
  );
}

export default function AppealSettings() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="appeals" title={t('serverAdmin.appeals.title')}>
      {(server) => <Appeals server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  muted: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 20 },
  tabs: { flexDirection: 'row', gap: space.xs },
  tab: { minHeight: 36, justifyContent: 'center', paddingHorizontal: space.md, borderRadius: radius.pill },
  tabOn: { backgroundColor: colors.accentSoft },
  tabText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium },
  card: { gap: space.sm, padding: space.lg, borderRadius: radius.card, backgroundColor: colors.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  name: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  meta: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  text: { color: colors.text, fontSize: font.base, fontFamily: fonts.regular, lineHeight: 22 },
  response: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, borderLeftWidth: 2, borderLeftColor: colors.border, paddingLeft: space.sm },
  actions: { flexDirection: 'row', gap: space.sm },
  sheet: { padding: space.lg, gap: space.md },
  sheetTitle: { color: colors.text, fontSize: font.lg, fontFamily: fonts.bold },
}));
