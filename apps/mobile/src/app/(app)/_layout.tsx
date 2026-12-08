import type { Me, MeResponse } from '@sisoda/shared';
import { router, Stack } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, CurrentUserContext, errorText, meKey, queryClient, useMe } from '../../api';
import { useLogout } from '../../profile';
import { applyAccountAppearance } from '../../appearance';
import { RoomWatchPlayer } from '../../components/Activities';
import { AuthScreen, useAuthStyles } from '../../components/AuthScreen';
import { Button, ErrorText, useReduceMotion } from '../../components/ui';
import { LinkMenu, RoleSheet } from '../../components/Markdown';
import { InviteSheetHost } from '../../components/InviteSheet';
import { Navigator, navigatorState, usePermanentNavigatorWidth } from '../../components/Navigator';
import { InteractionModalHost } from '../../components/MessageComponents';
import { ProfileSheet } from '../../components/ProfileSheet';
import { UserMenu } from '../../components/UserMenu';
import { IncomingCall } from '../../components/Voice';
import { EventReminders } from '../../events';
import { useNotificationTaps, usePushRegistration } from '../../push';
import { useIdleReporting, useRealtime } from '../../socket';
import { useColors, useColumnPadding } from '../../theme';
import { ImageCropHost } from '../../components/ImageCrop';

export default function SignedInLayout() {
  const me = useMe().data;
  // The root layout only renders this group while signed in; the last user stays during logout.
  const [user, setUser] = useState(me);
  if (me && me !== user) setUser(me);
  if (!user) return null;
  return (
    <CurrentUserContext value={user}>
      {!user.emailVerified ? <VerifyEmailGate me={user} /> : !user.termsAccepted ? <TermsGate /> : <SignedIn me={user} />}
    </CurrentUserContext>
  );
}

function SignedIn({ me }: { me: Me }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const navigatorWidth = usePermanentNavigatorWidth();
  const navigator = navigatorState.use();
  const besideLeft = navigatorWidth === null ? 0 : navigatorWidth + insets.left;
  const column = useColumnPadding(560, besideLeft);
  const reduced = useReduceMotion();
  useEffect(() => applyAccountAppearance(me), [me]);
  useRealtime(me);
  useIdleReporting();
  usePushRegistration(me.id);
  useNotificationTaps();
  return (
    <>
      {/* On a wide screen the server rail and channel list stay on the left, like Discord on iPad,
          and every page opens in the content area beside them. */}
      <View style={{ flex: 1, flexDirection: 'row', backgroundColor: colors.sunken }}>
        {navigatorWidth !== null && navigator && (
          <View style={{ width: besideLeft }}>
            <Navigator
              {...navigator}
              wide
              onOpen={(location) => {
                if (router.canDismiss()) router.dismissAll();
                navigator.onOpen(location);
              }}
            />
          </View>
        )}
        <View style={{ flex: 1 }}>
          <Stack
            screenOptions={{ headerShown: false, animation: reduced ? 'fade' : 'ios_from_right', contentStyle: { backgroundColor: colors.base, ...column } }}
          >
            {/* The chat lays out its own panels and their insets. */}
            <Stack.Screen name="index" options={{ contentStyle: { backgroundColor: colors.base } }} />
            {/* Voice rooms keep their own side insets so their sheets reach the screen edges. */}
            <Stack.Screen name="voice" options={{ animation: reduced ? 'fade' : 'slide_from_bottom', contentStyle: { backgroundColor: colors.sunken } }} />
            <Stack.Screen name="stage" options={{ contentStyle: { backgroundColor: colors.base } }} />
          </Stack>
        </View>
      </View>
      <RoomWatchPlayer />
      <IncomingCall />
      <ProfileSheet />
      <UserMenu />
      <LinkMenu />
      <RoleSheet />
      <InteractionModalHost />
      <InviteSheetHost />
      <ImageCropHost />
      <EventReminders />
    </>
  );
}

function useGateAction() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const run = async (action: () => Promise<string | null>) => {
    setBusy(true);
    setMessage(null);
    try {
      const text = await action();
      if (text) setMessage({ text, error: false });
    } catch (err) {
      setMessage({ text: errorText(err), error: true });
    } finally {
      setBusy(false);
    }
  };
  return { busy, message, run };
}

function GateMessage({ message }: { message: { text: string; error: boolean } | null }) {
  const authStyles = useAuthStyles();
  if (!message) return null;
  return message.error ? <ErrorText>{message.text}</ErrorText> : <Text style={authStyles.switchText}>{message.text}</Text>;
}

function LogoutLink() {
  const authStyles = useAuthStyles();
  const { t } = useTranslation();
  const logout = useLogout();
  return (
    <Text accessibilityRole="button" style={[authStyles.switchLink, { textAlign: 'center' }]} onPress={() => logout.mutate()}>
      {t('actions.logout')}
    </Text>
  );
}

function VerifyEmailGate({ me }: { me: Me }) {
  const { t } = useTranslation();
  const { busy, message, run } = useGateAction();
  return (
    <AuthScreen title={t('account.verifyGateTitle')} subtitle={t('account.verifyGateText', { email: me.email })}>
      <Button
        title={t('account.verifiedContinue')}
        busy={busy}
        onPress={() =>
          void run(async () => {
            await queryClient.refetchQueries({ queryKey: meKey });
            return null;
          })
        }
      />
      <Button
        title={t('account.resend')}
        variant="secondary"
        disabled={busy}
        onPress={() =>
          void run(async () => {
            await api<void>('/api/auth/resend-verification', { method: 'POST' });
            return t('account.verificationSent');
          })
        }
      />
      <GateMessage message={message} />
      <LogoutLink />
    </AuthScreen>
  );
}

function TermsGate() {
  const authStyles = useAuthStyles();
  const { t } = useTranslation();
  const { busy, message, run } = useGateAction();
  return (
    <AuthScreen title={t('account.termsGateTitle')} subtitle={t('account.termsGateText')}>
      <Text style={authStyles.switchText}>
        <Text accessibilityRole="link" style={authStyles.switchLink} onPress={() => router.push('/legal/terms')}>
          {t('legal.terms')}
        </Text>
        {'  ·  '}
        <Text accessibilityRole="link" style={authStyles.switchLink} onPress={() => router.push('/legal/privacy')}>
          {t('legal.privacy')}
        </Text>
      </Text>
      <Button
        title={t('account.accept')}
        busy={busy}
        onPress={() =>
          void run(async () => {
            const { user } = await api<MeResponse>('/api/users/me/accept-terms', { method: 'POST' });
            queryClient.setQueryData(meKey, user);
            return null;
          })
        }
      />
      <GateMessage message={message} />
      <LogoutLink />
    </AuthScreen>
  );
}
