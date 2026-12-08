import {
  displayNameOf,
  Permission,
  type BotServersResponse,
  type OAuthApproveResponse,
  type OAuthAuthorizeInfo,
  type OAuthScope,
  type PermissionName,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, ApiError, errorText, useCurrentUser } from '../../../api';
import { ScreenHeader } from '../../../components/ScreenHeader';
import { Option, Section } from '../../../components/SettingsList';
import { Avatar, Button, EmptyState, ErrorText, Icon, ListSkeleton, openWeb, ServerIcon, TextLink } from '../../../components/ui';
import { openServer } from '../invite/[code]';
import { permissionGroups } from '../../../permissions';
import { font, fonts, makeStyles, space, useColors } from '../../../theme';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const grantScopes = ['identify', 'email', 'servers'] as const satisfies OAuthScope[];

function requestedBits(raw: string | undefined) {
  if (raw === undefined || raw === '') return 0n;
  return /^\d{1,20}$/.test(raw) ? BigInt(raw) : null;
}

// sisoda.app/oauth2/authorize opened on the phone: add a bot to a server (bot scope), or let an app read the
// account and go back to its redirect_uri in the browser, as on the web's consent page.
export default function AuthorizeScreen() {
  const styles = useStyles();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const raw = useLocalSearchParams<Record<string, string>>();
  const query = Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
  const params = new URLSearchParams(query).toString();
  const botId = query.client_id ?? '';
  const permissions = requestedBits(query.permissions);
  const validLink = uuid.test(botId) && permissions !== null;
  const [serverId, setServerId] = useState(query.server_id ?? '');
  const [addedTo, setAddedTo] = useState<{ id: string; name: string } | null>(null);
  const info = useQuery({
    queryKey: ['oauth2', params],
    queryFn: () => api<OAuthAuthorizeInfo>(`/api/oauth2/authorize?${params}`),
    enabled: validLink,
    retry: false,
  });
  const install = !!info.data?.scopes.includes('bot');
  const servers = useQuery({
    queryKey: ['bots', botId, 'servers'],
    queryFn: async () => (await api<BotServersResponse>(`/api/bots/${botId}/servers`)).servers,
    enabled: install,
  });
  const authorize = useMutation({
    mutationFn: () => api<OAuthApproveResponse>('/api/oauth2/authorize', { method: 'POST', body: { ...query, ...(install && { server_id: serverId }) } }),
    onSuccess: ({ location }) => {
      if (location) {
        void openWeb(location);
        router.back();
      } else setAddedTo({ id: serverId, name: servers.data?.find((s) => s.server.id === serverId)?.server.name ?? '' });
    },
  });
  const cancel = () => {
    const redirect = info.data?.redirectUri;
    if (redirect) {
      const url = new URL(redirect);
      url.searchParams.set('error', 'access_denied');
      if (query.state !== undefined) url.searchParams.set('state', query.state);
      void openWeb(url.toString());
    }
    router.back();
  };

  const requested: PermissionName[] = permissionGroups.flatMap((g) => g.names).filter((name) => permissions !== null && (permissions & Permission[name]) !== 0n);
  const choices = servers.data?.filter((s) => !s.added) ?? [];
  const missing = !validLink || (info.error instanceof ApiError && info.error.status === 404);
  const app = info.data?.application;
  const granted = grantScopes.filter((scope) => info.data?.scopes.includes(scope));
  const check = (label: string) => (
    <View key={label} style={styles.check}>
      <Icon name="check" size={16} color={colors.success} />
      <Text style={styles.checkText}>{label}</Text>
    </View>
  );

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('oauth.title')} close />
      {missing ? (
        <EmptyState title={t('oauth.invalid')} />
      ) : info.isPending ? (
        <ListSkeleton avatar rows={3} />
      ) : info.isError || !app || !info.data ? (
        <ErrorText>{errorText(info.error)}</ErrorText>
      ) : (
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + space.lg }]}>
          <View style={styles.head}>
            <Avatar user={app.user} size={72} />
            <Text style={styles.title}>
              {install ? t('oauth.installTitle', { bot: app.user.username }) : t('oauth.accessTitle', { app: app.user.username })}
            </Text>
            {app.about && <Text style={styles.muted}>{app.about}</Text>}
            <Text style={styles.muted}>{t('oauth.signedInAs', { name: displayNameOf(me) })}</Text>
          </View>
          {addedTo ? (
            <>
              <Text style={styles.done}>{t('oauth.done', { bot: app.user.username, server: addedTo.name })}</Text>
              <Button title={t('oauth.goToServer')} onPress={() => void openServer(addedTo.id, null)} />
            </>
          ) : (
            <>
              {info.data.alreadyAuthorized && <Text style={styles.muted}>{t('oauth.already')}</Text>}
              {granted.length > 0 && (
                <Section title={t('oauth.access', { app: app.user.username })}>
                  <View style={styles.checks}>{granted.map((scope) => check(t(`oauth.scope.${scope}`)))}</View>
                </Section>
              )}
              {install && (
                <>
                  <Section title={t('oauth.server')} radio>
                    {servers.isPending && <ListSkeleton rows={2} />}
                    {servers.isSuccess && choices.length === 0 && <Text style={[styles.muted, styles.pad]}>{t('oauth.noServers')}</Text>}
                    {choices.map(({ server }) => (
                      <Option
                        key={server.id}
                        leading={<ServerIcon server={server} size={28} />}
                        label={server.name}
                        selected={serverId === server.id}
                        onPress={() => setServerId(server.id)}
                      />
                    ))}
                  </Section>
                  <Section title={t('oauth.permissions')} hint={requested.length > 0 ? t('oauth.roleNote', { name: app.user.username }) : undefined}>
                    <View style={styles.checks}>
                      {requested.length === 0 ? (
                        <Text style={styles.muted}>{t('oauth.noPermissions')}</Text>
                      ) : (
                        requested.map((name) => check(t(`permissions.${name}.label`)))
                      )}
                    </View>
                  </Section>
                  {info.data.privilegedIntents.length > 0 && (
                    <Section title={t('oauth.intents')}>
                      <View style={styles.checks}>{info.data.privilegedIntents.map((name) => check(t(`oauth.intentNames.${name}`)))}</View>
                    </Section>
                  )}
                </>
              )}
              {(app.termsUrl || app.privacyUrl) && (
                <View style={styles.links}>
                  {app.termsUrl && <TextLink onPress={() => void openWeb(app.termsUrl!)}>{t('oauth.terms')}</TextLink>}
                  {app.privacyUrl && <TextLink onPress={() => void openWeb(app.privacyUrl!)}>{t('oauth.privacy')}</TextLink>}
                </View>
              )}
              {(servers.error ?? authorize.error) && <ErrorText>{errorText(servers.error ?? authorize.error)}</ErrorText>}
              <Button title={t('oauth.submit')} busy={authorize.isPending} disabled={install && !serverId} onPress={() => authorize.mutate()} />
              <Button title={t('actions.cancel')} variant="secondary" onPress={cancel} />
            </>
          )}
        </ScrollView>
      )}
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  content: { padding: space.lg, gap: space.lg },
  head: { alignItems: 'center', gap: space.sm },
  title: { color: colors.text, fontSize: font.xl, fontFamily: fonts.bold, textAlign: 'center' },
  muted: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, textAlign: 'center' },
  done: { color: colors.text, fontSize: font.base, fontFamily: fonts.medium, textAlign: 'center' },
  pad: { padding: space.lg },
  checks: { paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.sm },
  check: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  checkText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.regular, flexShrink: 1 },
  links: { flexDirection: 'row', justifyContent: 'center', gap: space.lg },
}));
