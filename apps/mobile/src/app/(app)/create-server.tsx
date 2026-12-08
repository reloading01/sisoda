import {
  createServerSchema,
  discordTemplateCodeSchema,
  SERVER_DESCRIPTION_MAX,
  serverTemplates,
  type DiscordTemplatePreviewResponse,
  type ServerDetailResponse,
  type ServerResponse,
  type ServerTemplate,
  type TemplatePreview,
} from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import type { ImagePickerAsset } from 'expo-image-picker';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Alert } from '../../dialog';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, errorText, fileForm, upload } from '../../api';
import { apiUrl } from '../../config';
import { ScreenHeader } from '../../components/ScreenHeader';
import { Button, EmptyState, ErrorText, Field, Icon, ListSkeleton, ServerIcon, Sheet, SheetHeader, TextLink, type IconName } from '../../components/ui';
import { issuesByField, requestErrors, type FieldErrors } from '../../forms';
import { upper } from '../../i18n';
import { openLocation } from '../../navigation';
import { channelGroups, upsertServer } from '../../servers';
import { font, fonts, makeStyles, radius, space, squircle, useColors } from '../../theme';
import { Outline, useTemplate } from './template/[code]';
import { CroppedPreview, cropField, pickAndCrop, type Crop } from '../../components/ImageCrop';

const templateIcons: Record<ServerTemplate, IconName> = { custom: 'pencil', friends: 'users', gaming: 'video', study: 'file', community: 'chat' };

// Accepts a bare code or any link with /template/<code>, like the web.
function templateCodeFrom(input: string) {
  const value = input.trim();
  const code = /\/template\/([^/?#\s]+)/.exec(value)?.[1] ?? value;
  return /^[A-Za-z0-9]{1,64}$/.test(code) ? code.toLowerCase() : null;
}

type DiscordTemplate = DiscordTemplatePreviewResponse['template'];

// App Store guidelines 4.1/5.2: the iOS app never offers to move a server over from Discord.
const discordAllowed = Platform.OS !== 'ios';

function useDiscordTemplate(code: string | null) {
  return useQuery({
    queryKey: ['discord-template', code ?? ''],
    queryFn: async () => (await api<DiscordTemplatePreviewResponse>(`/api/discord-templates/${encodeURIComponent(code ?? '')}`)).template,
    enabled: code !== null,
  });
}

export default function CreateServer() {
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ templateCode?: string; discordTemplate?: string }>();
  const { templateCode } = params;
  const discordTemplate = discordAllowed ? params.discordTemplate : undefined;
  const shared = useTemplate(templateCode ?? null);
  const discord = useDiscordTemplate(discordTemplate ?? null);
  const loading = templateCode ? shared : discordTemplate ? discord : null;
  if (!loading) return <CreateServerForm shared={null} discord={null} />;
  if (shared.data) return <CreateServerForm shared={shared.data} discord={null} />;
  if (discord.data) return <CreateServerForm shared={null} discord={discord.data} />;
  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t(discordTemplate ? 'explore.discord.title' : 'explore.template.createTitle')} close />
      {loading.isError ? (
        <EmptyState title={t(discordTemplate ? 'explore.discord.loadFailed' : 'explore.template.invalid')} text={errorText(loading.error)} />
      ) : (
        <ListSkeleton rows={4} />
      )}
    </View>
  );
}

