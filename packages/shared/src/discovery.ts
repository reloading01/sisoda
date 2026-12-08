import { z } from 'zod';
import type { PublicUser } from './auth.js';
import type { AutoModRuleData } from './automod.js';
import { DEFAULT_EVERYONE_PERMISSIONS, MODERATOR_PERMISSIONS, Permission } from './permissions.js';
import type { ChannelType, ServerSummary, ServerTemplate } from './servers.js';

// Server templates: a copy of a server's structure, never its content or people.
// Roles are lowest first and roles[0] is the default role; overwrites and AutoMod exemptions point
// at roles by index. Channels are numbered in order: top-level channels, then each category's.
export interface TemplateOverwrite {
  role: number;
  allow: string;
  deny: string;
}
export interface TemplateRole {
  name: string;
  color: string | null;
  permissions: string;
  hoist: boolean;
}
export interface TemplateChannel {
  name: string;
  type: ChannelType;
  topic: string | null;
  slowModeSeconds: number;
  userLimit: number;
  overwrites: TemplateOverwrite[];
}
export interface TemplateCategory {
  name: string;
  overwrites: TemplateOverwrite[];
  channels: TemplateChannel[];
}
export type TemplateAutoModRule = Omit<AutoModRuleData, 'exemptRoleIds' | 'exemptChannelIds' | 'actions'> & {
  actions: Omit<AutoModRuleData['actions'], 'alertChannelId'> & { alertChannel: number | null };
  exemptRoles: number[];
  exemptChannels: number[];
};
export interface TemplateSnapshot {
  roles: TemplateRole[];
  channels: TemplateChannel[];
  categories: TemplateCategory[];
  rulesText: string | null;
  automodRules: TemplateAutoModRule[];
}

export const TEMPLATE_DESCRIPTION_MAX = 200;
export const templateDetailsSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, { error: 'Şablon adı en az 2 karakter olmalı.' })
    .max(60, { error: 'Şablon adı en fazla 60 karakter olabilir.' }),
  description: z
    .string()
    .trim()
    .max(TEMPLATE_DESCRIPTION_MAX, { error: `Açıklama en fazla ${TEMPLATE_DESCRIPTION_MAX} karakter olabilir.` })
    .transform((text) => text || null)
    .nullable(),
});
export const updateTemplateSchema = templateDetailsSchema
  .partial()
  .refine((value) => Object.values(value).some((v) => v !== undefined), { error: 'Değişiklik yok.' });

// What a template preview shows: the outline, not permission bits or AutoMod word lists.
export interface TemplateOutline {
  roles: { name: string; color: string | null }[];
  channels: { name: string; type: ChannelType }[];
  categories: { name: string; channels: { name: string; type: ChannelType }[] }[];
  rulesText: string | null;
  automodRuleCount: number;
}

// GET/POST/PATCH /api/servers/:serverId/template (MANAGE_SERVER)
export interface ServerTemplateInfo {
  code: string;
  name: string;
  description: string | null;
  usageCount: number;
  createdAt: string;
  syncedAt: string;
}
export interface ServerTemplateResponse {
  template: ServerTemplateInfo | null;
}
// GET /api/templates/:code (any signed-in user)
export interface TemplatePreview extends ServerTemplateInfo {
  outline: TemplateOutline;
}
export interface TemplatePreviewResponse {
  template: TemplatePreview;
}
// GET /api/discord-templates/:code: a Discord server template's layout, before a server is made from it.
export interface DiscordTemplatePreviewResponse {
  template: { code: string; name: string; description: string | null; outline: TemplateOutline };
}

// Discord message history: a DiscordChatExporter JSON file (one channel) copied into a text channel.
export const DISCORD_IMPORT_MAX_BYTES = 50 * 1024 * 1024;
export const DISCORD_IMPORT_MAX_MESSAGES = 100_000;
export type DiscordImportStatus = 'PENDING' | 'RUNNING' | 'DONE' | 'FAILED';
// NOT_EXPORT: not a DiscordChatExporter JSON file; CHANNEL_GONE: the target channel was deleted;
// NO_ACCESS: the bot can't read the Discord channel (any more); UNLINKED: the Discord server was unlinked.
export type DiscordImportError = 'NOT_EXPORT' | 'CHANNEL_GONE' | 'NO_ACCESS' | 'UNLINKED' | 'INTERNAL';

