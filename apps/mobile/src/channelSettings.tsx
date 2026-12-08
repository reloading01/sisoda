import type { Category, ChannelType, ServerDetail } from '@sisoda/shared';
import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { errorText, queryClient } from './api';
import { SettingsScreen } from './components/SettingsList';
import { Button, EmptyState, ErrorText, Field, Icon, type IconName, ListSkeleton, Sheet, SheetGroup, SheetHeader, SheetItem, SheetScroll } from './components/ui';
import { byPosition, serverKeys } from './servers';
import { font, fonts, makeStyles, radius, space, useColors } from './theme';

export const channelTypes: ChannelType[] = ['TEXT', 'ANNOUNCEMENT', 'VOICE', 'STAGE', 'FORUM', 'MEDIA', 'BOARD'];

export const refreshServer = (serverId: string) => queryClient.invalidateQueries({ queryKey: serverKeys.detail(serverId) });

export const userLimitOf = (value: string) => (value.trim() ? Number(value) : 0);

// What a channel or category screen shows until its server is loaded, or when the target is gone or off limits.
export function ScopeFallback({ title, server, gone }: { title: string; server: UseQueryResult<ServerDetail>; gone: string }) {
  const { t } = useTranslation();
  return (
    <SettingsScreen title={title}>
      {server.isError ? (
        <EmptyState
          title={t('channelSettings.loadFailed')}
          text={errorText(server.error)}
          action={<Button title={t('actions.retry')} variant="secondary" onPress={() => void server.refetch()} />}
        />
      ) : server.data ? (
        <EmptyState title={gone} />
      ) : (
        <ListSkeleton rows={6} />
      )}
    </SettingsScreen>
  );
}

// On a stage the limit counts speakers; listeners have their own, server-wide cap.
export function UserLimitField({ stage, value, onChange, error }: { stage: boolean; value: string; onChange: (value: string) => void; error?: string | undefined }) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View style={{ gap: space.xs }}>
      <Field
        label={t(stage ? 'channelSettings.speakerLimit' : 'channelSettings.userLimit')}
        value={value}
        onChangeText={onChange}
        keyboardType="number-pad"
        maxLength={2}
        error={error}
      />
      <Text style={styles.hint}>{t('channelSettings.userLimitHint')}</Text>
    </View>
  );
}

export function CategorySheet({
  visible,
  categories,
  value,
  onPick,
  onClose,
}: {
  visible: boolean;
  categories: Category[];
  value: string | null;
  onPick: (categoryId: string | null) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const choices = [{ id: null, name: t('channelSettings.uncategorized') }, ...[...categories].sort(byPosition)];
  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetHeader title={t('channelSettings.category')} />
      <SheetScroll>
        <SheetGroup>
          {choices.map((category) => (
            <SheetItem
              key={category.id ?? 'none'}
              icon="folder"
              label={category.name}
              selected={value === category.id}
              onPress={() => {
                onClose();
                onPick(category.id);
              }}
            />
          ))}
        </SheetGroup>
      </SheetScroll>
    </Sheet>
  );
}

// A row of an arranging list (channel order, server rail): tap to pick it up, picked rows wear the accent outline.
export function PickRow({
  leading,
  label,
  hint,
  selected,
  indent,
  disabled,
  onPress,
}: {
  leading: ReactNode;
  label: string;
  hint?: string | undefined;
  selected: boolean;
  indent?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.pickRow,
        indent && styles.indent,
        pressed && { backgroundColor: colors.hover },
        selected && styles.picked,
        disabled && { opacity: 0.5 },
      ]}
    >
      {leading}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={styles.pickLabel}>
          {label}
        </Text>
        {hint && (
          <Text numberOfLines={1} style={styles.pickHint}>
            {hint}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

// Pinned under a list: tools for the picked row, the unsaved-changes prompt, or both.
export function BottomBar({ children }: { children: ReactNode }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  return <View style={[styles.bar, { paddingBottom: insets.bottom + space.sm }]}>{children}</View>;
}

export function BarActions({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return <View style={styles.actions}>{children}</View>;
}

export function BarAction({ icon, label, onPress, disabled }: { icon: IconName; label: string; onPress: () => void; disabled?: boolean }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.action, pressed && { backgroundColor: colors.hover }, disabled && { opacity: 0.4 }]}
    >
      <Icon name={icon} size={20} color={colors.text} />
      <Text numberOfLines={1} style={styles.actionText}>
        {label}
      </Text>
    </Pressable>
  );
}

// Same shape as the server settings' save bar, inside a BottomBar that may also hold tools.
export function UnsavedChanges({ error, busy, onReset, onSave }: { error: string | null; busy: boolean; onReset: () => void; onSave: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View accessibilityLiveRegion="polite" style={{ gap: space.sm }}>
      {error && <ErrorText>{error}</ErrorText>}
      <View style={styles.unsavedRow}>
        <Text numberOfLines={2} style={styles.unsaved}>
          {t('channelSettings.overwrites.unsaved')}
        </Text>
        <Button title={t('channelSettings.overwrites.reset')} variant="secondary" disabled={busy} onPress={onReset} />
        <Button title={t('actions.save')} busy={busy} onPress={onSave} />
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  hint: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
  pickRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    minHeight: 52,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderWidth: 1.5,
    borderColor: 'transparent',
    borderRadius: radius.lg,
  },
  indent: { paddingLeft: space.xl + space.lg },
  picked: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  pickLabel: { color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
  pickHint: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  bar: {
    backgroundColor: colors.sunken,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
    gap: space.sm,
  },
  actions: { flexDirection: 'row', gap: space.sm },
  action: {
    flex: 1,
    minHeight: 56,
    minWidth: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    paddingHorizontal: space.xs,
    borderRadius: radius.lg,
    backgroundColor: colors.raised,
  },
  actionText: { color: colors.text, fontSize: font.xs, fontFamily: fonts.medium },
  unsavedRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  unsaved: { flex: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
}));
