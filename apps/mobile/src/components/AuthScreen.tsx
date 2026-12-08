import type { ReactNode } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { font, fonts, makeStyles, space, squircle, useColumnPadding } from '../theme';

export function AuthScreen({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const column = useColumnPadding(480);
  return (
    <KeyboardAwareScrollView
      showsVerticalScrollIndicator={false}
      style={styles.root}
      keyboardShouldPersistTaps="handled"
      // Room under the focused field for the button that follows it.
      bottomOffset={space.xl * 4}
      contentContainerStyle={[
        styles.content,
        {
          paddingTop: insets.top + space.xl,
          paddingBottom: insets.bottom + space.xl * 3,
          paddingLeft: column.paddingLeft + space.xl,
          paddingRight: column.paddingRight + space.xl,
        },
      ]}
    >
      <View style={styles.brand} accessible accessibilityLabel="Sisoda">
        <View style={styles.tile}>
          <Image source={require('../../assets/logo-mark.png')} style={styles.logo} accessibilityIgnoresInvertColors />
        </View>
        <Text style={styles.wordmark}>Sisoda</Text>
      </View>
      <View style={styles.heading}>
        <Text accessibilityRole="header" style={styles.title}>{title}</Text>
        {subtitle && <Text style={styles.subtitle}>{subtitle}</Text>}
      </View>
      {children}
    </KeyboardAwareScrollView>
  );
}

export const useAuthStyles = makeStyles((colors) => StyleSheet.create({
  switchRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.xs, justifyContent: 'center' },
  switchText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
  // The padding gives a standalone link a finger-sized target; inside a sentence it has no effect.
  switchLink: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold, textDecorationLine: 'underline', textDecorationColor: colors.faint, paddingVertical: space.md },
}));

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  content: { flexGrow: 1, justifyContent: 'center', gap: space.lg },
  brand: { alignItems: 'center', gap: space.sm },
  tile: { width: 64, height: 64, borderRadius: squircle(64), backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  logo: { width: 36, height: 32, tintColor: colors.text },
  wordmark: { color: colors.muted, fontSize: font.base, fontFamily: fonts.semibold, letterSpacing: 0.4 },
  heading: { gap: 6, marginTop: space.sm, marginBottom: space.xs, alignItems: 'center' },
  title: { color: colors.text, fontSize: 26, fontFamily: fonts.bold, lineHeight: 32, textAlign: 'center' },
  subtitle: { color: colors.muted, fontSize: font.base, fontFamily: fonts.regular, lineHeight: 21, textAlign: 'center' },
}));
