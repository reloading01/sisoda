import { createInviteSchema, displayNameOf, isTextChannelType, type Invite, type InviteResponse } from '@sisoda/shared';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { api, errorText } from '../api';
import { apiUrl } from '../config';
import { useMembers, useServer } from '../servers';
import { useRelationships } from '../social';
import { font, fonts, makeStyles, radius, space, useColors } from '../theme';
import { Avatar, Button, copyText, ErrorText, Icon, ServerIcon, Sheet, SheetHeader, shareText } from './ui';

export const inviteLink = (code: string) => `${apiUrl}/invite/${code}`;

// The web's InviteDialog choices.
export const inviteDurations = [
  { key: '30m', minutes: 30 },
  { key: '1h', minutes: 60 },
  { key: '6h', minutes: 6 * 60 },
  { key: '12h', minutes: 12 * 60 },
  { key: '1d', minutes: 24 * 60 },
  { key: '7d', minutes: 7 * 24 * 60 },
  { key: 'forever', minutes: null },
] as const;
export const inviteMaxUses = [null, 1, 5, 10, 25, 50, 100] as const;
const defaultDuration = inviteDurations.findIndex((d) => d.key === '7d');

export function Chip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      style={[styles.chip, selected && styles.chipSelected]}
    >
      <Text style={[styles.chipText, selected && { color: colors.accentFg }]}>{label}</Text>
    </Pressable>
  );
}

interface OpenInvite {
  serverId: string;
  // The text or voice channel the link opens after joining.
  channelId?: string | undefined;
}

let open: OpenInvite | null = null;
const listeners = new Set<() => void>();

export function openInviteSheet(invite: OpenInvite | null) {
  open = invite;
  for (const listener of listeners) listener();
}

function useOpenInvite() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => open,
  );
}

// Mounted once in the signed-in layout; menus open it with openInviteSheet.
export function InviteSheetHost() {
  const invite = useOpenInvite();
  if (!invite) return null;
  return <InviteSheet key={`${invite.serverId}:${invite.channelId ?? ''}`} {...invite} onClose={() => openInviteSheet(null)} />;
}

