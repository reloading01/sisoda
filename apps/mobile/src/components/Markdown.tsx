import { emoticonsToEmoji, isTextChannelType, relativeRefreshMs, timestampMs, WIKI_LINK_PATTERN, type Me, type MeResponse, type PublicUser, type TimestampStyle } from '@sisoda/shared';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';
import { Alert, toast } from '../dialog';
import { api, errorText, meKey, queryClient, useCurrentUser } from '../api';
import { useAppearance, useMediaAppearance } from '../appearance';
import { memberColors, readableColor, saveToGallery } from '../chat';
import { absoluteUrl, apiUrl } from '../config';
import { formatTimestamp } from '../format';
import i18next from '../i18n';
import { locationFromPath, openLocation } from '../navigation';
import { RoleDot } from '../serverSettings';
import { cachedRoles, displayName, useMembers, useServer, useServers } from '../servers';
import { linkMenu, openLinkMenu, openRoleSheet, roleSheet } from '../sheets';
import { font, fonts, italic, makeStyles, radius, space, useColors, type Palette } from '../theme';
import { findWikiPage, openWikiPage, useWikiPages, wikiPathPattern } from '../wiki';
import { AnimatedImage, Avatar, copyText, Icon, openWeb, shareText, Sheet, SheetGroup, SheetHeader, SheetItem, withHaptics } from './ui';

// On iOS a selectable Text takes the long press for its own Copy callout, which then sits on top of the
// message menu; "Metni kopyala" in that menu copies instead.
const selectable = Platform.OS !== 'ios';

