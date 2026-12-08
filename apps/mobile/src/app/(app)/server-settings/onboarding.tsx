import { onboardingSchema, type OnboardingInput, type OnboardingResponse, type ServerDetail } from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { api, errorText, queryClient } from '../../../api';
import { Section, SettingsScreen } from '../../../components/SettingsList';
import { Button, ErrorText, Field, IconButton, ListSkeleton, ToggleRow } from '../../../components/ui';
import { issueMessage, upper } from '../../../i18n';
import { onboardingKey, useOnboarding } from '../../../serverAdmin';
import { byRoleRank, saveBarSpace, SaveBar, SettingsGate } from '../../../serverSettings';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

type Draft = OnboardingInput;
type DraftPrompt = Draft['prompts'][number];
type DraftItem = Draft['guide']['steps'][number];

const toDraft = (data: OnboardingResponse): Draft => ({ enabled: data.enabled, prompts: data.prompts, guide: data.guide });
const newOption = () => ({ label: '', description: null, emoji: null, roleIds: [], channelIds: [] });

// Toggle chips: several picked (roles, shown channels) or exactly one (a guide item's channel).
function Chips({ options, value, onChange, single }: { options: { id: string; name: string }[]; value: string[]; onChange: (ids: string[]) => void; single?: boolean }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
      {options.map((o) => {
        const on = value.includes(o.id);
        return (
          <Pressable
            key={o.id}
            accessibilityRole={single ? 'radio' : 'checkbox'}
            accessibilityState={{ checked: on }}
            onPress={() => onChange(single ? [o.id] : on ? value.filter((id) => id !== o.id) : [...value, o.id])}
            style={[styles.chip, on && styles.chipOn]}
          >
            <Text style={[styles.chipText, on && { color: colors.text }]}>{o.name}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

function PromptCard({ server, prompt, index, onChange, onRemove }: { server: ServerDetail; prompt: DraftPrompt; index: number; onChange: (p: DraftPrompt) => void; onRemove: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const roles = server.roles.filter((r) => !r.isDefault && !r.botId).sort(byRoleRank);
  const channels = server.channels.map((c) => ({ id: c.id, name: c.name }));
  const setOption = (i: number, patch: Partial<DraftPrompt['options'][number]>) =>
    onChange({ ...prompt, options: prompt.options.map((o, j) => (j === i ? { ...o, ...patch } : o)) });
  return (
    <View style={styles.card}>
      <View style={styles.cardHead}>
        <View style={{ flex: 1 }}>
          <Field label={t('serverAdmin.onboarding.settings.question', { n: index + 1 })} value={prompt.title} maxLength={100} onChangeText={(title) => onChange({ ...prompt, title })} />
        </View>
        <IconButton icon="trash" label={t('serverAdmin.onboarding.settings.removeQuestion')} onPress={onRemove} />
      </View>
      <ToggleRow label={t('serverAdmin.onboarding.settings.single')} value={prompt.single} onChange={(single) => onChange({ ...prompt, single })} />
      <ToggleRow label={t('serverAdmin.onboarding.settings.required')} value={prompt.required} onChange={(required) => onChange({ ...prompt, required })} />
      {prompt.options.map((option, i) => (
        <View key={option.id ?? `new-${i}`} style={styles.option}>
          <View style={styles.cardHead}>
            <View style={{ width: 64 }}>
              <Field label={t('serverAdmin.onboarding.settings.emoji')} value={option.emoji ?? ''} maxLength={16} onChangeText={(emoji) => setOption(i, { emoji })} />
            </View>
            <View style={{ flex: 1 }}>
              <Field label={t('serverAdmin.onboarding.settings.answer')} value={option.label} maxLength={50} onChangeText={(label) => setOption(i, { label })} />
            </View>
            <IconButton
              icon="close"
              label={t('serverAdmin.onboarding.settings.removeAnswer')}
              onPress={() => onChange({ ...prompt, options: prompt.options.filter((_, j) => j !== i) })}
            />
          </View>
          <Field
            label={t('serverAdmin.onboarding.settings.description')}
            value={option.description ?? ''}
            maxLength={100}
            onChangeText={(description) => setOption(i, { description })}
          />
          <Text style={styles.label}>{upper(t('serverAdmin.onboarding.settings.addRole'))}</Text>
          <Chips options={roles} value={option.roleIds} onChange={(roleIds) => setOption(i, { roleIds })} />
          <Text style={styles.label}>{upper(t('serverAdmin.onboarding.settings.addChannel'))}</Text>
          <Chips options={channels} value={option.channelIds} onChange={(channelIds) => setOption(i, { channelIds })} />
        </View>
      ))}
      {prompt.options.length < 12 && (
        <Button title={t('serverAdmin.onboarding.settings.addAnswer')} variant="secondary" onPress={() => onChange({ ...prompt, options: [...prompt.options, newOption()] })} />
      )}
    </View>
  );
}

function GuideItems({ server, title, hint, items, max, onChange }: { server: ServerDetail; title: string; hint: string; items: DraftItem[]; max: number; onChange: (items: DraftItem[]) => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const channels = server.channels.map((c) => ({ id: c.id, name: c.name }));
  const set = (i: number, patch: Partial<DraftItem>) => onChange(items.map((item, j) => (j === i ? { ...item, ...patch } : item)));
  return (
    <Section title={title} hint={hint}>
      <View style={{ padding: space.lg, gap: space.md }}>
        {items.map((item, i) => (
          <View key={item.id ?? `new-${i}`} style={styles.option}>
            <View style={styles.cardHead}>
              <View style={{ flex: 1 }}>
                <Field label={t('serverAdmin.onboarding.settings.itemTitle')} value={item.title} maxLength={60} onChangeText={(text) => set(i, { title: text })} />
              </View>
              <IconButton icon="close" label={t('serverAdmin.onboarding.settings.removeItemShort')} onPress={() => onChange(items.filter((_, j) => j !== i))} />
            </View>
            <Chips single options={channels} value={[item.channelId]} onChange={([channelId]) => channelId && set(i, { channelId })} />
          </View>
        ))}
        {items.length < max && channels[0] && (
          <Button
            title={t('serverAdmin.onboarding.settings.addItem')}
            variant="secondary"
            onPress={() => onChange([...items, { title: '', description: null, channelId: channels[0]!.id }])}
          />
        )}
      </View>
    </Section>
  );
}

function Editor({ server, initial }: { server: ServerDetail; initial: Draft }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const save = async () => {
    const parsed = onboardingSchema.safeParse(draft);
    if (!parsed.success) return setError(issueMessage(parsed.error.issues[0]?.message ?? ''));
    setBusy(true);
    setError(null);
    try {
      const data = await api<OnboardingResponse>(`/api/servers/${server.id}/onboarding`, { method: 'PUT', body: draft });
      queryClient.setQueryData(onboardingKey(server.id), data);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <SettingsScreen title={t('serverAdmin.nav.onboarding')} subtitle={server.name}>
        <Text style={styles.intro}>{t('serverAdmin.onboarding.settings.intro')}</Text>
        <Section>
          <ToggleRow
            label={t('serverAdmin.onboarding.settings.enabled')}
            hint={t('serverAdmin.onboarding.settings.enabledHint')}
            value={draft.enabled}
            onChange={(enabled) => setDraft({ ...draft, enabled })}
          />
        </Section>
        {draft.prompts.map((prompt, i) => (
          <PromptCard
            key={prompt.id ?? `new-${i}`}
            server={server}
            prompt={prompt}
            index={i}
            onChange={(next) => setDraft({ ...draft, prompts: draft.prompts.map((p, j) => (j === i ? next : p)) })}
            onRemove={() => setDraft({ ...draft, prompts: draft.prompts.filter((_, j) => j !== i) })}
          />
        ))}
        {draft.prompts.length < 10 && (
          <Button
            title={t('serverAdmin.onboarding.settings.addQuestion')}
            variant="secondary"
            onPress={() => setDraft({ ...draft, prompts: [...draft.prompts, { title: '', single: false, required: false, options: [newOption()] }] })}
          />
        )}
        <Section title={t('serverAdmin.guide.title')} hint={t('serverAdmin.onboarding.settings.guideIntro')}>
          <View style={{ padding: space.lg }}>
            <Field
              label={t('serverAdmin.onboarding.settings.welcome')}
              value={draft.guide.welcome ?? ''}
              maxLength={300}
              multiline
              onChangeText={(welcome) => setDraft({ ...draft, guide: { ...draft.guide, welcome } })}
            />
          </View>
        </Section>
        <GuideItems
          server={server}
          title={t('serverAdmin.guide.steps')}
          hint={t('serverAdmin.onboarding.settings.stepsHint')}
          items={draft.guide.steps}
          max={5}
          onChange={(steps) => setDraft({ ...draft, guide: { ...draft.guide, steps } })}
        />
        <GuideItems
          server={server}
          title={t('serverAdmin.guide.resources')}
          hint={t('serverAdmin.onboarding.settings.resourcesHint')}
          items={draft.guide.resources}
          max={7}
          onChange={(resources) => setDraft({ ...draft, guide: { ...draft.guide, resources } })}
        />
        {error && <ErrorText>{error}</ErrorText>}
        {dirty && <View style={{ height: saveBarSpace }} />}
      </SettingsScreen>
      <SaveBar visible={dirty} busy={busy} onSave={() => void save()} onReset={() => setDraft(initial)} />
    </>
  );
}

function Onboarding({ server }: { server: ServerDetail }) {
  const onboarding = useOnboarding(server.id);
  if (!onboarding.data) return onboarding.error ? <ErrorText>{onboarding.error.message}</ErrorText> : <ListSkeleton rows={5} />;
  const initial = toDraft(onboarding.data);
  return <Editor key={JSON.stringify(initial)} server={server} initial={initial} />;
}

export default function OnboardingSettings() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="onboarding" title={t('serverAdmin.nav.onboarding')}>
      {(server) => <Onboarding server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  intro: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 20 },
  card: { gap: space.md, padding: space.lg, borderRadius: radius.card, backgroundColor: colors.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  cardHead: { flexDirection: 'row', alignItems: 'flex-end', gap: space.sm },
  option: { gap: space.sm, paddingTop: space.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  label: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  chips: { gap: space.xs, paddingVertical: 2 },
  chip: { minHeight: 34, justifyContent: 'center', paddingHorizontal: space.md, borderRadius: radius.pill, backgroundColor: colors.base, borderWidth: 1, borderColor: 'transparent' },
  chipOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  chipText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium },
}));
