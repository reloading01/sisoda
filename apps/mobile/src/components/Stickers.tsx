import { BUILTIN_EXPRESSIONS_ID, type Message, type ServerSticker } from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { errorText } from '../api';
import { useMediaAppearance } from '../appearance';
import { useStickerLists } from '../community';
import { absoluteUrl } from '../config';
import { useExpressions } from '../organize';
import { useServers } from '../servers';
import { font, fonts, italic, makeStyles, radius, space, useColors } from '../theme';
import { AnimatedImage, ErrorText, Icon, ServerIcon, Sheet } from './ui';

const columns = 4;

const matches = (sticker: ServerSticker, query: string) =>
  !query || sticker.emoji === query || [sticker.name, sticker.description ?? ''].some((text) => text.toLocaleLowerCase('tr-TR').includes(query));

// This server's stickers to send, then the viewer's other servers' stickers, dimmed because they
// can only be sent where they belong.
export function StickerPicker({
  visible,
  serverId,
  disabled,
  onClose,
  onPick,
}: {
  visible: boolean;
  // The current server, listed first; null in DMs. Every server's stickers can be sent anywhere.
  serverId: string | null;
  disabled: boolean;
  onClose: () => void;
  onPick: (sticker: ServerSticker) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const [filter, setFilter] = useState('');
  const query = filter.trim().toLocaleLowerCase('tr-TR');
  const servers = useServers().data ?? [];
  const ordered = [...servers.filter((s) => s.id === serverId), ...servers.filter((s) => s.id !== serverId)];
  const lists = useStickerLists(visible ? ordered.map((s) => s.id) : []);
  const own = serverId ? lists[0] : undefined;
  const builtIn = useExpressions().data?.find((s) => s.id === BUILTIN_EXPRESSIONS_ID);
  const sections = [
    ...ordered.map((server, i) => ({ server, stickers: (lists[i]?.data ?? []).filter((s) => matches(s, query)) })),
    ...(builtIn ? [{ server: builtIn, stickers: builtIn.stickers.filter((s) => matches(s, query)) }] : []),
  ].filter((section) => section.server.id === serverId || section.stickers.length > 0);
  const cell = Math.floor((width - space.lg * 2) / columns);

  return (
    <Sheet visible={visible} onClose={onClose}>
      <View style={styles.body}>
        <View style={styles.search}>
          <Icon name="search" size={18} color={colors.faint} />
          <TextInput
            value={filter}
            onChangeText={setFilter}
            placeholder={t('chatExtras.stickers.search')}
            placeholderTextColor={colors.faint}
            selectionColor={colors.accent}
            cursorColor={colors.accent}
            accessibilityLabel={t('chatExtras.stickers.search')}
            style={styles.searchInput}
          />
        </View>
        {own?.isError && <ErrorText>{errorText(own.error)}</ErrorText>}
        <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 440 }} keyboardShouldPersistTaps="handled">
          {sections.map(({ server, stickers }) => {
            const current = server.id === serverId;
            return (
              <View key={server.id} accessibilityLabel={server.name}>
                <View style={styles.heading}>
                  <ServerIcon server={server} size={18} />
                  <Text numberOfLines={1} style={styles.headingName}>
                    {server.name}
                  </Text>
                </View>
                {current && own?.isPending && <ActivityIndicator color={colors.muted} style={{ padding: space.md }} />}
                {current && own?.data && stickers.length === 0 && (
                  <Text style={styles.empty}>{query ? t('chatExtras.stickers.noMatch') : t('chatExtras.stickers.empty')}</Text>
                )}
                <View style={styles.grid}>
                  {stickers.map((sticker) => (
                    <Pressable
                      key={sticker.id}
                      accessibilityRole="button"
                      accessibilityLabel={t('chatExtras.stickers.send', { name: sticker.name })}
                      accessibilityState={{ disabled }}
                      disabled={disabled}
                      onPress={() => onPick(sticker)}
                      style={({ pressed }) => [
                        styles.cell,
                        { width: cell, height: cell },
                        pressed && { backgroundColor: colors.hover },
                        disabled && { opacity: 0.4 },
                      ]}
                    >
                      <Image source={{ uri: absoluteUrl(sticker.url) }} style={styles.cellImage} resizeMode="contain" />
                    </Pressable>
                  ))}
                </View>
              </View>
            );
          })}
        </ScrollView>
      </View>
    </Sheet>
  );
}

// Drawn without a bubble, like a large emoji; a deleted sticker leaves a quiet placeholder.
export function MessageSticker({ sticker }: { sticker: NonNullable<Message['sticker']> }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [broken, setBroken] = useState(false);
  const { autoplayStickers } = useMediaAppearance();
  if (!sticker.url || broken) {
    return (
      <View style={styles.deleted}>
        <Icon name="sticker" size={16} color={colors.faint} />
        <Text style={styles.deletedText}>{t('chatExtras.stickers.deleted')}</Text>
      </View>
    );
  }
  return (
    <AnimatedImage
      uri={absoluteUrl(sticker.url)}
      still={!autoplayStickers}
      accessibilityLabel={sticker.name}
      onError={() => setBroken(true)}
      resizeMode="contain"
      style={styles.sticker}
    />
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  body: { paddingHorizontal: space.lg, paddingBottom: space.sm, gap: space.sm },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.field,
    borderWidth: 1,
    borderColor: colors.border,
  },
  searchInput: { flex: 1, minHeight: 44, color: colors.text, fontSize: font.base, fontFamily: fonts.regular },
  heading: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm },
  headingName: { flexShrink: 1, color: colors.muted, fontSize: font.xs, fontFamily: fonts.semibold },
  empty: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, paddingVertical: space.sm },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: { padding: space.xs, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center' },
  cellImage: { width: '100%', height: '100%' },
  sticker: { width: 160, height: 160, marginTop: 4 },
  deleted: {
    marginTop: 4,
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: space.sm,
    paddingVertical: 4,
  },
  deletedText: { color: colors.faint, fontSize: font.sm, ...italic },
}));