export interface DiscordImport {
  id: string;
  // FILE: an uploaded export; BOT: read from the linked Discord server by the Sisoda bot.
  source: 'FILE' | 'BOT';
  // Null once the target channel is deleted.
  channelId: string | null;
  status: DiscordImportStatus;
  fileName: string;
  fileSize: number;
  // The Discord channel name read from the file.
  sourceChannel: string | null;
  // Share of the file (or, for the bot, of the channel's lifetime) read so far, 0 to 100.
  progress: number;
  imported: number;
  // Already in the channel from an earlier upload of the same export.
  duplicates: number;
  skipped: number;
  // Stopped at DISCORD_IMPORT_MAX_MESSAGES.
  limitReached: boolean;
  error: DiscordImportError | null;
  createdAt: string;
  finishedAt: string | null;
}

// GET /api/servers/:serverId/discord-imports -> the latest imports, newest first (MANAGE_SERVER).
// POST /api/servers/:serverId/discord-imports (multipart: channelId, then file) -> 202 { import };
// 409 while another import of this server is pending or running.
export interface DiscordImportsResponse {
  imports: DiscordImport[];
}
export interface DiscordImportResponse {
  import: DiscordImport;
}

// The Sisoda Discord bot. enabled is false when the deployment has no bot configured.
// GET /api/servers/:serverId/discord-link (MANAGE_SERVER) -> DiscordLinkResponse
// POST /api/servers/:serverId/discord-link/authorize -> { url }: Discord's "add bot" page, valid for 10 minutes.
// Discord sends the browser to GET /api/discord-bot/callback, which hands code and state to the settings page;
// the page then POSTs them to /api/servers/:serverId/discord-link (same signed-in manager) -> DiscordLinkResponse.
// DELETE /api/servers/:serverId/discord-link -> 204; the bot leaves the Discord server.
// GET /api/servers/:serverId/discord-link/channels -> the Discord channels the bot can read.
// POST /api/servers/:serverId/discord-link/imports -> 202 DiscordImportsResponse, one import per channel.
export interface DiscordGuildLinkInfo {
  guildId: string;
  guildName: string;
  iconUrl: string | null;
  linkedAt: string;
}
export interface DiscordLinkResponse {
  enabled: boolean;
  link: DiscordGuildLinkInfo | null;
}
export interface DiscordAuthorizeResponse {
  url: string;
}
export const discordLinkSchema = z.object({
  code: z.string().min(1).max(200),
  state: z.string().regex(/^[0-9a-f]{64}$/),
});
export interface DiscordGuildChannel {
  id: string;
  name: string;
  type: 'TEXT' | 'ANNOUNCEMENT';
  category: string | null;
}
export interface DiscordGuildChannelsResponse {
  channels: DiscordGuildChannel[];
}
// target: an existing text channel of this server, or "new": a channel named after the Discord one inside the
// category named like its Discord category (made if missing; a same-named channel already there is reused).
export const discordBotImportSchema = z.object({
  channels: z
    .array(z.object({ discordChannelId: z.string().regex(/^\d{1,20}$/), target: z.union([z.literal('new'), z.uuid()]) }))
    .min(1)
    .max(100),
});

const announcementsDeny = (Permission.SEND_MESSAGES | Permission.CREATE_THREADS).toString();

const text = (name: string, topic: string | null = null, overwrites: TemplateOverwrite[] = []): TemplateChannel => ({
  name,
  type: 'TEXT',
  topic,
  slowModeSeconds: 0,
  userLimit: 0,
  overwrites,
});
const voice = (name: string, userLimit = 0): TemplateChannel => ({ name, type: 'VOICE', topic: null, slowModeSeconds: 0, userLimit, overwrites: [] });
// Read-only for everyone but the roles that may manage messages.
const announcements = (topic: string) => text('duyurular', topic, [{ role: 0, allow: '0', deny: announcementsDeny }]);

