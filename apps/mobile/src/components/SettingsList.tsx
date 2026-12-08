import { Children, Fragment, isValidElement, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { upper } from '../i18n';
import { font, fonts, makeStyles, radius, space, useColors } from '../theme';
import { ScreenHeader } from './ScreenHeader';
import { Icon, type IconName } from './ui';

// A pushed settings page: header, then grouped sections that scroll clear of the keyboard.
export function SettingsScreen({
  title,
  subtitle,
  actions,
  close,
  children,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  close?: boolean;
  children: ReactNode;
}) {
  const settingsStyles = useSettingsStyles();
  const insets = useSafeAreaInsets();
  return (
    <View style={[settingsStyles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={title} subtitle={subtitle} actions={actions} close={close} />
      <KeyboardAwareScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        bottomOffset={space.lg}
        contentContainerStyle={[settingsStyles.content, { paddingBottom: insets.bottom + space.xl }]}
      >
        {children}
      </KeyboardAwareScrollView>
    </View>
  );
}

export function Section({ title, hint, children, radio }: { title?: string; hint?: string; children: ReactNode; radio?: boolean }) {
  const settingsStyles = useSettingsStyles();
  return (
    <View style={{ gap: space.sm }}>
      {title && <Text style={settingsStyles.section}>{upper(title)}</Text>}
      <View accessibilityRole={radio ? 'radiogroup' : undefined} style={settingsStyles.group}>
        {Children.toArray(children).map((row, i) => {
          const props = isValidElement<{ icon?: unknown; leading?: unknown }>(row) ? row.props : {};
          return (
            <Fragment key={isValidElement(row) && row.key !== null ? row.key : i}>
              {i > 0 && <View style={[settingsStyles.divider, (props.icon || props.leading) ? settingsStyles.dividerInset : null]} />}
              {row}
            </Fragment>
          );
        })}
      </View>
      {hint && <Text style={settingsStyles.sectionHint}>{hint}</Text>}
    </View>
  );
}

export function Option({ label, hint, selected, onPress, leading }: { label: string; hint?: string; selected: boolean; onPress: () => void; leading?: ReactNode }) {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      style={({ pressed }) => [settingsStyles.row, pressed && { backgroundColor: colors.hover }]}
    >
      {leading}
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[settingsStyles.rowText, selected && { fontFamily: fonts.semibold }]}>{label}</Text>
        {hint && <Text style={settingsStyles.rowSub}>{hint}</Text>}
      </View>
      {selected && <Icon name="check" size={18} color={colors.accent} />}
    </Pressable>
  );
}

export function LinkRow({
  icon,
  leading,
  label,
  hint,
  value,
  trailing,
  onPress,
  danger,
}: {
  icon?: IconName;
  // Drawn in place of the icon, e.g. an avatar or a role color.
  leading?: ReactNode;
  label: string;
  // A second line under the label.
  hint?: string | null | undefined;
  // Shown on the right, before the chevron.
  value?: string | undefined;
  trailing?: ReactNode;
  onPress: () => void;
  danger?: boolean;
}) {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [settingsStyles.row, pressed && { backgroundColor: colors.hover }]}>
      {leading ?? (icon && <Icon name={icon} size={20} color={danger ? colors.danger : colors.muted} />)}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={[settingsStyles.rowText, danger && { color: colors.danger }]}>
          {label}
        </Text>
        {hint && (
          <Text numberOfLines={2} style={settingsStyles.rowSub}>
            {hint}
          </Text>
        )}
      </View>
      {value && (
        <Text numberOfLines={1} style={settingsStyles.rowHint}>
          {value}
        </Text>
      )}
      {trailing}
      <Icon name="chevronRight" size={16} color={colors.faint} />
    </Pressable>
  );
}

// A label and a read-only value.
export function InfoRow({ label, value, trailing }: { label: string; value: string; trailing?: ReactNode }) {
  const settingsStyles = useSettingsStyles();
  return (
    <View style={settingsStyles.row}>
      <Text style={settingsStyles.rowLabel}>{label}</Text>
      <Text numberOfLines={1} style={settingsStyles.rowValue}>
        {value}
      </Text>
      {trailing}
    </View>
  );
}

export const useSettingsStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  content: { padding: space.lg, gap: space.xl },
  section: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5, paddingHorizontal: space.sm },
  sectionHint: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16, paddingHorizontal: space.sm },
  group: { backgroundColor: colors.raised, borderRadius: radius.card, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: space.lg, backgroundColor: colors.border },
  // Lines up with the label after a 20dp leading icon.
  dividerInset: { marginLeft: space.lg + 20 + space.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 52, paddingHorizontal: space.lg, paddingVertical: space.sm },
  rowText: { color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
  rowSub: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
  rowHint: { maxWidth: '40%', color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
  rowLabel: { color: colors.muted, fontSize: font.base, fontFamily: fonts.regular },
  rowValue: { flex: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.medium, textAlign: 'right' },
}));