// Friends get the link in their DM from the sender; the 7-day link below is made as the sheet opens.
function InviteSheet({ serverId, channelId, onClose }: OpenInvite & { onClose: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const server = useServer(serverId).data;
  const members = useMembers(serverId).data;
  const friends = useRelationships();
  const [query, setQuery] = useState('');
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState(false);
  const [duration, setDuration] = useState(defaultDuration);
  const [maxUses, setMaxUses] = useState(0);
  const [invite, setInvite] = useState<{ link: Invite; duration: number } | null>(null);
  const [copied, setCopied] = useState(false);

  const create = useMutation({
    mutationFn: async (choice: { duration: number; maxUses: number }) => {
      const body = createInviteSchema.parse({
        maxUses: inviteMaxUses[choice.maxUses] ?? null,
        expiresInMinutes: inviteDurations[choice.duration]!.minutes,
        ...(channelId && { channelId }),
      });
      return { link: (await api<InviteResponse>(`/api/servers/${serverId}/invites`, { method: 'POST', body })).invite, duration: choice.duration };
    },
    onSuccess: (result) => {
      setInvite(result);
      setEditing(false);
      setCopied(false);
    },
  });
  const send = useMutation({
    mutationFn: (userId: string) => api<void>(`/api/servers/${serverId}/invites/send`, { method: 'POST', body: { userId, channelId } }),
    onSuccess: (_, userId) => setSent((ids) => new Set(ids).add(userId)),
  });

  const { mutate } = create;
  useEffect(() => mutate({ duration: defaultDuration, maxUses: 0 }), [mutate]);

  const channel = channelId ? server?.channels.find((c) => c.id === channelId) : undefined;
  const memberIds = new Set(members?.map((m) => m.user.id));
  const q = query.trim().toLocaleLowerCase(i18n.language);
  const all = (friends.data ?? [])
    .filter((r) => r.type === 'FRIEND')
    .sort((a, b) => displayNameOf(a.user).localeCompare(displayNameOf(b.user), i18n.language));
  const matches = all.filter((r) => !q || [r.user.username, displayNameOf(r.user)].some((n) => n.toLocaleLowerCase(i18n.language).includes(q)));
  const url = invite ? inviteLink(invite.link.code) : null;
  const shown = invite ? inviteDurations[invite.duration]! : null;

  return (
    <Sheet visible onClose={onClose}>
      <SheetHeader
        leading={server ? <ServerIcon server={server} size={36} /> : undefined}
        title={t('inviteSheet.title', { name: server?.name ?? '' })}
        subtitle={channel ? t('inviteSheet.landsIn', { channel: isTextChannelType(channel.type) ? `#${channel.name}` : channel.name }) : undefined}
      />
      {all.length > 0 && (
        <View style={styles.search}>
          <Icon name="search" size={18} color={colors.faint} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={t('inviteSheet.search')}
            placeholderTextColor={colors.faint}
            selectionColor={colors.accent}
            cursorColor={colors.accent}
            accessibilityLabel={t('inviteSheet.search')}
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.searchInput}
          />
        </View>
      )}
      <ScrollView showsVerticalScrollIndicator={false} style={styles.list} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.listContent}>
        {friends.data && matches.length === 0 && <Text style={styles.empty}>{all.length === 0 ? t('inviteSheet.noFriends') : t('inviteSheet.noMatch')}</Text>}
        {matches.map(({ user }) => {
          const inServer = !channelId && memberIds.has(user.id);
          const done = sent.has(user.id);
          const busy = send.isPending && send.variables === user.id;
          const name = displayNameOf(user);
          return (
            <View key={user.id} style={styles.row}>
              <Avatar user={user} size={36} ring={colors.surface} />
              <View style={styles.names}>
                <Text numberOfLines={1} style={styles.name}>
                  {name}
                </Text>
                {name !== user.username && (
                  <Text numberOfLines={1} style={styles.username}>
                    {user.username}
                  </Text>
                )}
              </View>
              {inServer || done ? (
                <Text style={styles.state}>{inServer ? t('inviteSheet.member') : t('inviteSheet.sent')}</Text>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${t('inviteSheet.send')}: ${name}`}
                  accessibilityState={{ busy, disabled: busy }}
                  disabled={busy}
                  onPress={() => send.mutate(user.id)}
                  style={({ pressed }) => [styles.send, pressed && { backgroundColor: colors.hover }, busy && { opacity: 0.6 }]}
                >
                  <Text style={styles.sendText}>{t('inviteSheet.send')}</Text>
                </Pressable>
              )}
            </View>
          );
        })}
      </ScrollView>
      {(friends.error || send.error) && (
        <View style={styles.padded}>
          <ErrorText>{errorText(friends.error ?? send.error)}</ErrorText>
        </View>
      )}
      <View style={styles.linkSection}>
        <Text style={styles.label}>{t('inviteSheet.orLink')}</Text>
        {editing ? (
          <>
            <Text style={styles.subLabel}>{t('serverSettings.invite.validity')}</Text>
            <View accessibilityRole="radiogroup" style={styles.chips}>
              {inviteDurations.map((d, i) => (
                <Chip key={d.key} label={t(`serverSettings.durations.${d.key}`)} selected={duration === i} onPress={() => setDuration(i)} />
              ))}
            </View>
            <Text style={styles.subLabel}>{t('serverSettings.invite.maxUses')}</Text>
            <View accessibilityRole="radiogroup" style={styles.chips}>
              {inviteMaxUses.map((n, i) => (
                <Chip key={n ?? 'none'} label={n === null ? t('serverSettings.invite.unlimited') : String(n)} selected={maxUses === i} onPress={() => setMaxUses(i)} />
              ))}
            </View>
            <View style={styles.buttons}>
              <View style={{ flex: 1 }}>
                <Button title={t('actions.cancel')} variant="secondary" onPress={() => setEditing(false)} />
              </View>
              <View style={{ flex: 1 }}>
                <Button title={t('inviteSheet.newLink')} busy={create.isPending} onPress={() => create.mutate({ duration, maxUses })} />
              </View>
            </View>
          </>
        ) : (
          <>
            <View style={styles.linkRow}>
              <Text numberOfLines={1} ellipsizeMode="middle" style={styles.link}>
                {url ?? (create.isPending ? t('inviteSheet.creating') : '')}
              </Text>
              <Pressable
                accessibilityRole="button"
                disabled={!url}
                onPress={() => {
                  if (!url) return;
                  void copyText(url);
                  setCopied(true);
                }}
                style={({ pressed }) => [styles.copy, copied && styles.copied, pressed && { opacity: 0.8 }, !url && { opacity: 0.5 }]}
              >
                <Text style={[styles.copyText, copied && { color: colors.accentFg }]}>{copied ? t('inviteSheet.copied') : t('serverSettings.copy')}</Text>
              </Pressable>
            </View>
            {shown && (
              <Text style={styles.hint}>
                {shown.minutes === null
                  ? t('serverSettings.inviteCreate.neverExpires')
                  : t('serverSettings.inviteCreate.expiresIn', { duration: t(`serverSettings.durations.${shown.key}`) })}
              </Text>
            )}
            <View style={styles.buttons}>
              <View style={{ flex: 1 }}>
                <Button
                  title={t('inviteSheet.edit')}
                  variant="secondary"
                  onPress={() => {
                    if (invite) setDuration(invite.duration);
                    setEditing(true);
                  }}
                />
              </View>
              <View style={{ flex: 1 }}>
                <Button title={t('serverSettings.share')} disabled={!url} onPress={() => url && void shareText(url)} />
              </View>
            </View>
          </>
        )}
        {create.error && <ErrorText>{errorText(create.error)}</ErrorText>}
      </View>
    </Sheet>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: space.lg,
    marginBottom: space.sm,
    minHeight: 44,
    paddingHorizontal: space.md + 2,
    borderRadius: radius.pill,
    backgroundColor: colors.base,
  },
  searchInput: { flex: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.regular, paddingVertical: space.sm },
  list: { maxHeight: 260 },
  listContent: { paddingHorizontal: space.sm },
  empty: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, paddingHorizontal: space.md, paddingVertical: space.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56, paddingHorizontal: space.sm },
  names: { flex: 1, minWidth: 0 },
  name: { color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
  username: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular },
  state: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium, paddingHorizontal: space.md },
  send: { minHeight: 34, justifyContent: 'center', paddingHorizontal: space.md + 2, borderRadius: radius.pill, backgroundColor: colors.raised },
  sendText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
  padded: { paddingHorizontal: space.lg },
  linkSection: {
    gap: space.sm,
    marginTop: space.sm,
    paddingTop: space.md,
    paddingHorizontal: space.lg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  label: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.semibold },
  subLabel: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.medium },
  linkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: 48,
    paddingLeft: space.md,
    paddingRight: 6,
    borderRadius: radius.xl,
    backgroundColor: colors.base,
  },
  link: { flex: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.mono },
  copy: { minHeight: 36, justifyContent: 'center', paddingHorizontal: space.md + 2, borderRadius: radius.pill, backgroundColor: colors.raised },
  copied: { backgroundColor: colors.success },
  copyText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
  hint: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
  buttons: { flexDirection: 'row', gap: space.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: { minHeight: 36, justifyContent: 'center', paddingHorizontal: space.md, borderRadius: radius.pill, backgroundColor: colors.raised },
  chipSelected: { backgroundColor: colors.accent },
  chipText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
}));