const starterRoles: TemplateRole[] = [
  { name: 'everyone', color: null, permissions: DEFAULT_EVERYONE_PERMISSIONS.toString(), hoist: false },
  { name: 'Moderatör', color: '#7fa88f', permissions: MODERATOR_PERMISSIONS.toString(), hoist: true },
  { name: 'Yönetici', color: '#7f9bbd', permissions: Permission.ADMINISTRATOR.toString(), hoist: true },
];

const starter = (categories: TemplateCategory[], roles = starterRoles): TemplateSnapshot => ({
  roles,
  channels: [],
  categories,
  rulesText: null,
  automodRules: [],
});
const category = (name: string, channels: TemplateChannel[]): TemplateCategory => ({ name, overwrites: [], channels });

// Starting layouts offered when creating a server; their names and hints come from the web locales.
export const starterTemplates = {
  custom: starter([category('Metin kanalları', [text('genel')]), category('Ses kanalları', [voice('Genel')])]),
  friends: starter([
    category('Metin kanalları', [text('genel'), text('fotoğraflar', 'Ortak anılar ve ekran görüntüleri'), text('planlar', 'Buluşmalar, tarihler, kim geliyor')]),
    category('Ses kanalları', [voice('Sohbet'), voice('Oyun')]),
  ]),
  gaming: starter(
    [
      category('Bilgi', [announcements('Turnuvalar, güncellemeler ve sunucu haberleri')]),
      category('Metin kanalları', [text('genel'), text('klipler', 'En iyi anlarını paylaş'), text('takım-arama', 'Oyun, rütbe ve saat yaz, takımını bul')]),
      category('Ses kanalları', [voice('Lobi'), voice('Takım 1', 5), voice('Takım 2', 5)]),
    ],
    [...starterRoles.slice(0, 1), { name: 'Oyuncu', color: '#c9a36b', permissions: '0', hoist: false }, ...starterRoles.slice(1)],
  ),
  study: starter([
    category('Metin kanalları', [text('genel'), text('kaynaklar', 'Notlar, kitaplar ve faydalı linkler'), text('sorular', 'Takıldığın yeri sor')]),
    category('Ses kanalları', [voice('Çalışma odası'), voice('Mola')]),
  ]),
  community: starter([
    category('Bilgi', [announcements('Topluluktan haberler ve duyurular'), text('tanışma', 'Kendini kısaca tanıt')]),
    category('Metin kanalları', [text('genel'), text('etkinlikler', 'Buluşma ve etkinlik planları'), text('öneriler', 'Topluluk için fikirlerin')]),
    category('Ses kanalları', [voice('Sohbet'), voice('Etkinlik')]),
  ]),
} satisfies Record<ServerTemplate, TemplateSnapshot>;

// Vanity invite codes: Turkish letters are folded to ASCII (ç→c, ğ→g, ı/İ→i, ö→o, ş→s, ü→u),
// everything is lowercased, and anything else outside a-z 0-9 - is refused.
export const VANITY_MIN = 3;
export const VANITY_MAX = 32;
// A code a server gave up stays held for it this long, so nobody else can take over its old links.
export const VANITY_COOLDOWN_HOURS = 24;
export const reservedVanityCodes = new Set([
  'admin', 'administrator', 'api', 'app', 'apps', 'assets', 'auth', 'blog', 'davet', 'destek', 'desktop', 'developer',
  'developers', 'discover', 'docs', 'everyone', 'files', 'giris', 'gizlilik', 'help', 'here', 'invite', 'invites',
  'kayit', 'kesfet', 'livekit', 'login', 'logout', 'mail', 'mod', 'moderator', 'oauth2', 'official', 'privacy',
  'register', 'resmi', 'root', 'sablon', 'security', 'settings', 'socket', 'staff', 'status', 'support', 'system',
  'sistem', 'template', 'templates', 'terms', 'www', 'yardim', 'yonetici', 'yonetim',
]);
const turkishFold: Record<string, string> = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u' };
export const normalizeVanityCode = (raw: string) =>
  raw
    .trim()
    .toLocaleLowerCase('tr-TR')
    .replace(/[çğıöşü]/g, (letter) => turkishFold[letter] ?? letter);

