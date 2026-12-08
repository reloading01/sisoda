import { isTextChannelType, type InvitePreviewResponse } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, StyleSheet, Text, View } from 'react-native';
import { ApiError, api, errorText } from '../api';
import { inviteChannelId, joinInvite, openServer } from '../app/(app)/invite/[code]';
import { absoluteUrl, apiUrl } from '../config';
import { font, fonts, makeStyles, radius, space } from '../theme';
import { Button, ErrorText, ServerIcon } from './ui';

const maxCards = 3;
const inviteHosts = new Set([new URL(apiUrl).host, 'sisoda.app']);

// Invite links to Sisoda, in order and without repeats; code is shown literally, so it's skipped.
function inviteCodes(content: string) {
  const text = content.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  const codes: string[] = [];
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    let url: URL;
    try {
      url = new URL(match[0]);
    } catch {
      continue;
    }
    const code = inviteHosts.has(url.host) ? /^\/(?:invite|davet)\/([\w-]{1,64})\/?$/.exec(url.pathname)?.[1]?.toLowerCase() : undefined;
    if (!code || codes.includes(code)) continue;
    codes.push(code);
    if (codes.length === maxCards) break;
  }
  return codes;
}

function InviteCard({ code }: { code: string }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const invite = useQuery({
    queryKey: ['invite', code],
    queryFn: async () => (await api<InvitePreviewResponse>(`/api/invites/${encodeURIComponent(code)}`)).invite,
    // Lookups are rate limited per IP; a channel full of the same links shouldn't refetch them.
    staleTime: 5 * 60_000,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invalid = invite.error instanceof ApiError && [400, 404].includes(invite.error.status);
  const data = invite.data;
  const server = data?.server;

  const run = (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    action()
      .catch((err: unknown) => setError(errorText(err)))
      .finally(() => setBusy(false));
  };

  return (
    <View style={styles.card} accessibilityLabel={server ? t('chatExtras.invite.label', { name: server.name }) : t('chatExtras.invite.title')}>
      {server?.bannerUrl && <Image source={{ uri: absoluteUrl(server.bannerUrl) }} style={styles.banner} />}
      <View style={styles.body}>
        <Text style={styles.kicker}>{t('chatExtras.invite.title')}</Text>
        {invite.isPending && <Text style={styles.muted}>{t('chatExtras.invite.loading')}</Text>}
        {invalid && <Text style={styles.muted}>{t('chatExtras.invite.invalid')}</Text>}
        {invite.isError && !invalid && <ErrorText>{errorText(invite.error)}</ErrorText>}
        {data && server && (
          <>
            <View style={styles.row}>
              <ServerIcon server={server} size={44} />
              <View style={styles.text}>
                <Text numberOfLines={1} style={styles.name}>
                  {server.name}
                </Text>
                <View style={styles.counts}>
                  <View style={styles.dot} />
                  <Text numberOfLines={1} style={styles.muted}>
                    {t('chatExtras.invite.counts', { online: server.onlineCount, count: server.memberCount })}
                  </Text>
                </View>
                {data.channel && (
                  <Text numberOfLines={1} style={styles.muted}>
                    {t('chatExtras.invite.channel', { name: isTextChannelType(data.channel.type) ? `#${data.channel.name}` : data.channel.name })}
                  </Text>
                )}
              </View>
            </View>
            {server.description && (
              <Text numberOfLines={2} style={styles.muted}>
                {server.description}
              </Text>
            )}
            {data.alreadyMember ? (
              <Button
                title={t('chatExtras.invite.goToServer')}
                variant="secondary"
                busy={busy}
                onPress={() => run(() => openServer(server.id, inviteChannelId(data)))}
              />
            ) : (
              <Button title={t('chatExtras.invite.join')} busy={busy} onPress={() => run(() => joinInvite(code, data))} />
            )}
          </>
        )}
        {error && <ErrorText>{error}</ErrorText>}
      </View>
    </View>
  );
}

export function InviteCards({ content }: { content: string }) {
  const styles = useStyles();
  const codes = inviteCodes(content);
  if (codes.length === 0) return null;
  return (
    <View style={styles.list}>
      {codes.map((code) => (
        <InviteCard key={code} code={code} />
      ))}
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  list: { marginTop: 6, gap: space.sm },
  card: { maxWidth: 340, backgroundColor: colors.surface, borderRadius: radius.xl, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' },
  banner: { height: 64, backgroundColor: colors.raised },
  body: { padding: space.md, gap: space.sm },
  kicker: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.semibold },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  text: { flex: 1, minWidth: 0, gap: 2 },
  name: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  counts: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.success },
  muted: { flexShrink: 1, color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
}));
