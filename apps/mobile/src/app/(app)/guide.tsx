import { hasGuide, type GuideItem, type OnboardingResponse } from '@sisoda/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { api, queryClient } from '../../api';
import { Section, SettingsScreen } from '../../components/SettingsList';
import { EmptyState, ErrorText, Icon, ListSkeleton } from '../../components/ui';
import { openLocation } from '../../navigation';
import { onboardingKey, useOnboarding } from '../../serverAdmin';
import { channelTypeIcons, useServer } from '../../servers';
import { font, fonts, makeStyles, space, useColors } from '../../theme';

function GuideRow({ serverId, item, done }: { serverId: string; item: GuideItem; done?: boolean }) {
  const colors = useColors();
  const styles = useStyles();
  const channel = useServer(serverId).data?.channels.find((c) => c.id === item.channelId);
  const open = () => {
    if (done === false) {
      api<void>(`/api/servers/${serverId}/guide/steps/${item.id}/done`, { method: 'POST' }).then(
        () =>
          queryClient.setQueryData<OnboardingResponse>(onboardingKey(serverId), (data) => data && { ...data, stepsDone: [...data.stepsDone, item.id] }),
        (err: unknown) => console.error('Marking the guide step failed', err),
      );
    }
    openLocation({ serverId, channelId: item.channelId });
    router.dismissTo('/');
  };
  return (
    <Pressable accessibilityRole="button" onPress={open} style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.hover }]}>
      {done !== undefined && (
        <View style={[styles.check, done && styles.checkDone]}>{done && <Icon name="check" size={14} color={colors.base} />}</View>
      )}
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[styles.title, done && styles.titleDone]}>{item.title}</Text>
        {item.description && <Text style={styles.hint}>{item.description}</Text>}
      </View>
      {channel && (
        <View style={styles.channel}>
          <Icon name={channelTypeIcons[channel.type]} size={14} color={colors.faint} />
          <Text numberOfLines={1} style={styles.channelName}>
            {channel.name}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

export default function Guide() {
  const styles = useStyles();
  const { t } = useTranslation();
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const server = useServer(serverId).data;
  const onboarding = useOnboarding(serverId);
  const guide = onboarding.data?.guide;
  const done = onboarding.data?.stepsDone ?? [];
  return (
    <SettingsScreen title={t('serverAdmin.guide.title')} subtitle={server?.name}>
      {onboarding.isPending && <ListSkeleton rows={4} />}
      {onboarding.error && <ErrorText>{onboarding.error.message}</ErrorText>}
      {server && guide && (
        <View style={{ gap: space.sm }}>
          <Text style={styles.welcome}>{t('serverAdmin.guide.welcome', { name: server.name })}</Text>
          {guide.welcome && <Text style={styles.body}>{guide.welcome}</Text>}
        </View>
      )}
      {guide && guide.steps.length > 0 && (
        <Section
          title={t('serverAdmin.guide.steps')}
          hint={t('serverAdmin.guide.stepsDone', { done: guide.steps.filter((s) => done.includes(s.id)).length, total: guide.steps.length })}
        >
          {guide.steps.map((step) => (
            <GuideRow key={step.id} serverId={serverId} item={step} done={done.includes(step.id)} />
          ))}
        </Section>
      )}
      {guide && guide.resources.length > 0 && (
        <Section title={t('serverAdmin.guide.resources')}>
          {guide.resources.map((item) => (
            <GuideRow key={item.id} serverId={serverId} item={item} />
          ))}
        </Section>
      )}
      {guide && !hasGuide(guide) && <EmptyState title={t('serverAdmin.guide.empty')} />}
    </SettingsScreen>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  welcome: { color: colors.text, fontSize: font.xl, fontFamily: fonts.bold },
  body: { color: colors.muted, fontSize: font.base, fontFamily: fonts.regular, lineHeight: 22 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56, paddingHorizontal: space.lg, paddingVertical: space.sm },
  check: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: colors.fieldBorder, alignItems: 'center', justifyContent: 'center' },
  checkDone: { backgroundColor: colors.success, borderColor: colors.success },
  title: { color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
  titleDone: { color: colors.muted, textDecorationLine: 'line-through' },
  hint: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular },
  channel: { flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '35%' },
  channelName: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
}));