export const vanityCodeSchema = z
  .string()
  .transform(normalizeVanityCode)
  .pipe(
    z
      .string()
      .min(VANITY_MIN, { error: `Adres en az ${VANITY_MIN} karakter olmalı.` })
      .max(VANITY_MAX, { error: `Adres en fazla ${VANITY_MAX} karakter olabilir.` })
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, { error: 'Yalnızca harf, rakam ve araya tire kullanabilirsin.' })
      .refine((code) => !reservedVanityCodes.has(code) && !code.includes('sisoda'), { error: 'Bu adres kullanılamaz.' }),
  );
export const setVanitySchema = z.object({ code: vanityCodeSchema });

// GET/PUT/DELETE /api/servers/:serverId/vanity (MANAGE_SERVER)
export interface VanityInfo {
  code: string;
  uses: number;
}
export interface VanityResponse {
  vanity: VanityInfo | null;
}

// Server discovery.
export const discoveryTags = ['GAMING', 'MUSIC', 'EDUCATION', 'TECH', 'ART', 'SPORTS', 'CHAT', 'SCIENCE', 'ANIME', 'OTHER'] as const;
export type DiscoveryTag = (typeof discoveryTags)[number];
export const discoveryLanguages = ['tr', 'en'] as const;
export type DiscoveryLanguage = (typeof discoveryLanguages)[number];
export const DISCOVERY_MAX_TAGS = 5;
export const DISCOVERY_MIN_MEMBERS = 5;
export const DISCOVERY_OWNER_MIN_DAYS = 7;
export const DISCOVERY_PAGE_SIZE = 24;

export const discoverySettingsSchema = z.object({
  enabled: z.boolean(),
  tags: z
    .array(z.enum(discoveryTags))
    .min(1, { error: 'En az bir kategori seç.' })
    .max(DISCOVERY_MAX_TAGS, { error: `En fazla ${DISCOVERY_MAX_TAGS} kategori seçebilirsin.` })
    .transform((tags) => [...new Set(tags)]),
  language: z.enum(discoveryLanguages),
});
export type DiscoverySettingsInput = z.input<typeof discoverySettingsSchema>;

// Checked when listing is turned on and again for every listing query (except owner age, which only grows).
export const discoveryRequirements = ['members', 'description', 'rules', 'ownerAge', 'automod'] as const;
export type DiscoveryRequirement = (typeof discoveryRequirements)[number];

export interface DiscoverySettings {
  enabled: boolean;
  tags: DiscoveryTag[];
  language: DiscoveryLanguage;
  // Set when an instance admin removed the server from discovery; only an admin can undo it.
  delisted: boolean;
}
export interface DiscoverySettingsResponse {
  settings: DiscoverySettings;
  unmet: DiscoveryRequirement[];
  memberCount: number;
}

export const discoveryQuerySchema = z.object({
  q: z.string().trim().max(100).default(''),
  tag: z.enum(discoveryTags).optional(),
  language: z.enum(discoveryLanguages).optional(),
  sort: z.enum(['members', 'activity']).default('members'),
  page: z.coerce.number().int().min(1).max(100).default(1),
});
export type DiscoveryQuery = z.input<typeof discoveryQuerySchema>;

export interface DiscoveryServer extends ServerSummary {
  // Reports from the discovery page are filed against the owner and go to the instance admins.
  owner: PublicUser;
  tags: DiscoveryTag[];
  language: DiscoveryLanguage;
  memberCount: number;
  onlineCount: number;
  // Messages in the last 7 days.
  activity: number;
  joined: boolean;
}
export interface DiscoveryResponse {
  servers: DiscoveryServer[];
  hasMore: boolean;
}

export const delistServerSchema = z.object({
  reason: z
    .string()
    .trim()
    .max(500, { error: 'Sebep en fazla 500 karakter olabilir.' })
    .transform((value) => value || null),
});
