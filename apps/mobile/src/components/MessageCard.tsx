import { displayNameOf, type Message, type PublicUser } from '@sisoda/shared';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { useCurrentUser } from '../api';
import { decodeMentions } from '../chat';
import { formatDay, formatTime } from '../format';
import { webLink, type Location } from '../navigation';
import { font, fonts, makeStyles, radius, space, useColors } from '../theme';
import { Markdown } from './Markdown';
import { MessageSticker } from './Stickers';
import { Avatar, copyText, Icon, PressableScale, Sheet, SheetGroup, SheetHeader, SheetItem, withHaptics } from './ui';

// One message out of its conversation (pins, search, inbox, saved): who, where, when and the text.
// A long press offers jumping to it, copying it, and what `menu` adds for the list it is in.
export function MessageCard({
  message,
  where,
  location,
  onPress,
  actions,
  menu,
  unread,
}: {
  message: Message;
  where?: string | undefined;
  location: Location;
  onPress: () => void;
  actions?: ReactNode;
  menu?: (close: () => void) => ReactNode;
  unread?: boolean;
}) {
  const colors = useColors();
  const styles = useStyles();
  const [menuOpen, setMenuOpen] = useState(false);
  const close = () => setMenuOpen(false);
  const { t } = useTranslation();
  const me = useCurrentUser();
  // Mentions of the reader and of the author resolve; others show as unknown, as nothing else is loaded here.
  const users = new Map([[me.id, me as PublicUser], ...(message.author ? [[message.author.id, message.author] as const] : [])]);
  const birthday = message.system?.type === 'BIRTHDAY';
  const name = birthday ? t('common.appName') : message.author ? displayNameOf(message.author) : (message.webhook?.name ?? t('chat.deletedUser'));
  const attachments = message.attachments.length;
  return (
    <>
      <PressableScale
        accessibilityRole="button"
        onPress={onPress}
        onLongPress={withHaptics(() => setMenuOpen(true))}
        style={({ pressed }) => [styles.card, unread && styles.unread, pressed && { backgroundColor: colors.hover }]}
      >
        {where && (
          <View style={styles.where}>
            <Icon name="hash" size={12} color={colors.faint} />
            <Text numberOfLines={1} style={styles.whereText}>
              {where}
            </Text>
          </View>
        )}
        <View style={styles.row}>
          <Avatar user={message.author ?? { username: name, avatarUrl: null }} size={32} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text numberOfLines={1} style={styles.name}>
              {name} <Text style={styles.time}>{`${formatDay(message.createdAt)} ${formatTime(message.createdAt)}`}</Text>
            </Text>
            {message.system?.type === 'BOARD_ASSIGN' && <Text style={styles.meta}>{t('boards.system.assignedNotice')}</Text>}
            {message.content.length > 0 && <Markdown content={message.content.length > 600 ? `${message.content.slice(0, 600)}…` : message.content} users={users} />}
            {birthday && <Text style={styles.meta}>{t(message.mentionIds.includes(me.id) ? 'rituals.birthday.notice' : 'rituals.birthday.someone')}</Text>}
            {message.forward && <Text style={styles.meta}>{t('forward.forwarded')}</Text>}
            {message.poll && <Text style={styles.meta}>{message.poll.question}</Text>}
            {message.sticker && <MessageSticker sticker={message.sticker} />}
            {attachments > 0 && <Text style={styles.meta}>{t('chat.attachments', { count: attachments })}</Text>}
          </View>
        </View>
        {actions}
      </PressableScale>
      <Sheet visible={menuOpen} onClose={close}>
        <SheetHeader leading={<Avatar user={message.author ?? { username: name, avatarUrl: null }} size={32} ring={colors.surface} />} title={name} subtitle={where} />
        <SheetGroup>
          <SheetItem
            icon="arrowRight"
            label={t('chat.jump')}
            onPress={() => {
              close();
              onPress();
            }}
          />
          {message.content.length > 0 && (
            <SheetItem
              icon="copy"
              label={t('chat.copyText')}
              onPress={() => {
                close();
                void copyText(decodeMentions(message.content, users));
              }}
            />
          )}
          <SheetItem
            icon="link"
            label={t('chat.copyLink')}
            onPress={() => {
              close();
              void copyText(webLink(location, message.id));
            }}
          />
          {menu?.(close)}
          <SheetItem
            icon="copy"
            label={t('chat.copyId')}
            onPress={() => {
              close();
              void copyText(message.id);
            }}
          />
        </SheetGroup>
      </Sheet>
    </>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  card: { backgroundColor: colors.raised, borderRadius: radius.card, padding: space.md, gap: space.sm, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  unread: { borderLeftWidth: 3, borderLeftColor: colors.accent },
  where: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  whereText: { flex: 1, color: colors.faint, fontSize: font.xs, fontFamily: fonts.semibold },
  row: { flexDirection: 'row', gap: space.md },
  name: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
  time: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  meta: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium },
}));
