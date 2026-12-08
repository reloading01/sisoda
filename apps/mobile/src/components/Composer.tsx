import { commandLeaves, MESSAGE_MAX_LENGTH, type CommandLeaf, type PublicUser, type Role, type ServerEmoji } from '@sisoda/shared';
import { useImperativeHandle, useRef, useState, type ComponentRef, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import Animated, { Easing, Keyframe } from 'react-native-reanimated';
import { socket } from '../socket';
import { font, fonts, makeStyles, motion, space, useColors } from '../theme';
import { Suggestions, type BuiltinCommand, type Candidate, type ServerCommand } from './ComposerExtras';
import { Icon, PressableScale, useReduceMotion } from './ui';

const typingEveryMs = 5000;
const sendAppears = new Keyframe({
  0: { opacity: 0, transform: [{ scale: 0.6 }] },
  100: { opacity: 1, transform: [{ scale: 1 }], easing: Easing.out(Easing.back(1.6)) },
}).duration(motion.exitMs);

// Unsent text per conversation, kept while the app runs.
export const drafts = new Map<string, string>();

export interface ComposerHandle {
  text: () => string;
  caret: () => number;
  // Replaces the text; the caret goes to `caret`, or the end.
  set: (value: string, caret?: number) => void;
  focus: () => void;
}

interface ComposerProps {
  ref: Ref<ComposerHandle>;
  channelId: string;
  placeholder: string;
  editing: boolean;
  showAttach: boolean;
  canAttach: boolean;
  // Uploads still running, or a slow mode wait: nothing can go out yet.
  blocked: boolean;
  slowModeWait: boolean;
  hasAttachments: boolean;
  users: Map<string, PublicUser>;
  nameOf: (user: PublicUser) => string;
  canMentionEveryone: boolean;
  mentionRoles: Role[];
  emojis: ServerEmoji[];
  builtins: BuiltinCommand[];
  commands: ServerCommand[] | undefined;
  onTyped: () => void;
  onSend: () => void;
  onAttach: () => void;
  onEmoji: () => void;
  onRecord: () => void;
  // A builtin that takes no text runs as soon as it is picked.
  onBuiltin: (command: BuiltinCommand) => void;
  onCommand: (command: ServerCommand, leaf: CommandLeaf) => void;
}

// The text box with its suggestions and buttons. Its text lives here, so a keystroke re-renders only this,
// not the conversation around it; the conversation reads and writes the text through the handle.
export function Composer({
  ref,
  channelId,
  placeholder,
  editing,
  showAttach,
  canAttach,
  blocked,
  slowModeWait,
  hasAttachments,
  users,
  nameOf,
  canMentionEveryone,
  mentionRoles,
  emojis,
  builtins,
  commands,
  onTyped,
  onSend,
  onAttach,
  onEmoji,
  onRecord,
  onBuiltin,
  onCommand,
}: ComposerProps) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const reduced = useReduceMotion();
  const [text, setText] = useState(() => drafts.get(channelId) ?? '');
  const [caret, setCaret] = useState(text.length);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const lastTyping = useRef(0);
  const current = useRef({ text, caret });
  current.current = { text, caret };

  const set = (value: string, cursor = value.length) => {
    setText(value);
    setCaret(cursor);
    current.current = { text: value, caret: cursor };
  };
  useImperativeHandle(ref, () => ({
    text: () => current.current.text,
    caret: () => current.current.caret,
    set,
    focus: () => input.current?.focus(),
  }));

  const changeText = (value: string, cursor = value.length) => {
    set(value, cursor);
    onTyped();
    if (!editing) {
      if (value) drafts.set(channelId, value);
      else drafts.delete(channelId);
    }
    const time = Date.now();
    if (value.length > 0 && !editing && time - lastTyping.current > typingEveryMs) {
      lastTyping.current = time;
      socket.emit('typing:start', { channelId });
    }
  };

  // "@", ":" or a leading "/" right before the caret opens suggestions.
  const before = text.slice(0, caret);
  const at = /(?:^|\s)@([\p{L}0-9_.]*)$/u.exec(before);
  const colon = /(?:^|\s):([a-zA-Z0-9_]{2,32})$/.exec(before);
  const slash = /^\/([\w-]*)$/.exec(before);
  const trigger = at ?? colon ?? slash;
  const query = trigger?.[1]?.toLocaleLowerCase('tr-TR') ?? '';
  let candidates: Candidate[] = [];
  if (!editing && at) {
    candidates = [
      ...(canMentionEveryone ? (['everyone', 'here'] as const).filter((kind) => kind.startsWith(query)).map((kind) => ({ kind })) : []),
      ...[...users.values()]
        .filter((u) => u.username.startsWith(query) || nameOf(u).toLocaleLowerCase('tr-TR').startsWith(query))
        .sort((a, b) => a.username.localeCompare(b.username))
        .slice(0, 6)
        .map((user) => ({ kind: 'user' as const, user })),
      ...mentionRoles
        .filter((role) => role.name.toLocaleLowerCase('tr-TR').startsWith(query))
        .slice(0, 4)
        .map((role) => ({ kind: 'role' as const, role })),
    ];
  } else if (!editing && colon) {
    candidates = emojis
      .filter((e) => e.name.toLowerCase().includes(query))
      .sort((a, b) => Number(!a.name.toLowerCase().startsWith(query)) - Number(!b.name.toLowerCase().startsWith(query)))
      .slice(0, 8)
      .map((emoji) => ({ kind: 'emoji' as const, emoji }));
  } else if (!editing && slash) {
    candidates = [
      ...builtins.filter((c) => c.name.startsWith(query)).map((command) => ({ kind: 'builtin' as const, command })),
      ...(commands ?? [])
        .filter((c) => c.name.startsWith(query))
        .flatMap((command) => commandLeaves(command).map((leaf) => ({ kind: 'command' as const, command, leaf }))),
    ];
  }

  const insertAt = (insertion: string, start: number, end: number) => {
    changeText(text.slice(0, start) + insertion + text.slice(end), start + insertion.length);
    input.current?.focus();
  };

  const pick = (candidate: Candidate) => {
    if (!trigger) return;
    const start = caret - trigger[1]!.length - 1;
    if (candidate.kind === 'builtin') {
      if (candidate.command.text === 'none') {
        onBuiltin(candidate.command);
        changeText('');
      } else insertAt(`/${candidate.command.name} `, 0, caret);
      return;
    }
    if (candidate.kind === 'command') return onCommand(candidate.command, candidate.leaf);
    const insertion =
      candidate.kind === 'user'
        ? `@${candidate.user.username} `
        : candidate.kind === 'emoji'
          ? `:${candidate.emoji.name}: `
          : candidate.kind === 'role'
            ? `@${candidate.role.name} `
            : `@${candidate.kind} `;
    insertAt(insertion, start, caret);
  };

  const over = text.length - MESSAGE_MAX_LENGTH;
  const sendable = !blocked && over <= 0 && (text.trim().length > 0 || (!editing && hasAttachments));

  return (
    <>
      <Suggestions candidates={candidates} nameOf={nameOf} onPick={pick} />
      <View style={styles.composer}>
        {showAttach && (
          <PressableScale
            scaleTo={0.92}
            accessibilityRole="button"
            accessibilityLabel={t('chat.attachMenu')}
            onPress={() => {
              Keyboard.dismiss();
              onAttach();
            }}
            style={({ pressed }) => [styles.attach, pressed && { backgroundColor: colors.hover }]}
          >
            <Icon name="plus" size={22} color={colors.text} />
          </PressableScale>
        )}
        <View style={styles.inputWrap}>
          <TextInput
            ref={input}
            value={text}
            onChangeText={(value) => changeText(value)}
            onSelectionChange={(e) => {
              const end = e.nativeEvent.selection.end;
              current.current = { ...current.current, caret: end };
              setCaret(end);
            }}
            selectionColor={colors.accent}
            cursorColor={colors.accent}
            accessibilityLabel={placeholder}
            multiline
            style={styles.input}
          />
          {/* A multiline TextInput wraps its placeholder and grows; draw it on one line instead. */}
          {!text && (
            <Text numberOfLines={1} pointerEvents="none" importantForAccessibility="no" style={styles.placeholder}>
              {placeholder}
            </Text>
          )}
          {over > 0 && <Text style={styles.over}>-{over}</Text>}
          {!editing && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('emoji.open')}
              onPress={() => {
                Keyboard.dismiss();
                onEmoji();
              }}
              hitSlop={6}
              style={styles.emojiButton}
            >
              <Icon name="smile" size={22} color={colors.muted} />
            </Pressable>
          )}
        </View>
        {!sendable && !editing && canAttach && (
          <PressableScale
            scaleTo={0.92}
            accessibilityRole="button"
            accessibilityLabel={t('voiceMessage.record')}
            disabled={slowModeWait}
            onPress={() => {
              Keyboard.dismiss();
              onRecord();
            }}
            style={({ pressed }) => [styles.attach, pressed && { backgroundColor: colors.hover }, slowModeWait && { opacity: 0.5 }]}
          >
            <Icon name="mic" size={20} color={colors.text} />
          </PressableScale>
        )}
        {(sendable || editing) && (
          <Animated.View entering={reduced ? undefined : sendAppears}>
            <PressableScale
              scaleTo={0.92}
              accessibilityRole="button"
              accessibilityLabel={editing ? t('actions.save') : t('chat.send')}
              accessibilityState={{ disabled: !sendable }}
              disabled={!sendable}
              onPress={onSend}
              style={({ pressed }) => [styles.send, pressed && { backgroundColor: colors.accentPressed }, !sendable && { opacity: 0.5 }]}
            >
              <Icon name={editing ? 'check' : 'send'} size={20} color={colors.accentFg} />
            </PressableScale>
          </Animated.View>
        )}
      </View>
    </>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    composer: { flexDirection: 'row', alignItems: 'flex-end', gap: space.sm },
    attach: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
    inputWrap: { flex: 1, minHeight: 44, borderRadius: 22, backgroundColor: colors.raised, flexDirection: 'row', alignItems: 'flex-end' },
    input: {
      flex: 1,
      color: colors.text,
      fontSize: font.base,
      fontFamily: fonts.regular,
      maxHeight: 140,
      paddingTop: 11,
      paddingBottom: 11,
      paddingHorizontal: space.lg,
    },
    placeholder: {
      position: 'absolute',
      left: space.lg,
      right: 40 + space.xs,
      top: 11,
      color: colors.faint,
      fontSize: font.base,
      fontFamily: fonts.regular,
    },
    over: { color: colors.danger, fontSize: font.xs, fontFamily: fonts.semibold, padding: space.md },
    send: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' },
    emojiButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  }),
);