// With a shared or Discord template the starter choice is gone and its rules are offered as the starting text.
function CreateServerForm({ shared, discord }: { shared: TemplatePreview | null; discord: DiscordTemplate | null }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const outline = (shared ?? discord)?.outline;
  const [name, setName] = useState((shared ?? discord)?.name ?? '');
  const [description, setDescription] = useState('');
  const [rules, setRules] = useState(outline?.rulesText ?? '');
  const [template, setTemplate] = useState<ServerTemplate>('friends');
  const [icon, setIcon] = useState<{ asset: ImagePickerAsset; crop: Crop } | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [codeOpen, setCodeOpen] = useState(false);
  const [discordOpen, setDiscordOpen] = useState(false);

  const pickIcon = async () => {
    try {
      const picked = await pickAndCrop('square');
      if (picked) setIcon(picked);
    } catch (err) {
      Alert.alert(t('explore.createServer.logo'), errorText(err));
    }
  };

  const finish = (server: ServerDetailResponse['server']) => {
    const first = channelGroups(server).flatMap((g) => g.channels).find((c) => c.type === 'TEXT');
    if (first) openLocation({ serverId: server.id, channelId: first.id });
    router.dismissTo('/');
  };

  const create = async () => {
    const parsed = createServerSchema.safeParse({ name, description, rulesText: rules, template, templateCode: shared?.code, discordTemplate: discord?.code });
    if (!parsed.success) return setErrors(issuesByField(parsed.error));
    setBusy(true);
    setErrors({});
    let server: ServerDetailResponse['server'];
    try {
      server = (await api<ServerDetailResponse>('/api/servers', { method: 'POST', body: parsed.data })).server;
      upsertServer(server);
    } catch (err) {
      setErrors(requestErrors(err));
      setBusy(false);
      return;
    }
    if (icon) {
      // The server already exists, so a failed upload is reported without undoing it.
      try {
        const { asset, crop } = icon;
        const form = fileForm('icon', { uri: asset.uri, name: asset.fileName ?? 'icon.jpg', type: asset.mimeType ?? 'image/jpeg' });
        form.append('crop', cropField(crop));
        upsertServer((await upload<ServerResponse>(`/api/servers/${server.id}/icon`, form, 'PUT')).server);
      } catch (err) {
        // Stays busy: the server exists, so the only way on is to the server, never a second Create.
        Alert.alert(t('createServer.title'), t('explore.createServer.iconFailed', { reason: errorText(err) }), [{ text: t('explore.createServer.continue'), onPress: () => finish(server) }]);
        return;
      }
    }
    setBusy(false);
    finish(server);
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScreenHeader
        title={t(discord ? 'explore.discord.title' : shared ? 'explore.template.createTitle' : 'createServer.title')}
        subtitle={(shared ?? discord)?.name}
        close
      />
      <KeyboardAwareScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        bottomOffset={space.xl}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + space.xl }]}
      >
        <View style={styles.identity}>
          <Pressable accessibilityRole="button" accessibilityLabel={icon ? t('explore.createServer.changeLogo') : t('explore.createServer.uploadLogo')} onPress={() => void pickIcon()}>
            {icon ? (
              <CroppedPreview uri={icon.asset.uri} crop={icon.crop} style={styles.iconPreview} />
            ) : (
              <ServerIcon server={{ name: name.trim() || '?', iconUrl: null }} size={72} />
            )}
            <View style={styles.iconBadge}>
              <Icon name={icon ? 'pencil' : 'plus'} size={14} color={colors.accentFg} />
            </View>
          </Pressable>
          <View style={{ flex: 1, gap: space.xs }}>
            <Text style={styles.hint}>{t('explore.createServer.logoHint')}</Text>
            <View style={styles.logoActions}>
              <TextLink onPress={() => void pickIcon()}>{icon ? t('explore.createServer.changeLogo') : t('explore.createServer.uploadLogo')}</TextLink>
              {icon && <TextLink onPress={() => setIcon(null)}>{t('explore.createServer.removeLogo')}</TextLink>}
            </View>
          </View>
        </View>
        <Field label={t('createServer.name')} value={name} onChangeText={setName} maxLength={100} autoFocus={!outline} error={errors.name} />
        {discord && (
          <>
            <Outline outline={discord.outline} />
            <Text style={styles.fieldHint}>{t('explore.discord.structureOnly')}</Text>
          </>
        )}
        {!outline && (
          <View style={{ gap: space.sm }}>
            <Text style={styles.label}>{upper(t('createServer.template'))}</Text>
            <View style={styles.group} accessibilityRole="radiogroup">
              {serverTemplates.map((value) => (
                <Pressable
                  key={value}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: template === value }}
                  onPress={() => setTemplate(value)}
                  style={({ pressed }) => [styles.option, pressed && { backgroundColor: colors.hover }]}
                >
                  <View style={[styles.optionIcon, template === value && { backgroundColor: colors.accentSoft }]}>
                    <Icon name={templateIcons[value]} size={20} color={template === value ? colors.accent : colors.muted} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.optionTitle}>{t(`createServer.templates.${value}`)}</Text>
                    <Text style={styles.optionText}>{t(`createServer.templateHints.${value}`)}</Text>
                  </View>
                  {template === value && <Icon name="check" size={18} color={colors.accent} />}
                </Pressable>
              ))}
            </View>
            <View style={styles.otherSources}>
              <Pressable accessibilityRole="button" onPress={() => setCodeOpen(true)} style={styles.haveCode}>
                <Icon name="layers" size={18} color={colors.muted} />
                <Text style={styles.haveCodeText}>{t('explore.template.haveCode')}</Text>
              </Pressable>
              {discordAllowed && (
                <Pressable accessibilityRole="button" onPress={() => setDiscordOpen(true)} style={styles.haveCode}>
                  <Icon name="download" size={18} color={colors.muted} />
                  <Text style={styles.haveCodeText}>{t('explore.discord.open')}</Text>
                </Pressable>
              )}
            </View>
          </View>
        )}
        <View style={{ gap: 6 }}>
          <Field
            label={t('explore.createServer.description')}
            value={description}
            onChangeText={setDescription}
            maxLength={SERVER_DESCRIPTION_MAX}
            multiline
            style={styles.multiline}
            error={errors.description}
          />
          <Text style={styles.fieldHint}>{t('explore.createServer.descriptionHint', { max: SERVER_DESCRIPTION_MAX })}</Text>
        </View>
        <View style={{ gap: 6 }}>
          <Field label={t('explore.createServer.rules')} value={rules} onChangeText={setRules} maxLength={4000} multiline style={[styles.multiline, { minHeight: 120 }]} error={errors.rulesText} />
          <Text style={styles.fieldHint}>{t('explore.createServer.rulesHint')}</Text>
        </View>
        {errors.discordTemplate && <ErrorText>{errors.discordTemplate}</ErrorText>}
        {errors[''] && <ErrorText>{errors['']}</ErrorText>}
        <Button title={t('createServer.create')} busy={busy} onPress={() => void create()} />
      </KeyboardAwareScrollView>
      <TemplateCodeSheet visible={codeOpen} onClose={() => setCodeOpen(false)} />
      <DiscordTemplateSheet visible={discordOpen} onClose={() => setDiscordOpen(false)} />
    </View>
  );
}

function TemplateCodeSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setText('');
    setError(null);
    onClose();
  };
  const open = () => {
    const code = templateCodeFrom(text);
    if (!code) return setError(t('explore.template.invalidCode'));
    close();
    router.push(`/template/${code}`);
  };
  return (
    <Sheet visible={visible} onClose={close}>
      <SheetHeader title={t('explore.template.haveCode')} subtitle={t('explore.template.codeHint')} />
      <View style={styles.sheetBody}>
        <TextInput
          value={text}
          onChangeText={(value) => {
            setText(value);
            setError(null);
          }}
          placeholder={`${apiUrl}/template/abcd1234`}
          placeholderTextColor={colors.faint}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          onSubmitEditing={open}
          accessibilityLabel={t('explore.template.codeLabel')}
          style={styles.input}
        />
        {error && <ErrorText>{error}</ErrorText>}
        <Button title={t('explore.template.open')} disabled={!text.trim()} onPress={open} />
      </View>
    </Sheet>
  );
}

function DiscordTemplateSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setText('');
    setError(null);
    onClose();
  };
  const open = () => {
    const parsed = discordTemplateCodeSchema.safeParse(text);
    if (!parsed.success) return setError(t('explore.discord.invalidLink'));
    close();
    router.push({ pathname: '/create-server', params: { discordTemplate: parsed.data } });
  };
  return (
    <Sheet visible={visible} onClose={close}>
      <SheetHeader title={t('explore.discord.title')} />
      <View style={styles.sheetBody}>
        <Text style={styles.hint}>{t('explore.discord.hint')}</Text>
        <TextInput
          value={text}
          onChangeText={(value) => {
            setText(value);
            setError(null);
          }}
          placeholder="https://discord.new/abcdEFGH1234"
          placeholderTextColor={colors.faint}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          onSubmitEditing={open}
          accessibilityLabel={t('explore.discord.linkLabel')}
          style={styles.input}
        />
        {error && <ErrorText>{error}</ErrorText>}
        <Text style={styles.fieldHint}>{t('explore.discord.structureOnly')}</Text>
        <Button title={t('explore.discord.preview')} disabled={!text.trim()} onPress={open} />
      </View>
    </Sheet>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  content: { padding: space.lg, gap: space.lg },
  hint: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  label: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  identity: { flexDirection: 'row', alignItems: 'center', gap: space.lg },
  iconPreview: { width: 72, height: 72, borderRadius: squircle(72), backgroundColor: colors.raised },
  iconBadge: {
    position: 'absolute',
    right: -4,
    bottom: -4,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: colors.accent,
    borderWidth: 3,
    borderColor: colors.base,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoActions: { flexDirection: 'row', gap: space.lg },
  group: { borderRadius: radius.card, backgroundColor: colors.raised, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  option: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 64, paddingHorizontal: space.lg, paddingVertical: space.sm },
  optionIcon: { width: 40, height: 40, borderRadius: squircle(40), backgroundColor: colors.base, alignItems: 'center', justifyContent: 'center' },
  optionTitle: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  optionText: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular },
  otherSources: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.lg },
  haveCode: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 48, alignSelf: 'flex-start', paddingHorizontal: space.xs },
  haveCodeText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.semibold },
  fieldHint: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
  multiline: {
    minHeight: 80,
    textAlignVertical: 'top',
    paddingTop: space.md,
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
  },
  sheetBody: { paddingHorizontal: space.lg, paddingBottom: space.sm, gap: space.md },
  input: {
    minHeight: 48,
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
  },
}));
