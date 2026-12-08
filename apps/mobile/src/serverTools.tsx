import { Permission, type AutoModRulesResponse, type ServerDetail, type ServerSticker, type SoundboardSound, type WebhooksResponse } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { Alert } from './dialog';
import { api, errorText, queryClient } from './api';
import { EmojiPicker } from './components/ComposerExtras';
import { SettingsScreen } from './components/SettingsList';
import { Button, EmptyState, ErrorText, Icon } from './components/ui';
import i18next, { upper } from './i18n';
import { SettingsGate } from './serverSettings';
import { canAny } from './servers';
import { font, fonts, makeStyles, radius, space, useColors } from './theme';

// Same keys as the web client.
export const stickerKey = (serverId: string) => ['stickers', serverId];
export const soundKey = (serverId: string) => ['sounds', serverId];
export const emojiKey = (serverId: string) => ['emojis', serverId];
export const automodKey = (serverId: string) => ['automod', serverId];

export function useAutoModRules(serverId: string) {
  return useQuery({
    queryKey: automodKey(serverId),
    queryFn: async () => (await api<AutoModRulesResponse>(`/api/servers/${serverId}/automod/rules`)).rules,
  });
}

export function useStickers(serverId: string) {
  return useQuery({
    queryKey: stickerKey(serverId),
    queryFn: async () => (await api<{ stickers: ServerSticker[] }>(`/api/servers/${serverId}/stickers`)).stickers,
  });
}

export function useSounds(serverId: string) {
  return useQuery({
    queryKey: soundKey(serverId),
    queryFn: async () => (await api<{ sounds: SoundboardSound[] }>(`/api/servers/${serverId}/soundboard`)).sounds,
  });
}

// The server's key prefixes every list, so one invalidation refreshes the server-wide and per-channel lists.
export const webhookKeys = {
  server: (serverId: string) => ['webhooks', serverId],
  list: (serverId: string, channelId: string | undefined) => ['webhooks', serverId, channelId ?? 'all'],
};

export function useWebhooks(serverId: string, channelId?: string) {
  return useQuery({
    queryKey: webhookKeys.list(serverId, channelId),
    queryFn: async () =>
      (await api<WebhooksResponse>(channelId ? `/api/channels/${channelId}/webhooks` : `/api/servers/${serverId}/webhooks`)).webhooks,
  });
}

export function updateList<T extends { id: string }>(key: string[], update: (list: T[]) => T[]) {
  queryClient.setQueryData<T[]>(key, (list) => list && update(list));
}

export const upsertIn = <T extends { id: string }>(list: T[], item: T) =>
  list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item];

export const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

// Text channels whose webhooks the viewer manages (web: webhookChannels).
export const webhookChannels = (server: ServerDetail) =>
  server.channels.filter((c) => c.type === 'TEXT' && canAny(c.permissions, Permission.MANAGE_WEBHOOKS | Permission.ADMINISTRATOR));

// Asks before a destructive action; `run` reports its own failure.
export function confirmAction(title: string, message: string, label: string, run: () => void) {
  Alert.alert(title, message, [
    { text: i18next.t('actions.cancel'), style: 'cancel' },
    { text: label, style: 'destructive', onPress: run },
  ]);
}

// Runs a request and shows its failure in an alert titled after the action.
export async function attempt(title: string, request: () => Promise<unknown>) {
  try {
    await request();
    return true;
  } catch (err) {
    Alert.alert(title, errorText(err));
    return false;
  }
}

// A page outside the settings sections' own gates: the server once loaded and `allowed`.
export function ToolGate({ title, allowed, children }: { title: string; allowed: (server: ServerDetail) => boolean; children: (server: ServerDetail) => ReactNode }) {
  const { t } = useTranslation();
  return (
    <SettingsGate section="hub" title={title}>
      {(server) =>
        allowed(server) ? (
          children(server)
        ) : (
          <SettingsScreen title={title} subtitle={server.name}>
            <EmptyState title={t('serverSettings.noAccess')} />
          </SettingsScreen>
        )
      }
    </SettingsGate>
  );
}

export function QueryError({ error, onRetry }: { error: Error; onRetry: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View style={styles.queryError}>
      <ErrorText>{error.message}</ErrorText>
      <Button title={t('actions.retry')} variant="secondary" onPress={onRetry} />
    </View>
  );
}

export function Hint({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return <Text style={styles.hint}>{children}</Text>;
}

// The dashed square an image is picked into, showing the picked image once there is one.
export function UploadTile({ uri, size, label, invalid, onPress }: { uri: string | null; size: number; label: string; invalid?: boolean; onPress: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.tile,
        { width: size, height: size },
        invalid && { borderColor: colors.danger },
        pressed && { backgroundColor: colors.hover },
      ]}
    >
      {uri ? (
        <Image source={{ uri }} resizeMode="contain" style={{ width: size - space.md, height: size - space.md }} />
      ) : (
        <Icon name="upload" size={size > 80 ? 28 : 22} color={colors.faint} />
      )}
    </Pressable>
  );
}

// Shows the chosen unicode emoji and opens the picker; server emojis cannot stand for a sticker or a sound.
export function EmojiField({
  label,
  value,
  placeholder,
  error,
  onChange,
  onClear,
}: {
  label: string;
  value: string | null;
  placeholder: string;
  error?: string | undefined;
  onChange: (emoji: string) => void;
  // Offered once there is a value, for fields where the emoji is optional.
  onClear?: { label: string; run: () => void } | undefined;
}) {
  const colors = useColors();
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.label}>{upper(label)}</Text>
      <View style={styles.emojiRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label}: ${value ?? placeholder}`}
          onPress={() => setOpen(true)}
          style={({ pressed }) => [styles.emojiButton, error !== undefined && { borderColor: colors.danger }, pressed && { backgroundColor: colors.hover }]}
        >
          {value ? <Text style={styles.emojiValue}>{value}</Text> : <Text style={styles.placeholder}>{placeholder}</Text>}
          <Icon name="chevronDown" size={16} color={colors.faint} />
        </Pressable>
        {value && onClear && (
          <Pressable accessibilityRole="button" accessibilityLabel={onClear.label} onPress={onClear.run} style={styles.clear}>
            <Icon name="close" size={18} color={colors.muted} />
          </Pressable>
        )}
      </View>
      {error !== undefined && <ErrorText>{error}</ErrorText>}
      <EmojiPicker
        visible={open}
        onClose={() => setOpen(false)}
        serverEmojis={[]}
        onPick={(emoji) => {
          setOpen(false);
          onChange(emoji);
        }}
      />
    </View>
  );
}

// Field's `style` replaces its input style, so a multiline field restates it.
export const useMultilineStyle = makeStyles((colors) => ({
  minHeight: 112,
  textAlignVertical: 'top',
  paddingTop: space.md,
  paddingHorizontal: space.md,
  backgroundColor: colors.field,
  borderColor: colors.border,
  borderWidth: 1,
  borderRadius: radius.lg,
  color: colors.text,
  fontSize: font.base,
  fontFamily: fonts.regular,
}) as const);

const useStyles = makeStyles((colors) => StyleSheet.create({
  queryError: { alignItems: 'center', gap: space.md, paddingVertical: space.xl },
  hint: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
  tile: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.lg,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.fieldBorder,
    backgroundColor: colors.field,
  },
  label: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  emojiRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  emojiButton: {
    flex: 1,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.field,
  },
  emojiValue: { fontSize: 22, color: colors.text },
  placeholder: { color: colors.faint, fontSize: font.base, fontFamily: fonts.regular },
  clear: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: radius.lg, backgroundColor: colors.raised },
}));
