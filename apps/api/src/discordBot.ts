import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type { DiscordGuildChannel } from '@sisoda/shared';
import { prisma, redis } from './db.ts';
import { env } from './env.ts';
import { ApiError } from './errors.ts';

// The Sisoda Discord bot: OAuth2 "add bot" flow and the REST calls that read message history.
export const botEnabled = () => !!(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET && env.DISCORD_BOT_TOKEN);
const botRedirectUri = () => `${env.PUBLIC_URL}/api/discord-bot/callback`;

const VIEW_CHANNEL = 1n << 10n;
const READ_MESSAGE_HISTORY = 1n << 16n;
const ADMINISTRATOR = 1n << 3n;
const BOT_PERMISSIONS = VIEW_CHANNEL | READ_MESSAGE_HISTORY;
const RATE_LIMIT_MAX_WAIT_MS = 60_000;

const botUnavailable = () =>
  new ApiError(409, 'CONFLICT', 'Sisoda botu bu Discord sunucusuna erişemiyor. Bağlantıyı kaldırıp yeniden bağla.');
const discordDown = () => new ApiError(502, 'INTERNAL', "Discord'a şu an ulaşılamıyor. Biraz sonra tekrar dene.");

export function authorizeUrl(state: string) {
  const query = new URLSearchParams({
    client_id: env.DISCORD_CLIENT_ID,
    scope: 'bot',
    permissions: BOT_PERMISSIONS.toString(),
    response_type: 'code',
    redirect_uri: botRedirectUri(),
    state,
  });
  return `https://discord.com/oauth2/authorize?${query}`;
}

const guildSchema = z.object({ id: z.string().regex(/^\d{1,20}$/), name: z.string(), icon: z.string().nullish() });

// The code proves which guild the bot was added to; Discord only lets people with Manage Server add bots.
export async function exchangeBotCode(code: string) {
  const response = await fetch(`${env.DISCORD_API_URL}/oauth2/token`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${env.DISCORD_CLIENT_ID}:${env.DISCORD_CLIENT_SECRET}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: botRedirectUri() }),
    signal: AbortSignal.timeout(10_000),
    redirect: 'error',
  }).catch(() => {
    throw discordDown();
  });
  const guild = response.ok ? guildSchema.safeParse(((await response.json()) as { guild?: unknown }).guild) : null;
  if (!guild?.success) throw new ApiError(400, 'VALIDATION', 'Discord bağlantısı tamamlanamadı. Yeniden dene.');
  return guild.data;
}

// Requests go out one after another within a worker; a bucket that is used up or a 429 holds back the
// next request on every worker (the bot token's limits are shared).
const holdKey = 'discord-bot:hold-until';
let queue = Promise.resolve();

const holdUntil = (at: number) => redis.set(holdKey, String(at), 'PX', Math.max(1, at - Date.now()));

async function send(path: string, method: string) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const wait = Number((await redis.get(holdKey)) ?? 0) - Date.now();
    if (wait > 0) await sleep(wait);
    const response = await fetch(`${env.DISCORD_API_URL}${path}`, {
      method,
      headers: { authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, 'user-agent': `DiscordBot (${env.PUBLIC_URL}, 1)` },
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    });
    if (response.headers.get('x-ratelimit-remaining') === '0') {
      await holdUntil(Date.now() + Number(response.headers.get('x-ratelimit-reset-after') ?? 1) * 1000);
    }
    if (response.status !== 429) return response;
    const body = (await response.json().catch(() => ({}))) as { retry_after?: number };
    const retryMs = Math.ceil(Number(body.retry_after ?? response.headers.get('retry-after') ?? 1) * 1000);
    if (retryMs > RATE_LIMIT_MAX_WAIT_MS) break;
    await holdUntil(Date.now() + retryMs);
  }
  throw discordDown();
}