// The chat subset the web renders (apps/web/src/components/messageContent.tsx): bold, italic, underline,
// strike, inline code, code blocks, quotes, headings, "-# " subtext, lists, links, spoilers, mentions,
// timestamps, [[wiki page]] links and custom emoji as :name:.
const inlinePattern = new RegExp(
  [
    new RegExp(`(?<wiki>${WIKI_LINK_PATTERN.source})`),
    /\*\*(?<bold>[\s\S]+?)\*\*/,
    /__(?<underline>[\s\S]+?)__/,
    /\*(?<italic>[^*\s](?:[^*]*[^*\s])?)\*/,
    /\b_(?<italic2>[^_\s](?:[^_]*[^_\s])?)_\b/,
    /~~(?<strike>[\s\S]+?)~~/,
    /\|\|(?<spoiler>[\s\S]+?)\|\|/,
    /`(?<code>[^`\n]+)`/,
    /\[(?<label>[^\]\n]+)\]\((?<href>https?:\/\/[^\s)]+|mailto:[^\s)]+|\/[^\s)]*)\)/,
    /(?<url>https?:\/\/[^\s<]+[^\s<.,:;"')\]!?])/,
    /<@(?<mention>[0-9a-f-]{36})>/,
    /<@&(?<roleMention>[0-9a-f-]{36})>/,
    /(?<everyone>@everyone|@here)\b/,
    /<a?:(?<emoji>[a-zA-Z0-9_]{2,32}):(?<emojiId>[0-9a-f-]{36})>/,
    /<t:(?<timestamp>-?\d{1,13})(?::(?<timestampStyle>[tTdDfFR]))?>/,
  ]
    .map((part) => part.source)
    .join('|'),
);

// Custom emoji id -> image URL, for the server the message is in.
export type EmojiMap = Map<string, string>;

interface Context {
  users: Map<string, PublicUser>;
  emojis: EmojiMap;
  unknown: string;
  emojiSize: number;
  // The server the text is in: [[...]] and page addresses there become wiki chips.
  serverId: string | null;
  nameOf?: ((user: PublicUser) => string) | undefined;
  // Name colors from server roles.
  colors?: Map<string, string> | undefined;
  styles: ReturnType<typeof useStyles>;
  // The account's "play animated emoji" is off.
  stillEmoji: boolean;
  emoticons: boolean;
  onMention?: ((user: PublicUser) => void) | undefined;
  onMentionLongPress?: ((user: PublicUser) => void) | undefined;
  // The author may ping everyone, so @everyone and @here show as mentions rather than plain text.
  everyone: boolean;
  onLink?: ((href: string) => void) | undefined;
}

const imageUrl = /\.(?:png|jpe?g|gif|webp)(?:[?#]|$)/i;

// Saves an image to the gallery: a toast when it worked, an alert when it did not.
export function saveImage(url: string, name: string, contentType?: string) {
  const t = i18next.t.bind(i18next);
  saveToGallery(url, name, contentType).then(
    (saved) =>
      saved
        ? toast(t('chatExtras.gallery.saved'))
        : Alert.alert(t('chatExtras.gallery.failed'), t('chatExtras.gallery.denied')),
    (err: unknown) => {
      console.error('Saving the image failed', err);
      Alert.alert(t('chatExtras.gallery.failed'), errorText(err));
    },
  );
}

// Mounted once in the signed-in layout.
export function LinkMenu() {
  const colors = useColors();
  const { t } = useTranslation();
  const url = linkMenu.use();
  const close = () => linkMenu.set(null);
  const act = (action: (url: string) => unknown) => () => {
    if (url) action(url);
    close();
  };
  return (
    <Sheet visible={url !== null} onClose={close}>
      {url && (
        <>
          <SheetHeader leading={<Icon name="link" size={22} color={colors.muted} />} title={url.replace(/^https?:\/\//, '')} subtitle={t('link.title')} />
          <SheetGroup>
            <SheetItem icon="external" label={t('link.open')} onPress={act(openWeb)} />
            <SheetItem icon="copy" label={t('link.copy')} onPress={act(copyText)} />
            <SheetItem icon="share" label={t('link.share')} onPress={act(shareText)} />
            {imageUrl.test(url) && (
              <SheetItem
                icon="download"
                label={t('chatExtras.gallery.save')}
                onPress={act((u) => saveImage(u, new URL(u).pathname.split('/').pop() ?? 'image'))}
              />
            )}
          </SheetGroup>
        </>
      )}
    </Sheet>
  );
}

// Mounted once in the signed-in layout, like the link menu.
export function RoleSheet() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const roleId = roleSheet.use();
  const role = roleId ? cachedRoles().get(roleId) : undefined;
  const server = useServer(role?.serverId ?? null).data;
  const members = useMembers(role?.serverId ?? null).data;
  const holders = members?.filter((m) => role && m.roleIds.includes(role.id)) ?? [];
  const nameColors = memberColors(members, server?.roles ?? [], useAppearance().roleColors, colors);
  return (
    <Sheet visible={!!role} onClose={() => roleSheet.set(null)}>
      {role && (
        <>
          <SheetHeader
            leading={<RoleDot color={role.color && readableColor(role.color, colors)} size={14} />}
            title={role.name}
            subtitle={members ? t('chatExtras.roleMembers', { count: holders.length }) : null}
          />
          <ScrollView style={styles.roleList}>
            {holders.map((member) => (
              <View key={member.user.id} style={styles.roleMember}>
                <Avatar user={member.user} size={28} />
                <Text numberOfLines={1} style={[styles.roleMemberName, { color: nameColors.get(member.user.id) ?? colors.text }]}>
                  {displayName(member)}
                </Text>
              </View>
            ))}
            {members && holders.length === 0 && <Text style={styles.roleEmpty}>{t('chatExtras.roleNoMembers')}</Text>}
          </ScrollView>
        </>
      )}
    </Sheet>
  );
}

function RoleMention({ roleId }: { roleId: string }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const role = cachedRoles().get(roleId);
  if (!role) return <Text style={styles.deletedRole}>@{t('chatExtras.deletedRole')}</Text>;
  const color = role.color ? readableColor(role.color, colors) : null;
  return (
    <Text
      accessibilityRole="button"
      style={[styles.mention, color ? { color, backgroundColor: `${color}29` } : null]}
      onPress={() => openRoleSheet(role.id)}
    >
      @{role.name}
    </Text>
  );
}

export const linkProps = (url: string) => ({ accessibilityRole: 'link' as const, onPress: () => void openWeb(url), onLongPress: withHaptics(() => openLinkMenu(url)) });

function Spoiler({ children }: { children: ReactNode }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [tapped, setTapped] = useState(false);
  const always = useAppearance().spoilers === 'always';
  const revealed = tapped || always;
  return (
    <Text
      accessibilityRole={revealed ? undefined : 'button'}
      accessibilityLabel={revealed ? undefined : t('chat.spoiler')}
      onPress={() => setTapped(true)}
      style={revealed ? styles.spoilerShown : styles.spoilerHidden}
    >
      {children}
    </Text>
  );
}

const ownHosts = new Set([new URL(apiUrl).host, 'sisoda.app']);

// Shown in this device's time zone; a tap shows the full date.
function Timestamp({ ms, style }: { ms: number; style: TimestampStyle }) {
  const styles = useStyles();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (style !== 'R') return;
    const timer = setTimeout(() => setNow(Date.now()), relativeRefreshMs(ms, now));
    return () => clearTimeout(timer);
  }, [style, ms, now]);
  const full = formatTimestamp(ms, 'F');
  return (
    <Text
      accessibilityLabel={`${formatTimestamp(ms, style, now)} (${full})`}
      onPress={() => toast(full)}
      onLongPress={withHaptics(() => toast(full, true))}
      style={styles.timestamp}
    >
      {formatTimestamp(ms, style, now)}
    </Text>
  );
}

const bareAddress = (text: string) => text.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');

// A [label](url) link whose label isn't the address or its domain asks before leaving, like the web.
function MaskedLink({ label, href, children }: { label: string; href: string; children: ReactNode }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const host = new URL(href).hostname;
  const shown = bareAddress(label);
  const warn = shown !== bareAddress(href) && shown !== host.replace(/^www\./, '') && !ownHosts.has(new URL(href).host) && !me.trustedDomains.includes(host);
  const trust = async () => {
    try {
      const { user } = await api<MeResponse>('/api/users/me/trusted-domains', { method: 'POST', body: { domain: host } });
      queryClient.setQueryData<Me>(meKey, user);
      void openWeb(href);
    } catch (err) {
      Alert.alert(t('chatExtras.leaving.title'), errorText(err));
    }
  };
  const open = () =>
    warn
      ? Alert.alert(t('chatExtras.leaving.title'), t('chatExtras.leaving.text', { url: href }), [
          { text: t('chatExtras.leaving.back'), style: 'cancel' },
          { text: t('chatExtras.leaving.trust', { domain: host }), onPress: () => void trust() },
          { text: t('chatExtras.leaving.visit'), onPress: () => void openWeb(href) },
        ])
      : void openWeb(href);
  return (
    <Text style={styles.link} accessibilityRole="link" onPress={open} onLongPress={withHaptics(() => openLinkMenu(href))}>
      {children}
    </Text>
  );
}

// A bare link to a server channel here, with or without ?message=.
function channelLinkOf(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (!ownHosts.has(url.host) || !/^\/app\/servers\/[\w-]+\/[\w-]+\/?$/.test(url.pathname)) return null;
  const location = locationFromPath(url.pathname);
  return location?.serverId ? { serverId: location.serverId, channelId: location.channelId, message: url.searchParams.has('message') } : null;
}

// Reads as "#name" (or "#name › message") and opens in place when the viewer can see the channel.
function ChannelLink({ url, serverId, channelId, message }: { url: string; serverId: string; channelId: string; message: boolean }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const member = !!useServers().data?.some((s) => s.id === serverId);
  const channel = useServer(member ? serverId : null).data?.channels.find((c) => c.id === channelId);
  return (
    <Text
      style={styles.mention}
      accessibilityRole="link"
      onPress={() => (channel ? openLocation({ serverId, channelId }) : void openWeb(url))}
      onLongPress={withHaptics(() => openLinkMenu(url))}
    >
      {channel ? `${isTextChannelType(channel.type) ? '#' : ''}${channel.name}` : t('chatExtras.unknownChannel')}
      {message && ` › ${t('chatExtras.messageLinkSuffix')}`}
    </Text>
  );
}

function WikiChip({ serverId, page }: { serverId: string; page: { slug: string; title: string } }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Text style={styles.mention} accessibilityRole="link" onPress={() => openWikiPage(serverId, page.slug)}>
      <Icon name="book" size={13} color={colors.muted} /> {page.title}
    </Text>
  );
}

// [[Title]]: a chip when the page exists in this server, else left as typed.
function WikiLink({ serverId, title }: { serverId: string | null; title: string }) {
  const page = findWikiPage(useWikiPages(serverId).data?.pages, title);
  if (!serverId || !page) return <>{`[[${title}]]`}</>;
  return <WikiChip serverId={serverId} page={page} />;
}

// A pasted page address of the server the text is in; other servers' pages stay plain links.
function WikiUrl({ url, serverId, slug, here }: { url: string; serverId: string; slug: string; here: string | null }) {
  const styles = useStyles();
  const page = useWikiPages(here === serverId ? serverId : null).data?.pages.find((p) => p.slug === slug);
  if (page) return <WikiChip serverId={serverId} page={page} />;
  return (
    <Text style={styles.link} {...linkProps(url)}>
      {url}
    </Text>
  );
}

function wikiLinkOf(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const match = ownHosts.has(url.host) ? wikiPathPattern.exec(url.pathname) : null;
  return match ? { serverId: match[1]!, slug: match[2]! } : null;
}

function renderInline(text: string, ctx: Context, keyPrefix: string): ReactNode[] {
  const { styles } = ctx;
  const plain = (value: string) => (ctx.emoticons ? emoticonsToEmoji(value) : value);
  const nodes: ReactNode[] = [];
  let rest = text;
  let index = 0;
  while (rest.length > 0) {
    const match = inlinePattern.exec(rest);
    if (!match?.groups) {
      nodes.push(plain(rest));
      break;
    }
    if (match.index > 0) nodes.push(plain(rest.slice(0, match.index)));
    const g = match.groups;
    const key = `${keyPrefix}.${index++}`;
    const bold = g.bold;
    const italic = g.italic ?? g.italic2;
    const timestamp = g.timestamp === undefined ? null : timestampMs(g.timestamp);
    if (g.wiki !== undefined) nodes.push(<WikiLink key={key} serverId={ctx.serverId} title={g.wiki.slice(2, -2)} />);
    else if (bold !== undefined) nodes.push(<Text key={key} style={styles.bold}>{renderInline(bold, ctx, key)}</Text>);
    else if (g.underline !== undefined) nodes.push(<Text key={key} style={styles.underline}>{renderInline(g.underline, ctx, key)}</Text>);
    else if (g.timestamp !== undefined) {
      nodes.push(timestamp === null ? match[0] : <Timestamp key={key} ms={timestamp} style={(g.timestampStyle as TimestampStyle | undefined) ?? 'f'} />);
    }
    else if (italic !== undefined) nodes.push(<Text key={key} style={styles.italic}>{renderInline(italic, ctx, key)}</Text>);
    else if (g.strike !== undefined) nodes.push(<Text key={key} style={styles.strike}>{renderInline(g.strike, ctx, key)}</Text>);
    else if (g.spoiler !== undefined) nodes.push(<Spoiler key={key}>{renderInline(g.spoiler, ctx, key)}</Spoiler>);
    else if (g.code !== undefined) nodes.push(<Text key={key} style={styles.code}>{g.code}</Text>);
    else if (g.href !== undefined) {
      const { href } = g;
      const { onLink } = ctx;
      nodes.push(
        onLink ? (
          <Text key={key} style={styles.link} accessibilityRole="link" onPress={() => onLink(href)}>
            {g.label}
          </Text>
        ) : /^https?:/.test(href) ? (
          <MaskedLink key={key} label={g.label ?? ''} href={href}>
            {g.label}
          </MaskedLink>
        ) : (
          match[0]
        ),
      );
    } else if (g.url !== undefined) {
      const url = g.url;
      const channel = channelLinkOf(url);
      const wiki = channel ? null : wikiLinkOf(url);
      nodes.push(
        channel ? (
          <ChannelLink key={key} url={url} {...channel} />
        ) : wiki ? (
          <WikiUrl key={key} url={url} here={ctx.serverId} {...wiki} />
        ) : (
          <Text key={key} style={styles.link} {...linkProps(url)}>{url}</Text>
        ),
      );
    } else if (g.mention !== undefined) {
      const user = ctx.users.get(g.mention);
      const color = user && ctx.colors?.get(user.id);
      const { onMention, onMentionLongPress } = ctx;
      nodes.push(
        <Text
          key={key}
          style={[styles.mention, color ? { color } : null]}
          onPress={user && onMention ? () => onMention(user) : undefined}
          onLongPress={user && onMentionLongPress ? withHaptics(() => onMentionLongPress(user)) : undefined}
        >
          @{user ? (ctx.nameOf?.(user) ?? user.username) : ctx.unknown}
        </Text>,
      );
    } else if (g.roleMention !== undefined) {
      nodes.push(<RoleMention key={key} roleId={g.roleMention} />);
    } else if (g.everyone !== undefined) {
      nodes.push(
        ctx.everyone ? (
          <Text key={key} style={ctx.styles.mention}>
            {g.everyone}
          </Text>
        ) : (
          g.everyone
        ),
      );
    } else if (g.emoji !== undefined) {
      // Emoji of servers the viewer isn't in load by id; the API redirects to the file.
      const url = g.emojiId ? (ctx.emojis.get(g.emojiId) ?? `/api/emojis/${g.emojiId}/image`) : undefined;
      nodes.push(
        url ? (
          <AnimatedImage
            key={key}
            uri={absoluteUrl(url)}
            still={ctx.stillEmoji}
            style={{ width: ctx.emojiSize, height: ctx.emojiSize }}
            accessibilityLabel={`:${g.emoji}:`}
          />
        ) : (
          `:${g.emoji}:`
        ),
      );
    }
    rest = rest.slice(match.index + match[0].length);
  }
  return nodes;
}

type Block =
  | { kind: 'text'; text: string }
  | { kind: 'subtext'; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'heading'; text: string; level: 1 | 2 | 3 | 4 }
  | { kind: 'item'; text: string; marker: string }
  | { kind: 'code'; text: string; language: string }
  | { kind: 'rule' }
  | { kind: 'table'; header: string[]; rows: string[][] };

// A light, language-agnostic highlighter: comments, strings, numbers and common keywords.
const codePattern =
  /(?<comment>\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/|--[^\n]*)|(?<string>"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|(?<number>\b\d+(?:\.\d+)?\b)|(?<keyword>\b(?:const|let|var|function|return|if|else|for|while|import|from|export|class|new|async|await|def|in|of|true|false|null|undefined|None|True|False|select|from|where|insert|update|delete|public|private|static|void|int|string|fn|pub|use|type|interface|extends|try|catch|throw)\b)/g;

export function highlight(code: string, language: string, colors: Palette): ReactNode[] {
  if (['text', 'txt', 'plain'].includes(language)) return [code];
  const nodes: ReactNode[] = [];
  let last = 0;
  let index = 0;
  // Hermes leaves `groups` unset on matchAll results, so the loop uses exec.
  codePattern.lastIndex = 0;
  for (let match = codePattern.exec(code); match; match = codePattern.exec(code)) {
    if (match.index > last) nodes.push(code.slice(last, match.index));
    const g = match.groups ?? {};
    const style = { color: g.comment ? colors.faint : g.string ? colors.success : g.number ? colors.warning : colors.accent };
    nodes.push(
      <Text key={index++} style={style}>
        {match[0]}
      </Text>,
    );
    last = match.index + match[0].length;
  }
  if (last < code.length) nodes.push(code.slice(last));
  return nodes;
}

const rulePattern = /^ {0,3}([-*_])(?: *\1){2,} *$/;
const tableDelimiter = /^ *\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/;

// "\|" is a pipe inside a cell.
const tableCells = (line: string) =>
  line
    .trim()
    .replace(/\\\|/g, '\u0000')
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((cell) => cell.trim().replace(/\u0000/g, '|'));

// `wiki`: a wiki page, which also gets #### headings, rules and GFM tables.
function blocks(content: string, wiki: boolean): Block[] {
  const result: Block[] = [];
  const fence = /```([\w+-]*)\n?([\s\S]*?)```/g;
  let last = 0;
  const pushText = (text: string) => {
    let quote: string[] = [];
    let plain: string[] = [];
    const flush = () => {
      if (plain.length) result.push({ kind: 'text', text: plain.join('\n') });
      if (quote.length) result.push({ kind: 'quote', text: quote.join('\n') });
      plain = [];
      quote = [];
    };
    const lines = text.split('\n');
    for (let n = 0; n < lines.length; n++) {
      const line = lines[n]!;
      const next = lines[n + 1];
      const quoted = /^> ?(.*)$/.exec(line);
      const heading = (wiki ? /^(#{1,4}) +(.+)$/ : /^(#{1,3}) +(.+)$/).exec(line);
      const subtext = /^-# +(.+)$/.exec(line);
      const item = /^ {0,3}([-*]|\d{1,3}[.)]) +(.+)$/.exec(line);
      if (quoted) {
        if (plain.length) flush();
        quote.push(quoted[1]!);
      } else if (wiki && rulePattern.test(line)) {
        flush();
        result.push({ kind: 'rule' });
      } else if (wiki && line.includes('|') && next?.includes('|') && tableDelimiter.test(next) && tableCells(next).length === tableCells(line).length) {
        flush();
        const header = tableCells(line);
        const rows: string[][] = [];
        for (n += 2; n < lines.length && lines[n]!.includes('|'); n++) {
          const cells = tableCells(lines[n]!);
          rows.push(header.map((_, i) => cells[i] ?? ''));
        }
        n--;
        result.push({ kind: 'table', header, rows });
      } else if (heading) {
        flush();
        result.push({ kind: 'heading', level: heading[1]!.length as 1 | 2 | 3 | 4, text: heading[2]! });
      } else if (subtext) {
        flush();
        result.push({ kind: 'subtext', text: subtext[1]! });
      } else if (item) {
        flush();
        result.push({ kind: 'item', marker: /\d/.test(item[1]!) ? item[1]!.replace(')', '.') : '•', text: item[2]! });
      } else {
        if (quote.length) flush();
        plain.push(line);
      }
    }
    flush();
  };
  for (const match of content.matchAll(fence)) {
    pushText(content.slice(last, match.index).replace(/^\n|\n$/g, ''));
    result.push({ kind: 'code', language: match[1]!.toLowerCase(), text: match[2]!.replace(/\n$/, '') });
    last = match.index + match[0].length;
  }
  pushText(content.slice(last).replace(/^\n/, ''));
  return result.filter((block) => block.kind === 'code' || block.kind === 'rule' || block.kind === 'table' || block.text.length > 0);
}

function CodeBlock({ code, language, scale }: { code: string; language: string; scale: number }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copy = () =>
    void copyText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  return (
    <View style={styles.codeBlock}>
      <View style={styles.codeHead}>
        <Text numberOfLines={1} style={styles.codeLanguage}>
          {language}
        </Text>
        <Pressable accessibilityRole="button" onPress={copy} style={({ pressed }) => [styles.codeCopy, pressed && { backgroundColor: colors.hover }]}>
          <Text style={styles.codeCopyText}>{copied ? t('chatExtras.code.copied') : t('chatExtras.code.copy')}</Text>
        </Pressable>
      </View>
      <ScrollView horizontal contentContainerStyle={{ padding: space.sm }}>
        <Text selectable={selectable} style={[styles.codeBlockText, { fontSize: font.sm * scale, lineHeight: 19 * scale }]}>
          {highlight(code, language, colors)}
        </Text>
      </ScrollView>
    </View>
  );
}

const customEmojiSource = /<a?:[a-zA-Z0-9_]{2,32}:[0-9a-f-]{36}>/g;
const onlyEmoji = /^(?:\s|<a?:[a-zA-Z0-9_]{2,32}:[0-9a-f-]{36}>|\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|‍|️)+$/u;

// Up to 27 emoji and nothing else: shown large, like the web.
function isJumbo(content: string) {
  if (!onlyEmoji.test(content)) return false;
  const custom = content.match(customEmojiSource)?.length ?? 0;
  const unicode = content.replace(customEmojiSource, '').match(/\p{Extended_Pictographic}/gu)?.length ?? 0;
  return custom + unicode > 0 && custom + unicode <= 27;
}

const headingSizes = { 1: 24, 2: 20, 3: 18, 4: 16 };
const noEmojis: EmojiMap = new Map();

// Columns are as wide as their longest cell, within bounds, so rows line up; the table scrolls sideways.
function Table({ header, rows, ctx, keyPrefix, textStyle, scale }: { header: string[]; rows: string[][]; ctx: Context; keyPrefix: string; textStyle: StyleProp<TextStyle>; scale: number }) {
  const { styles } = ctx;
  const widths = header.map((cell, c) => Math.min(240, Math.max(72, Math.max(cell.length, ...rows.map((row) => row[c]!.length)) * 8 * scale + space.sm * 2)));
  return (
    <ScrollView horizontal style={styles.table} contentContainerStyle={{ flexDirection: 'column' }}>
      {[header, ...rows].map((cells, r) => (
        <View key={r} style={[styles.tableRow, r === 0 ? styles.tableHead : r > 1 && styles.tableDivider]}>
          {cells.map((cell, c) => (
            <Text key={c} selectable={selectable} style={[textStyle, styles.tableCell, { width: widths[c] }, r === 0 && styles.bold]}>
              {renderInline(cell, ctx, `${keyPrefix}.${r}.${c}`)}
            </Text>
          ))}
        </View>
      ))}
    </ScrollView>
  );
}

// A quote's lines, with "-# " lines as subtext like outside quotes.
function quoteInline(text: string, ctx: Context, keyPrefix: string, subtext: StyleProp<TextStyle>) {
  return text.split('\n').flatMap((line, j) => {
    const sub = /^-# +(.+)$/.exec(line);
    const key = `${keyPrefix}.${j}`;
    const nodes = sub ? [<Text key={key} style={subtext}>{renderInline(sub[1]!, ctx, key)}</Text>] : renderInline(line, ctx, key);
    return j === 0 ? nodes : ['\n', ...nodes];
  });
}

export function Markdown({
  content,
  users,
  emojis = noEmojis,
  faded,
  nameOf,
  colors: nameColors,
  suffix,
  onMention,
  onMentionLongPress,
  serverId = null,
  wiki = false,
  everyone = false,
  onLink,
}: {
  content: string;
  users: Map<string, PublicUser>;
  emojis?: EmojiMap;
  faded?: boolean;
  nameOf?: (user: PublicUser) => string;
  colors?: Map<string, string>;
  // Placed inline after the last paragraph, e.g. "(edited)".
  suffix?: ReactNode;
  onMention?: (user: PublicUser) => void;
  onMentionLongPress?: (user: PublicUser) => void;
  serverId?: string | null;
  // A wiki page: document spacing, plus #### headings, rules and tables.
  wiki?: boolean;
  everyone?: boolean;
  // The app's own documents: links open through this, without the leaving warning, and may be mailto: or a path.
  onLink?: (href: string) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const { fontScale: scale, autoplayEmoji, emoticons, bigEmoji } = useMediaAppearance();
  const jumbo = bigEmoji && isJumbo(content);
  const ctx: Context = {
    users,
    emojis,
    unknown: t('chat.unknownUser'),
    emojiSize: (jumbo ? 48 : 22) * scale,
    serverId,
    nameOf,
    colors: nameColors,
    everyone,
    styles,
    stillEmoji: !autoplayEmoji,
    emoticons: emoticons && !wiki,
    onMention,
    onMentionLongPress,
    onLink,
  };
  const parts = blocks(content, wiki);
  const lastKind = parts.at(-1)?.kind;
  const suffixInline = suffix !== undefined && lastKind !== undefined && lastKind !== 'code' && lastKind !== 'rule' && lastKind !== 'table';
  const textStyle = [styles.text, { fontSize: (jumbo ? 40 : font.base) * scale, lineHeight: (jumbo ? 52 : 21) * scale }, faded && { color: colors.muted }];
  return (
    <View style={wiki ? styles.wikiRoot : styles.root}>
      {parts.map((block, i) => {
        if (block.kind === 'code') return <CodeBlock key={i} code={block.text} language={block.language} scale={scale} />;
        if (block.kind === 'rule') return <View key={i} style={styles.rule} />;
        if (block.kind === 'table') {
          return <Table key={i} header={block.header} rows={block.rows} ctx={ctx} keyPrefix={String(i)} textStyle={textStyle} scale={scale} />;
        }
        const subtext = { color: colors.faint, fontSize: font.xs * scale, lineHeight: 16 * scale };
        const inline = block.kind === 'quote' ? quoteInline(block.text, ctx, String(i), subtext) : renderInline(block.text, ctx, String(i));
        const tail = suffixInline && i === parts.length - 1 ? <Text> {suffix}</Text> : null;
        if (block.kind === 'item') {
          return (
            <View key={i} style={styles.item}>
              <Text style={[textStyle, styles.marker]}>{block.marker}</Text>
              <Text selectable={selectable} style={[textStyle, styles.itemText]}>
                {inline}
                {tail}
              </Text>
            </View>
          );
        }
        const heading = block.kind === 'heading' ? headingSizes[block.level] * scale : null;
        return (
          <Text
            key={i}
            selectable={selectable}
            accessibilityRole={heading !== null ? 'header' : undefined}
            style={[
              textStyle,
              block.kind === 'quote' && styles.quote,
              block.kind === 'subtext' && subtext,
              heading !== null && { fontSize: heading, lineHeight: heading * 1.3, fontFamily: heading > 18 * scale ? fonts.bold : fonts.semibold },
            ]}
          >
            {inline}
            {tail}
          </Text>
        );
      })}
      {suffix !== undefined && !suffixInline && <Text>{suffix}</Text>}
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { gap: 2 },
  wikiRoot: { gap: space.sm },
  rule: { height: StyleSheet.hairlineWidth, backgroundColor: colors.fieldBorder, marginVertical: space.xs },
  table: { borderWidth: StyleSheet.hairlineWidth, borderColor: colors.fieldBorder, borderRadius: radius.xl, flexGrow: 0 },
  tableRow: { flexDirection: 'row' },
  tableHead: { backgroundColor: colors.sunken, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.fieldBorder },
  tableDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  tableCell: { paddingHorizontal: space.sm, paddingVertical: space.xs },
  text: { color: colors.text, fontFamily: fonts.regular },
  bold: { fontFamily: fonts.bold },
  italic,
  strike: { textDecorationLine: 'line-through' },
  underline: { textDecorationLine: 'underline' },
  timestamp: { backgroundColor: colors.hover },
  code: { fontFamily: fonts.mono, fontSize: font.sm, backgroundColor: colors.sunken },
  link: { color: colors.text, textDecorationLine: 'underline', textDecorationColor: colors.faint },
  mention: { backgroundColor: colors.accentSoft, color: colors.text, fontFamily: fonts.medium },
  deletedRole: { backgroundColor: colors.hover, color: colors.muted, fontFamily: fonts.medium },
  roleList: { maxHeight: 360 },
  roleMember: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.sm },
  roleMemberName: { flex: 1, fontFamily: fonts.medium, fontSize: font.base },
  roleEmpty: { color: colors.faint, fontFamily: fonts.regular, paddingHorizontal: space.lg, paddingVertical: space.sm },
  spoilerHidden: { backgroundColor: colors.faint, color: colors.faint },
  spoilerShown: { backgroundColor: colors.hover },
  quote: { color: colors.muted, borderLeftWidth: 3, borderLeftColor: colors.fieldBorder, paddingLeft: space.sm },
  item: { flexDirection: 'row', gap: space.sm, paddingLeft: space.xs },
  marker: { color: colors.muted, minWidth: 14 },
  itemText: { flex: 1, minWidth: 0 },
  codeBlock: { backgroundColor: colors.sunken, borderColor: colors.border, borderWidth: 1, borderRadius: radius.xl, marginVertical: 2, overflow: 'hidden' },
  codeHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingLeft: space.sm, borderBottomWidth: 1, borderBottomColor: colors.border },
  codeLanguage: { flex: 1, color: colors.faint, fontFamily: fonts.mono, fontSize: font.xs },
  codeCopy: { minHeight: 36, justifyContent: 'center', paddingHorizontal: space.md },
  codeCopyText: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium },
  codeBlockText: { color: colors.text, fontFamily: fonts.mono },
}));
