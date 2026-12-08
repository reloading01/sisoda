import { useSyncExternalStore } from 'react';
import { Platform, Pressable, StyleSheet, Text, ToastAndroid, View, type AlertButton, type AlertOptions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import i18next from './i18n';
import { sheetStore } from './sheets';
import { font, fonts, makeStyles, radius, space, useColors } from './theme';
import { StackedModal } from './components/ui';

// The same call shape as React Native's Alert, drawn in Sisoda's own look instead of the system dialog.
interface Pending {
  id: number;
  title: string;
  message: string | undefined;
  buttons: AlertButton[];
  cancelable: boolean;
  onDismiss: (() => void) | undefined;
}

let queue: Pending[] = [];
let nextId = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

function alert(title: string, message?: string, buttons?: AlertButton[], options?: AlertOptions) {
  queue = [
    ...queue,
    {
      id: nextId++,
      title,
      message,
      buttons: buttons?.length ? buttons : [{ text: i18next.t('actions.ok') }],
      cancelable: options?.cancelable ?? true,
      onDismiss: options?.onDismiss,
    },
  ];
  emit();
}

export const Alert = { alert };

// Android's own toast; iOS has none, so ToastHost draws one there.
const shownToast = sheetStore<string>();
let toastTimer: ReturnType<typeof setTimeout> | undefined;

export function toast(text: string, long = false) {
  if (Platform.OS === 'android') return ToastAndroid.show(text, long ? ToastAndroid.LONG : ToastAndroid.SHORT);
  shownToast.set(text);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => shownToast.set(null), long ? 3500 : 2000);
}

// Mounted once at the app root next to DialogHost.
export function ToastHost() {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const current = shownToast.use();
  if (!current) return null;
  return (
    <View pointerEvents="none" style={[styles.toastWrap, { bottom: insets.bottom + space.xl }]}>
      <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.toast}>
        {current}
      </Text>
    </View>
  );
}

function close(id: number) {
  queue = queue.filter((item) => item.id !== id);
  emit();
}

// Mounted once at the app root; shows the oldest pending dialog.
export function DialogHost() {
  const colors = useColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const current = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => queue[0],
  );
  if (!current) return null;
  // Like the system Alert, Back or a tap outside picks the cancel button, or the only button there is.
  const cancel = current.buttons.find((button) => button.style === 'cancel') ?? (current.buttons.length === 1 ? current.buttons[0] : undefined);
  const dismiss = () => {
    if (!current.cancelable && !cancel) return;
    close(current.id);
    if (cancel?.onPress) cancel.onPress();
    else current.onDismiss?.();
  };
  // Cancel goes first and the main action last, so the right-most button is the one people came for.
  const ordered = [...current.buttons.filter((b) => b.style === 'cancel'), ...current.buttons.filter((b) => b.style !== 'cancel')];
  const stacked = ordered.length > 2 || ordered.some((b) => (b.text?.length ?? 0) > 14);
  return (
    <StackedModal visible transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={dismiss}>
      <View style={[styles.backdrop, { paddingLeft: insets.left + space.lg, paddingRight: insets.right + space.lg }]}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel={i18next.t('actions.close')} onPress={dismiss} />
        <View accessibilityRole="alert" style={styles.card}>
          <Text style={styles.title}>{current.title}</Text>
          {current.message ? <Text style={styles.message}>{current.message}</Text> : null}
          <View style={stacked ? styles.stack : styles.row}>
            {(stacked ? [...ordered].reverse() : ordered).map((button, index) => {
              const main = button.style !== 'cancel' && button === ordered[ordered.length - 1];
              const danger = button.style === 'destructive';
              return (
                <Pressable
                  key={`${button.text ?? ''}-${index}`}
                  accessibilityRole="button"
                  onPress={() => {
                    close(current.id);
                    button.onPress?.();
                  }}
                  style={({ pressed }) => [
                    styles.button,
                    !stacked && { flex: 1 },
                    main && !danger && { backgroundColor: colors.accent },
                    danger && { backgroundColor: colors.dangerSoft },
                    !main && !danger && { backgroundColor: colors.raised },
                    pressed && { opacity: 0.8 },
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={[styles.buttonText, { color: danger ? colors.danger : main ? colors.accentFg : colors.text }]}
                  >
                    {button.text}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      </View>
    </StackedModal>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.lg, backgroundColor: colors.backdrop },
    card: { width: '100%', maxWidth: 400, gap: space.sm, padding: space.lg, borderRadius: radius.xl, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
    title: { color: colors.text, fontSize: font.lg, fontFamily: fonts.bold },
    message: { color: colors.muted, fontSize: font.base, fontFamily: fonts.regular, lineHeight: 22 },
    row: { flexDirection: 'row', gap: space.sm, marginTop: space.sm },
    stack: { gap: space.xs, marginTop: space.sm },
    button: { minHeight: 44, paddingHorizontal: space.md, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center' },
    buttonText: { fontSize: font.base, fontFamily: fonts.semibold },
    toastWrap: { position: 'absolute', left: space.lg, right: space.lg, alignItems: 'center' },
    toast: {
      maxWidth: 400,
      paddingHorizontal: space.md,
      paddingVertical: space.sm,
      borderRadius: radius.lg,
      overflow: 'hidden',
      backgroundColor: colors.raised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      color: colors.text,
      fontSize: font.sm,
      fontFamily: fonts.medium,
      textAlign: 'center',
    },
  }),
);
