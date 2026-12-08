import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { errorText } from '../../api';
import { SettingsScreen } from '../../components/SettingsList';
import { EmptyState, ErrorText, ListSkeleton } from '../../components/ui';
import { upperName } from '../../i18n';
import { PromptOptions, saveAnswers, toggleAnswer, useOnboarding } from '../../serverAdmin';
import { useServer } from '../../servers';
import { font, fonts, makeStyles, space } from '../../theme';

// The onboarding questions, answerable anytime; roles and the channel list follow the answers.
export default function ChannelsRoles() {
  const styles = useStyles();
  const { t } = useTranslation();
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const server = useServer(serverId).data;
  const onboarding = useOnboarding(serverId);
  const [error, setError] = useState<string | null>(null);
  const data = onboarding.data;
  const toggle = (picked: string[]) => {
    setError(null);
    saveAnswers(serverId, picked).catch((err: unknown) => setError(errorText(err)));
  };
  return (
    <SettingsScreen title={t('serverAdmin.channelsRoles.title')} subtitle={server?.name}>
      <Text style={styles.intro}>{t('serverAdmin.channelsRoles.intro')}</Text>
      {onboarding.isPending && <ListSkeleton rows={4} />}
      {onboarding.error && <ErrorText>{onboarding.error.message}</ErrorText>}
      {error && <ErrorText>{error}</ErrorText>}
      {data && !data.enabled && <EmptyState title={t('serverAdmin.channelsRoles.off')} />}
      {data?.enabled &&
        data.prompts.map((prompt) => (
          <View key={prompt.id} style={{ gap: space.sm }}>
            <Text style={styles.title}>{upperName(prompt.title)}</Text>
            <PromptOptions prompt={prompt} picked={data.optionIds} onToggle={(id) => toggle(toggleAnswer(prompt, data.optionIds, id))} />
          </View>
        ))}
    </SettingsScreen>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  intro: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 20 },
  title: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5, paddingHorizontal: space.xs },
}));
