import { createHash } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import {
  automodRuleSchema,
  MENTION_PATTERN,
  ROLE_MENTION_PATTERN,
  Permission,
  type AutoModRule,
  type AutoModRuleType,
  type EmbedInput,
} from '@sisoda/shared';
import { audit } from './audit.ts';
import { overLimit, prisma } from './db.ts';
import type { StoredEmbed } from './embeds.ts';
import { env } from './env.ts';
import { ApiError } from './errors.ts';
import type { AutoModRule as AutoModRuleRow, Prisma } from './generated/prisma/client.ts';
import { can, getAuthz, permissionsIn } from './permissions.ts';
import { io } from './realtime.ts';
import { emitMessage, messageInclude, toMessages } from './routes/messages.ts';
import { timeoutMember } from './routes/moderation.ts';

const DEFAULT_NOTICE = 'Mesajın sunucunun AutoMod kurallarına takıldı.';
const ALERT_CONTENT_MAX = 1000;

export function toAutoModRule(row: AutoModRuleRow): AutoModRule {
  const data = automodRuleSchema.parse({
    name: row.name,
    type: row.type,
    enabled: row.enabled,
    config: row.config,
    actions: row.actions,
    exemptRoleIds: row.exemptRoleIds,
    exemptChannelIds: row.exemptChannelIds,
  });
  return { ...data, id: row.id, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

// Text is lowercased twice: Turkish rules (I→ı, İ→i) and the root locale (I→i), so "KÖTÜ" and
// "LINK" both match; a keyword hits when either lowercased form contains it.
const folds = [(text: string) => text.toLocaleLowerCase('tr'), (text: string) => text.toLowerCase()];

interface Pattern {
  raw: string;
  // One per fold.
  cores: string[];
  openStart: boolean;
  openEnd: boolean;
}

const toPattern = (raw: string): Pattern => {
  const core = raw.replace(/^\*|\*$/g, '');
  return { raw, cores: folds.map((fold) => fold(core)), openStart: raw.startsWith('*'), openEnd: raw.endsWith('*') };
};

type CompiledRule = AutoModRule & { patterns: Pattern[]; allowPatterns: Pattern[]; domains: string[] };

function compile(rule: AutoModRule): CompiledRule {
  return {
    ...rule,
    patterns: rule.type === 'KEYWORD' ? rule.config.keywords.map(toPattern) : [],
    allowPatterns: rule.type === 'KEYWORD' ? rule.config.allow.map(toPattern) : [],
    domains: rule.type === 'LINK' ? rule.config.allowedDomains.map((domain) => new URL(`http://${domain}`).hostname) : [],
  };
}

// Same lifetime as the permission cache: rule changes invalidate explicitly on every worker, the TTL
// bounds anything missed.
const CACHE_TTL_MS = 30_000;
const cache = new Map<string, { value: Promise<CompiledRule[]>; expires: number }>();

io.on('automod:invalidate', (serverId) => cache.delete(serverId));

export function invalidateAutoMod(serverId: string) {
  cache.delete(serverId);
  io.serverSideEmit('automod:invalidate', serverId);
}

function enabledRules(serverId: string) {
  const cached = cache.get(serverId);
  if (cached && cached.expires > Date.now()) return cached.value;
  const value = prisma.autoModRule
    .findMany({ where: { serverId, enabled: true }, orderBy: { id: 'asc' } })
    .then((rows) => rows.map((row) => compile(toAutoModRule(row))));
  cache.set(serverId, { value, expires: Date.now() + CACHE_TTL_MS });
  value.catch(() => cache.delete(serverId));
  return value;
}

const WORD_CHAR = /[\p{L}\p{N}_]/u;
const isWordChar = (char: string | undefined) => char !== undefined && WORD_CHAR.test(char);

// Start and end of every occurrence that sits on word boundaries (unless the side is a wildcard).
function* occurrences(text: string, pattern: Pattern, fold: number) {
  const core = pattern.cores[fold] ?? '';
  for (let i = text.indexOf(core); i !== -1; i = text.indexOf(core, i + 1)) {
    const end = i + core.length;
    if ((pattern.openStart || !isWordChar(text[i - 1])) && (pattern.openEnd || !isWordChar(text[end]))) yield [i, end] as const;
  }
}

function matchedKeyword(rule: CompiledRule, folded: string[]) {
  for (const pattern of rule.patterns) {
    for (const [fold, text] of folded.entries()) {
      for (let [start, end] of occurrences(text, pattern, fold)) {
        while (start > 0 && isWordChar(text[start - 1])) start--;
        while (end < text.length && isWordChar(text[end])) end++;
        const word = text.slice(start, end);
        if (!rule.allowPatterns.some((allow) => !occurrences(word, allow, fold).next().done)) return pattern.raw;
      }
    }
  }
  return null;
}

// What the web client turns into links (GFM autolinks): http(s):// and www. addresses.
const LINK_PATTERN = /(?:https?:\/\/|\bwww\.)[^\s<>()]+/giu;
const INVITE_PATH = /^\/(?:invite|davet)\/([\w-]{1,64})\/?$/i;
const ownHost = new URL(env.PUBLIC_URL).hostname;

async function matchedLink(rule: CompiledRule & { type: 'LINK' }, serverId: string, content: string) {
  for (const [match] of content.matchAll(LINK_PATTERN)) {
    // Trailing punctuation ends the sentence, not the link (as in GFM autolinks).
    const raw = match.replace(/[.,:;!?'"*_~]+$/, '');
    let url: URL;
    try {
      url = new URL(raw.toLowerCase().startsWith('www.') ? `http://${raw}` : raw);
    } catch {
      continue;
    }
    const host = url.hostname;
    if (host === ownHost) {
      const code = INVITE_PATH.exec(url.pathname)?.[1]?.toLowerCase();
      if (!rule.config.blockInvites || !code) continue;
      const invite = await prisma.invite.findUnique({ where: { code }, select: { serverId: true } });
      if (invite && invite.serverId !== serverId) return raw;
    } else if (rule.config.blockLinks && !rule.domains.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
      return host;
    }
  }
  return null;
}

function mentionCount(rule: CompiledRule & { type: 'MENTION_SPAM' }, content: string) {
  const users = new Set([...content.matchAll(MENTION_PATTERN), ...content.matchAll(ROLE_MENTION_PATTERN)].map((match) => match[1]));
  if (!rule.config.countEveryone) return users.size;
  const text = content.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  return users.size + ['everyone', 'here'].filter((kind) => new RegExp(`(^|\\s)@${kind}\\b`).test(text)).length;
}

// Every attempt counts, blocked ones included, so someone who keeps spamming stays blocked.
async function spamHit(rule: CompiledRule & { type: 'SPAM' }, userId: string, content: string) {
  const { duplicates, rate } = rule.config;
  const normalized = content.toLocaleLowerCase('tr').replace(/\s+/g, ' ');
  const digest = createHash('sha256').update(normalized).digest('hex').slice(0, 32);
  const repeated =
    !!duplicates && normalized !== '' && (await overLimit(`automod:dup:${rule.id}:${userId}:${digest}`, duplicates.max, duplicates.seconds * 1000));
  const tooFast = !!rate && (await overLimit(`automod:rate:${rule.id}:${userId}`, rate.max, rate.seconds * 1000));
  if (repeated) return 'duplicates';
  return tooFast ? 'rate' : null;
}

// send: every rule. edit: rules about the content. text: keywords and links only (webhook
// messages, thread names), where there is no member to count messages or mentions for.
type AutoModScope = 'send' | 'edit' | 'text';
const scopeTypes: Record<AutoModScope, AutoModRuleType[]> = {
  send: ['KEYWORD', 'LINK', 'MENTION_SPAM', 'SPAM'],
  edit: ['KEYWORD', 'LINK', 'MENTION_SPAM'],
  text: ['KEYWORD', 'LINK'],
};

export const embedTexts = (embeds: EmbedInput[] | undefined) =>
  (embeds ?? []).flatMap((e) => [e.title, e.description, e.author?.name, e.footer?.text, ...(e.fields ?? []).flatMap((f) => [f.name, f.value])]).filter(
    (text): text is string => !!text,
  );

type Author = { userId: string } | { webhookName: string };

interface Trigger {
  rule: CompiledRule;
  match: string | null;
}

// Server channels only. Throws AUTOMOD_BLOCKED when a triggered rule blocks; alerts, timeouts and
// audit entries are written first either way.
export async function enforceAutoMod(
  channel: { id: string; serverId: string | null; parentId: string | null },
  author: Author,
  texts: string[],
  scope: AutoModScope,
  log: FastifyBaseLogger,
) {
  const { serverId } = channel;
  if (!serverId) return;
  const rules = (await enabledRules(serverId)).filter((rule) => scopeTypes[scope].includes(rule.type));
  if (rules.length === 0) return;
  const userId = 'userId' in author ? author.userId : null;
  let roleIds: string[] = [];
  if (userId) {
    const authz = await getAuthz(serverId);
    const perms = authz ? permissionsIn(authz, userId) : 0n;
    if (can(perms, Permission.ADMINISTRATOR) || can(perms, Permission.MANAGE_SERVER)) return;
    roleIds = authz?.members.get(userId)?.roleIds ?? [];
  }
  const channelIds = [channel.id, channel.parentId].filter((id): id is string => !!id);
  const content = texts.filter(Boolean).join('\n');
  const folded = folds.map((fold) => fold(content));

  const triggers: Trigger[] = [];
  for (const rule of rules) {
    if (rule.exemptChannelIds.some((id) => channelIds.includes(id)) || rule.exemptRoleIds.some((id) => roleIds.includes(id))) continue;
    let match: string | null = null;
    let hit = false;
    if (rule.type === 'KEYWORD') {
      match = matchedKeyword(rule, folded);
      hit = match !== null;
    } else if (rule.type === 'LINK') {
      match = await matchedLink(rule, serverId, content);
      hit = match !== null;
    } else if (rule.type === 'MENTION_SPAM') {
      const count = mentionCount(rule, content);
      hit = count > rule.config.maxMentions;
      match = String(count);
    } else if (userId) {
      match = await spamHit(rule, userId, content);
      hit = match !== null;
    }
    if (hit) triggers.push({ rule, match });
  }
  if (triggers.length === 0) return;

  const { name: channelName } = await prisma.channel.findUniqueOrThrow({ where: { id: channel.id }, select: { name: true } });
  for (const trigger of triggers) {
    // A failed alert or timeout must not let a blocked message through.
    await runActions(serverId, { id: channel.id, name: channelName }, author, content, trigger, log).catch((err: unknown) =>
      log.error({ err, ruleId: trigger.rule.id }, 'automod action failed'),
    );
  }
  const blocking = triggers.find((t) => t.rule.actions.block);
  if (blocking) throw new ApiError(403, 'AUTOMOD_BLOCKED', blocking.rule.actions.notice ?? DEFAULT_NOTICE);
}

async function runActions(
  serverId: string,
  channel: { id: string; name: string },
  author: Author,
  content: string,
  { rule, match }: Trigger,
  log: FastifyBaseLogger,
) {
  const userId = 'userId' in author ? author.userId : null;
  // No message content: the audit log is readable by people who may not see this channel.
  await audit(serverId, userId, 'AUTOMOD_BLOCK', rule.id, {
    name: rule.name,
    ruleType: rule.type,
    channelId: channel.id,
    channelName: channel.name,
    match,
    blocked: rule.actions.block,
    webhookName: 'webhookName' in author ? author.webhookName : null,
  });
  if (rule.actions.alertChannelId) await postAlert(serverId, rule.actions.alertChannelId, channel, author, content, rule, match, log);
  if (rule.actions.timeoutMinutes && userId) {
    const minutes = rule.actions.timeoutMinutes;
    const authz = await getAuthz(serverId);
    const current = authz?.members.get(userId)?.timeoutUntil ?? null;
    const until = new Date(Date.now() + minutes * 60_000);
    if (current && current >= until) return;
    await timeoutMember(serverId, userId, until, log);
    await audit(serverId, userId, 'AUTOMOD_TIMEOUT', userId, { name: rule.name, minutes, until: until.toISOString() });
  }
}

// Posted as AutoMod (like a webhook message: no author, no pings); the content sits in a spoiler.
async function postAlert(
  serverId: string,
  alertChannelId: string,
  channel: { id: string; name: string },
  author: Author,
  content: string,
  rule: CompiledRule,
  match: string | null,
  log: FastifyBaseLogger,
) {
  const target = await prisma.channel.findFirst({
    where: { id: alertChannelId, serverId, type: 'TEXT' },
    select: { id: true, type: true, serverId: true, userLimit: true, slowModeSeconds: true, parentId: true, archivedAt: true, ownerId: true },
  });
  if (!target) {
    log.warn({ ruleId: rule.id, alertChannelId }, 'automod alert channel is gone');
    return;
  }
  if (target.archivedAt) {
    log.warn({ ruleId: rule.id, alertChannelId }, 'automod alert channel is archived');
    return;
  }
  const quoted = content.slice(0, ALERT_CONTENT_MAX).replaceAll('||', '| |');
  const embed: StoredEmbed = {
    title: `AutoMod: ${rule.name}`,
    description: quoted ? `||${quoted}||` : null,
    url: null,
    color: null,
    author: null,
    fields: [
      { name: 'Gönderen', value: 'userId' in author ? `<@${author.userId}>` : author.webhookName, inline: true },
      { name: 'Kanal', value: `#${channel.name}`, inline: true },
      ...(match ? [{ name: 'Eşleşen', value: match, inline: true }] : []),
    ],
    image: null,
    thumbnail: null,
    footer: { text: rule.actions.block ? 'Mesaj engellendi.' : 'Mesaj gönderildi.', iconKey: null },
    timestamp: null,
  };
  const row = await prisma.message.create({
    data: { channelId: target.id, authorId: null, webhookName: 'AutoMod', content: '', richEmbeds: [embed] as unknown as Prisma.InputJsonValue },
    include: messageInclude,
  });
  const [message] = await toMessages([row], null);
  if (!message) throw new Error('message serialization failed');
  await emitMessage('message:created', { ...target, lockedAt: null, nsfw: false, archived: false, recipientIds: [], permissions: 0n, authz: null, block: null }, message);
}
