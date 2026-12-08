import { isTextChannelType, type InvitePreview, type InvitePreviewResponse, type ServerDetailResponse, type ServerResponse } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, ApiError, errorText, queryClient } from '../../../api';
import { ScreenHeader } from '../../../components/ScreenHeader';
import { Button, EmptyState, ErrorText, Icon, ListSkeleton, ServerIcon } from '../../../components/ui';
import { absoluteUrl } from '../../../config';
import { openLocation } from '../../../navigation';
import { channelGroups, upsertServer } from '../../../servers';
import { font, fonts, makeStyles, radius, space, tintOf, useColors } from '../../../theme';

// Opens a server after joining: the invite's channel, else its first text channel.
export async function openServer(serverId: string, channelId: string | null) {
  const { server } = await api<ServerDetailResponse>(`/api/servers/${serverId}`);
  const target = channelId ?? channelGroups(server).flatMap((g) => g.channels).find((c) => c.type === 'TEXT')?.id;
  if (target) openLocation({ serverId, channelId: target });
  router.dismissTo('/');
}

export const inviteChannelId = (invite: InvitePreview) => (invite.channel && isTextChannelType(invite.channel.type) ? invite.channel.id : null);

export async function joinInvite(code: string, invite: InvitePreview) {
  const { server } = await api<ServerResponse>(`/api/invites/${encodeURIComponent(code)}/accept`, { method: 'POST' });
  upsertServer(server);
  queryClient.setQueryData<InvitePreview>(['invite', code], (data) => data && { ...data, alreadyMember: true });
  await openServer(server.id, inviteChannelId(invite));
}

export default function Invite() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { code } = useLocalSearchParams<{ code: string }>();
  const preview = useQuery({
    queryKey: ['invite', code],
    queryFn: async () => (await api<InvitePreviewResponse>(`/api/invites/${encodeURIComponent(code)}`)).invite,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A 403 on joining is a ban; the bans page holds the appeal form.
  const [banned, setBanned] = useState(false);

  const accept = async () => {
    if (!preview.data) return;
    setBusy(true);
    setError(null);
    try {
      await joinInvite(code, preview.data);
    } catch (err) {
      setError(errorText(err));
      setBanned(err instanceof ApiError && err.status === 403 && !preview.data.invitesPaused);
    } finally {
      setBusy(false);
    }
  };

  const invite = preview.data;
  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('invite.title')} close />
      {preview.isPending ? (
        <ListSkeleton avatar rows={3} />
      ) : preview.isError || !invite ? (
        <EmptyState title={t('invite.invalidTitle')} text={preview.error ? errorText(preview.error) : undefined} />
      ) : (
        <View style={styles.content}>
          <View style={styles.card}>
            <View style={[styles.banner, { backgroundColor: tintOf(invite.server.name) }]}>
              {invite.server.bannerUrl && <Image source={{ uri: absoluteUrl(invite.server.bannerUrl) }} style={StyleSheet.absoluteFill} />}
            </View>
            <View style={styles.cardBody}>
              <View style={styles.icon}>
                <ServerIcon server={invite.server} size={72} />
              </View>
              <Text style={styles.kicker}>{t('invite.invited')}</Text>
              <Text style={styles.name}>{invite.server.name}</Text>
              {invite.server.description && <Text style={styles.description}>{invite.server.description}</Text>}
              <View style={styles.counts}>
                <View style={styles.count}>
                  <View style={[styles.dot, { backgroundColor: colors.success }]} />
                  <Text style={styles.countText}>{t('invite.online', { count: invite.server.onlineCount })}</Text>
                </View>
                <View style={styles.count}>
                  <View style={[styles.dot, { backgroundColor: colors.faint }]} />
                  <Text style={styles.countText}>{t('invite.members', { count: invite.server.memberCount })}</Text>
                </View>
              </View>
              {invite.channel && (
                <View style={styles.channel}>
                  <Icon name={invite.channel.type === 'VOICE' ? 'speaker' : 'hash'} size={16} color={colors.muted} />
                  <Text style={styles.countText}>{invite.channel.name}</Text>
                </View>
              )}
            </View>
          </View>
          {error && <ErrorText>{error}</ErrorText>}
          {banned && <Button title={t('serverAdmin.myBans.appealLink')} variant="secondary" onPress={() => router.push('/settings/bans')} />}
          {invite.invitesPaused && !invite.alreadyMember && <Text style={styles.paused}>{t('serverAdmin.safety.invitesPausedNotice')}</Text>}
          <View style={[styles.actions, { paddingBottom: insets.bottom + space.lg }]}>
            {invite.alreadyMember ? (
              <Button title={t('invite.open')} onPress={() => void openServer(invite.server.id, inviteChannelId(invite)).catch((err: unknown) => setError(errorText(err)))} />
            ) : (
              <Button title={t('invite.join')} busy={busy} disabled={invite.invitesPaused} onPress={() => void accept()} />
            )}
          </View>
        </View>
      )}
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  paused: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, textAlign: 'center' },
  content: { flex: 1, padding: space.lg, gap: space.lg },
  card: { backgroundColor: colors.raised, borderRadius: radius.card, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  banner: { height: 110, opacity: 0.85 },
  cardBody: { padding: space.lg, paddingTop: 0, gap: space.xs },
  icon: { marginTop: -40, marginBottom: space.sm, alignSelf: 'flex-start', borderRadius: 26, borderWidth: 5, borderColor: colors.raised },
  kicker: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium },
  name: { color: colors.text, fontSize: 24, fontFamily: fonts.bold },
  description: { color: colors.muted, fontSize: font.base, fontFamily: fonts.regular, lineHeight: 21 },
  counts: { flexDirection: 'row', gap: space.lg, marginTop: space.sm },
  count: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  countText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium },
  channel: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: space.sm, backgroundColor: colors.base, borderRadius: radius.md, padding: space.sm, alignSelf: 'flex-start' },
  actions: { marginTop: 'auto' },
}));
