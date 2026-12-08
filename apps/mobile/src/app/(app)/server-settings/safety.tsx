import {
  SAFETY_PAUSE_HOURS,
  VERIFICATION_ACCOUNT_AGE_MINUTES,
  VERIFICATION_MEMBER_AGE_MINUTES,
  verificationLevels,
  type MediaFilter,
  type ServerDetail,
} from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { errorText } from '../../../api';
import { Option, Section, SettingsScreen } from '../../../components/SettingsList';
import { Button, ErrorText, ToggleRow } from '../../../components/ui';
import { formatDateTime } from '../../../format';
import { patchServer, pauseSafety, RaidBanner } from '../../../serverAdmin';
import { SettingsGate } from '../../../serverSettings';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

function PauseRow({
  label,
  hint,
  until,
  busy,
  onPause,
}: {
  label: string;
  hint: string;
  until: string | null;
  busy: boolean;
  onPause: (hours: number) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View style={styles.pause}>
      <Text style={styles.pauseLabel}>{label}</Text>
      <Text style={styles.pauseHint}>{until ? t('serverAdmin.safety.pausedUntil', { date: formatDateTime(until) }) : hint}</Text>
      {until ? (
        <View style={{ alignSelf: 'flex-start' }}>
          <Button title={t('serverAdmin.safety.resume')} variant="secondary" busy={busy} onPress={() => onPause(0)} />
        </View>
      ) : (
        <View style={styles.chips}>
          {SAFETY_PAUSE_HOURS.map((hours) => (
            <Pressable
              key={hours}
              accessibilityRole="button"
              accessibilityLabel={`${t('serverAdmin.safety.pause')}: ${t('serverAdmin.safety.hours', { count: hours })}`}
              disabled={busy}
              onPress={() => onPause(hours)}
              style={({ pressed }) => [styles.chip, pressed && { backgroundColor: colors.hover }]}
            >
              <Text style={styles.chipText}>{t('serverAdmin.safety.hours', { count: hours })}</Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

function Safety({ server }: { server: ServerDetail }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const set = (body: Record<string, unknown>) => void run(() => patchServer(server.id, body));
  return (
    <SettingsScreen title={t('serverAdmin.nav.safety')} subtitle={server.name}>
      {server.raidDetectedAt && (
        <View style={styles.raid}>
          <RaidBanner server={server} />
        </View>
      )}
      {error && <ErrorText>{error}</ErrorText>}
      <Section title={t('serverAdmin.safety.title')} hint={t('serverAdmin.safety.intro')}>
        <PauseRow
          label={t('serverAdmin.safety.pauseInvites')}
          hint={t('serverAdmin.safety.pauseInvitesHint')}
          until={server.invitesPausedUntil}
          busy={busy}
          onPause={(hours) => void run(() => pauseSafety(server.id, { invitesPausedHours: hours }))}
        />
        <PauseRow
          label={t('serverAdmin.safety.pauseDms')}
          hint={t('serverAdmin.safety.pauseDmsHint')}
          until={server.dmsPausedUntil}
          busy={busy}
          onPause={(hours) => void run(() => pauseSafety(server.id, { dmsPausedHours: hours }))}
        />
      </Section>
      <Section title={t('serverAdmin.verification.title')} hint={Platform.OS === 'ios' ? undefined : t('serverAdmin.verification.phone')} radio>
        {verificationLevels.map((level) => (
          <Option
            key={level}
            label={t(`serverAdmin.verification.levels.${level}.title`)}
            hint={t(`serverAdmin.verification.levels.${level}.hint`, { account: VERIFICATION_ACCOUNT_AGE_MINUTES, member: VERIFICATION_MEMBER_AGE_MINUTES })}
            selected={server.verificationLevel === level}
            onPress={() => set({ verificationLevel: level })}
          />
        ))}
      </Section>
      <Section title={t('serverAdmin.media.title')} hint={t('serverAdmin.media.limits')} radio>
        {(['OFF', 'NO_ROLES', 'ALL'] as MediaFilter[]).map((filter) => (
          <Option
            key={filter}
            label={t(`serverAdmin.media.filters.${filter}.title`)}
            hint={t(`serverAdmin.media.filters.${filter}.hint`)}
            selected={server.mediaFilter === filter}
            onPress={() => set({ mediaFilter: filter })}
          />
        ))}
      </Section>
      <Section title={t('serverAdmin.appeals.title')} hint={t('serverAdmin.appeals.settingsIntro')}>
        <ToggleRow
          label={t('serverAdmin.appeals.enable')}
          hint={t('serverAdmin.appeals.enableHint')}
          value={server.banAppeals}
          onChange={(value) => set({ banAppeals: value })}
        />
      </Section>
    </SettingsScreen>
  );
}

export default function SafetySettings() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="safety" title={t('serverAdmin.nav.safety')}>
      {(server) => <Safety server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  raid: { borderRadius: radius.xl, overflow: 'hidden' },
  pause: { gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  pauseLabel: { color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
  pauseHint: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  chip: { minHeight: 36, justifyContent: 'center', paddingHorizontal: space.md, borderRadius: radius.pill, backgroundColor: colors.base },
  chipText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
}));
