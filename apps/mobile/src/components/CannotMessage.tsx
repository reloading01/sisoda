import type { DmChannel, PublicUser, Relationship } from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { errorText } from '../api';
import { acceptFriend, otherRecipients, sendFriendRequest, useRelationships } from '../social';
import { font, fonts, makeStyles, radius, space } from '../theme';
import { Button, ErrorText } from './ui';

// One-to-one DMs need a friendship; until relationships load, assume the user can write rather than flashing the notice.
export function canWriteDm(dm: DmChannel, meId: string, relationships: Relationship[] | undefined) {
  if (dm.type === 'GROUP_DM') return true;
  const other = otherRecipients(dm, meId)[0];
  return !!other && (!relationships || relationships.some((r) => r.user.id === other.id && r.type === 'FRIEND'));
}

// In place of the composer when canWriteDm is false; `user` is undefined when the other person deleted their account.
export function CannotMessage({ user }: { user: PublicUser | undefined }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const relationship = useRelationships().data?.find((r) => r.user.id === user?.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const act = async (action: () => Promise<unknown>, neutral: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      console.error('Friend action failed', err);
      // Blocked users look like unknown usernames to the API; keep the reason neutral.
      setError(neutral ? t('voiceExtras.dm.requestFailed') : errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.box}>
      <Text style={styles.text}>{t('voiceExtras.dm.cannotMessage')}</Text>
      {user && !relationship && (
        <Button title={t('profile.addFriend')} variant="secondary" busy={busy} onPress={() => void act(() => sendFriendRequest(user.username), true)} />
      )}
      {relationship?.type === 'OUTGOING' && <Button title={t('friends.outgoing')} variant="secondary" disabled onPress={() => undefined} />}
      {relationship?.type === 'INCOMING' && (
        <Button title={t('friends.accept')} variant="secondary" busy={busy} onPress={() => void act(() => acceptFriend(relationship.user.id), false)} />
      )}
      {error && <ErrorText>{error}</ErrorText>}
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  box: { gap: space.sm, margin: space.md, padding: space.md, borderRadius: radius.card, backgroundColor: colors.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  text: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
}));