export function botRequest(path: string, method = 'GET') {
  const result = queue.then(() => send(path, method));
  queue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function botGet<T>(path: string, schema: z.ZodType<T>) {
  const response = await botRequest(path).catch(() => {
    throw discordDown();
  });
  if ([401, 403, 404].includes(response.status)) throw botUnavailable();
  if (!response.ok) throw discordDown();
  return schema.parse(await response.json());
}

const overwriteSchema = z.object({ id: z.string(), type: z.number(), allow: z.string(), deny: z.string() });
const channelSchema = z.object({
  id: z.string(),
  type: z.number(),
  name: z.string().default(''),
  position: z.number().default(0),
  parent_id: z.string().nullish(),
  permission_overwrites: z.array(overwriteSchema).default([]),
});
const rolesSchema = z.array(z.object({ id: z.string(), name: z.string(), permissions: z.string() }));

let botUserId: string | null = null;
async function botId() {
  botUserId ??= (await botGet('/users/@me', z.object({ id: z.string() }))).id;
  return botUserId;
}

// Discord's permission order: @everyone, then the member's roles, then channel overwrites (everyone, roles, member).
function canRead(channel: z.infer<typeof channelSchema>, guildId: string, base: bigint, roleIds: Set<string>, userId: string) {
  if (base & ADMINISTRATOR) return true;
  let permissions = base;
  const overwrites = channel.permission_overwrites;
  const apply = (list: z.infer<typeof overwriteSchema>[]) => {
    const deny = list.reduce((all, o) => all | BigInt(o.deny), 0n);
    const allow = list.reduce((all, o) => all | BigInt(o.allow), 0n);
    permissions = (permissions & ~deny) | allow;
  };
  apply(overwrites.filter((o) => o.id === guildId));
  apply(overwrites.filter((o) => o.type === 0 && roleIds.has(o.id)));
  apply(overwrites.filter((o) => o.type === 1 && o.id === userId));
  return (permissions & BOT_PERMISSIONS) === BOT_PERMISSIONS;
}

export async function guildLookup(guildId: string) {
  const userId = await botId();
  const [channels, roles, member] = await Promise.all([
    botGet(`/guilds/${guildId}/channels`, z.array(channelSchema)),
    botGet(`/guilds/${guildId}/roles`, rolesSchema),
    botGet(`/guilds/${guildId}/members/${userId}`, z.object({ roles: z.array(z.string()) })),
  ]);
  const permissionsOf = new Map(roles.map((r) => [r.id, BigInt(r.permissions)]));
  const roleIds = new Set(member.roles);
  const base = [guildId, ...member.roles].reduce((all, id) => all | (permissionsOf.get(id) ?? 0n), 0n);
  const categories = new Map(channels.filter((c) => c.type === 4).map((c) => [c.id, c]));
  const readable: DiscordGuildChannel[] = channels
    .filter((c) => (c.type === 0 || c.type === 5) && canRead(c, guildId, base, roleIds, userId))
    .sort((a, b) => {
      const pa = a.parent_id ? (categories.get(a.parent_id)?.position ?? -1) : -1;
      const pb = b.parent_id ? (categories.get(b.parent_id)?.position ?? -1) : -1;
      return pa - pb || a.position - b.position;
    })
    .map((c) => ({
      id: c.id,
      name: c.name,
      type: c.type === 5 ? 'ANNOUNCEMENT' : 'TEXT',
      category: (c.parent_id && categories.get(c.parent_id)?.name) || null,
    }));
  return {
    readable,
    channelNames: new Map(channels.map((c) => [c.id, c.name])),
    roleNames: new Map(roles.map((r) => [r.id, r.name])),
  };
}

// Another Sisoda server may have linked the same Discord server; the bot stays for it. A 404 means the
// bot already left (or was kicked), which is the goal anyway.
export async function leaveIfUnused(guildId: string) {
  if (!botEnabled() || (await prisma.discordGuildLink.count({ where: { guildId } })) > 0) return;
  const response = await botRequest(`/users/@me/guilds/${guildId}`, 'DELETE');
  if (!response.ok && response.status !== 404) throw discordDown();
}
