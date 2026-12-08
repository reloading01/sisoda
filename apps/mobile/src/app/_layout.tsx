import { registerGlobals } from '@livekit/react-native';
import { defaultAppearance } from '@sisoda/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { NavigationBar } from 'expo-navigation-bar';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, Appearance, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaInsetsContext, SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { DialogHost, ToastHost } from '../dialog';
import { errorText, queryClient, useMe } from '../api';
import { Button, EmptyState } from '../components/ui';
import { initI18n } from '../i18n';
import { saturationFilter, space, ThemeContext, themeOf, useColumnPadding, useColors } from '../theme';
import { UpdateBanner, useUpdateChecks } from '../updates';

// WebRTC globals for livekit-client; must run before any voice code.
registerGlobals();
void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    initI18n().then(
      () => setReady(true),
      (err: unknown) => {
        console.error('Loading the language failed', err);
        setReady(true);
      },
    );
  }, []);
  if (!ready) return null;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <KeyboardProvider>
          <QueryClientProvider client={queryClient}>
            <ThemeRoot>
              <Routes />
              <DialogHost />
              <ToastHost />
            </ThemeRoot>
          </QueryClientProvider>
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function useDeviceHighContrast() {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    AccessibilityInfo.isHighTextContrastEnabled().then(setEnabled, (err: unknown) => console.error('Reading the high contrast setting failed', err));
    const sub = AccessibilityInfo.addEventListener('highTextContrastChanged', setEnabled);
    return () => sub.remove();
  }, []);
  return enabled;
}

// The account's theme (UserPreferences.appearance); signed out, the default dark one.
function ThemeRoot({ children }: { children: ReactNode }) {
  const appearance = useMe().data?.preferences.appearance ?? defaultAppearance;
  const deviceHighContrast = useDeviceHighContrast();
  const insets = useSafeAreaInsets();
  // With the status bar beside the content (iPhone Duo) nothing is reserved at the top, but the
  // display's rounded corners still clip it.
  const cornerSafe = useMemo(() => (insets.top === 0 ? { ...insets, top: space.lg } : insets), [insets]);
  const { theme: name, contrast, highContrast, saturation } = appearance;
  const theme = useMemo(
    () => themeOf({ theme: name, contrast, highContrast, saturation }, deviceHighContrast),
    [name, contrast, highContrast, saturation, deviceHighContrast],
  );
  useEffect(() => {
    // Native alerts pick their light or dark colors from this (plugins/with-dark-dialogs.js).
    Appearance.setColorScheme(theme.light ? 'light' : 'dark');
    SystemUI.setBackgroundColorAsync(theme.colors.sunken).catch((err: unknown) => console.error('Setting the window background failed', err));
  }, [theme]);
  return (
    <ThemeContext value={theme}>
      <StatusBar style={theme.light ? 'dark' : 'light'} />
      <NavigationBar style={theme.light ? 'dark' : 'light'} />
      <SafeAreaInsetsContext value={cornerSafe}>
        <View style={[{ flex: 1, backgroundColor: theme.colors.sunken }, saturationFilter(theme.saturation)]}>{children}</View>
      </SafeAreaInsetsContext>
    </ThemeContext>
  );
}

function Routes() {
  const colors = useColors();
  const column = useColumnPadding(560);
  const { t } = useTranslation();
  const me = useMe();
  const settled = !me.isPending;
  useUpdateChecks();

  useEffect(() => {
    if (settled) void SplashScreen.hideAsync();
  }, [settled]);

  if (me.isPending) return null;
  if (me.isError) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.base }}>
        <EmptyState
          title={t('errors.loadFailed')}
          text={errorText(me.error)}
          action={<Button title={t('actions.retry')} onPress={() => void me.refetch()} busy={me.isFetching} />}
        />
      </View>
    );
  }
  const signedIn = me.data !== null;
  return (
    <>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.base }, animation: 'fade' }}>
        <Stack.Screen name="legal/[doc]" options={{ contentStyle: { backgroundColor: colors.base, ...column } }} />
        <Stack.Protected guard={signedIn}>
          <Stack.Screen name="(app)" />
        </Stack.Protected>
        <Stack.Protected guard={!signedIn}>
          <Stack.Screen name="login" />
          <Stack.Screen name="register" />
          <Stack.Screen name="forgot-password" />
        </Stack.Protected>
      </Stack>
      <UpdateBanner />
    </>
  );
}
