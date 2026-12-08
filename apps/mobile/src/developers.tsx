import type { BotInfo, BotsResponse } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { api, queryClient } from './api';
import { Button, copyText, Sheet, SheetHeader } from './components/ui';
import { font, fonts, makeStyles, radius, space } from './theme';

export const botsKey = ['bots'];

export function useBots() {
  return useQuery({ queryKey: botsKey, queryFn: async () => (await api<BotsResponse>('/api/bots')).bots });
}

export function setBot(bot: BotInfo) {
  queryClient.setQueryData<BotInfo[]>(botsKey, (list) => list?.map((b) => (b.user.id === bot.user.id ? bot : b)));
}

// A bot token or client secret, shown once right after it was made.
export function SecretSheet({ title, label, warning, secret, onClose }: { title: string; label: string; warning: string; secret: string | null; onClose: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <Sheet visible={secret !== null} onClose={onClose}>
      <SheetHeader title={title} />
      <View style={styles.body}>
        <Text style={styles.warning}>{warning}</Text>
        <Text style={styles.label}>{label}</Text>
        <Text selectable style={styles.secret}>
          {secret}
        </Text>
        <Button title={t('developers.general.copy')} onPress={() => secret && void copyText(secret)} />
        <Button title={t('actions.close')} variant="secondary" onPress={onClose} />
      </View>
    </Sheet>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  body: { padding: space.lg, gap: space.md },
  warning: { color: colors.warning, fontSize: font.sm, fontFamily: fonts.medium, lineHeight: 19 },
  label: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.semibold },
  secret: { color: colors.text, fontSize: font.sm, fontFamily: fonts.mono, backgroundColor: colors.sunken, borderRadius: radius.md, padding: space.md },
}));
