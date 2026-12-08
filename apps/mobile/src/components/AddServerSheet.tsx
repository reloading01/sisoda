import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { apiUrl } from '../config';
import { font, fonts, makeStyles, radius, space, useColors } from '../theme';
import { Button, ErrorText, Sheet, SheetItem } from './ui';

// Accepts a bare code or any link ending in /invite/<code>.
function inviteCode(text: string) {
  const trimmed = text.trim();
  const fromLink = /\/invite\/([A-Za-z0-9_-]+)\/?$/.exec(trimmed);
  const code = fromLink ? fromLink[1]! : trimmed;
  return /^[A-Za-z0-9_-]{2,64}$/.test(code) ? code : null;
}

export function AddServerSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [joining, setJoining] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setJoining(false);
    setText('');
    setError(null);
    onClose();
  };
  const join = () => {
    const code = inviteCode(text);
    if (!code) return setError(t('addServer.badInvite'));
    close();
    router.push(`/invite/${code}`);
  };
  return (
    <Sheet visible={visible} onClose={close}>
      <Text style={styles.title}>{joining ? t('addServer.join') : t('addServer.title')}</Text>
      {joining ? (
        <View style={styles.body}>
          <Text style={styles.hint}>{t('addServer.joinHint')}</Text>
          <TextInput
            value={text}
            onChangeText={(value) => {
              setText(value);
              setError(null);
            }}
            placeholder={`${apiUrl}/invite/abcd1234`}
            placeholderTextColor={colors.faint}
            selectionColor={colors.accent}
            cursorColor={colors.accent}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
            onSubmitEditing={join}
            accessibilityLabel={t('addServer.inviteLabel')}
            style={styles.input}
          />
          {error && <ErrorText>{error}</ErrorText>}
          <Button title={t('addServer.continue')} disabled={!text.trim()} onPress={join} />
        </View>
      ) : (
        <View style={styles.group}>
          <SheetItem
            icon="plus"
            label={t('addServer.create')}
            onPress={() => {
              close();
              router.push('/create-server');
            }}
          />
          <SheetItem icon="link" label={t('addServer.join')} onPress={() => setJoining(true)} />
          <SheetItem
            icon="compass"
            label={t('explore.discover.open')}
            onPress={() => {
              close();
              router.push('/discover');
            }}
          />
        </View>
      )}
    </Sheet>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  title: { color: colors.text, fontSize: font.lg, fontFamily: fonts.bold, paddingHorizontal: space.xl, paddingVertical: space.sm },
  body: { paddingHorizontal: space.lg, paddingBottom: space.sm, gap: space.md },
  hint: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  group: { marginHorizontal: space.md, borderRadius: radius.card, backgroundColor: colors.base, overflow: 'hidden' },
  input: {
    minHeight: 48,
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.xl,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
  },
}));
