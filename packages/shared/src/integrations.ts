import { z } from 'zod';
import { usernameSchema, type PublicUser } from './auth.js';
import { aboutSchema } from './community.js';
import { componentsSchema, embedsSchema, httpsUrlSchema, privilegedIntents, redirectUriSchema, OAUTH_REDIRECT_URIS_MAX, type PrivilegedIntent } from './developer.js';
import { MESSAGE_MAX_LENGTH } from './messages.js';
import type { ServerSummary } from './servers.js';

export const WEBHOOKS_PER_CHANNEL = 10;
export const BOTS_PER_USER = 10;

// Webhooks --------------------------------------------------------------------------------------
// Managed with MANAGE_WEBHOOKS in the channel. The URL contains a secret token and is returned
// only when the webhook is created or its token renewed.
export interface WebhookInfo {
  id: string;
  serverId: string;
  channelId: string;
  name: string;
  avatarUrl: string | null;
  createdBy: PublicUser | null;
  createdAt: string;
}

export const webhookNameSchema = z.string().trim().min(1).max(80);
// POST /api/channels/:channelId/webhooks
export const createWebhookSchema = z.object({ name: webhookNameSchema });
// PATCH /api/webhooks/:webhookId (moving to another channel needs MANAGE_WEBHOOKS there too).
// PUT/DELETE /api/webhooks/:webhookId/avatar sets the default avatar (multipart field "avatar").
export const updateWebhookSchema = z.object({ name: webhookNameSchema.optional(), channelId: z.uuid().optional() });
// GET/PATCH/DELETE /api/webhooks/:webhookId/:token: the webhook managing itself with its secret (no channel move).
export const updateWebhookWithTokenSchema = z.object({ name: webhookNameSchema });

// GET /api/servers/:serverId/webhooks, GET /api/channels/:channelId/webhooks
export interface WebhooksResponse {
  webhooks: WebhookInfo[];
}
// PATCH /api/webhooks/:webhookId
export interface WebhookResponse {
  webhook: WebhookInfo;
}
// POST .../webhooks, POST /api/webhooks/:webhookId/token (renews the secret; the old URL stops working)
export interface WebhookSecretResponse {
  webhook: WebhookInfo;
  url: string;
}

// POST /api/webhooks/:webhookId/:token, called by outside services; rate limited per webhook.
// `username` and `avatarUrl` override the shown name and picture for this one message. Content may be
// empty when there are embeds; components may only be link buttons (a webhook has no bot to answer
// clicks). Query: wait=true returns the message, threadId=<id> posts into a thread of the channel.
// Webhook messages never ping anyone, so there is no allowedMentions.
const webhookComponentsSchema = componentsSchema.refine(
  (rows) => rows.every((row) => row.components.every((c) => c.type === 'button' && c.style === 'link')),
  { error: 'Webhook yalnızca link düğmesi gönderebilir.' },
);
export const executeWebhookSchema = z.object({
  content: z.string().trim().max(MESSAGE_MAX_LENGTH).default(''),
  username: webhookNameSchema.optional(),
  avatarUrl: httpsUrlSchema.optional(),
  embeds: embedsSchema.optional(),
  components: webhookComponentsSchema.optional(),
  suppressEmbeds: z.boolean().default(false),
});
export const executeWebhookQuerySchema = z.object({
  wait: z.enum(['true', 'false']).optional(),
  threadId: z.uuid().optional(),
});
// GET/PATCH/DELETE /api/webhooks/:webhookId/:token/messages/:messageId: the webhook's own messages.
export const editWebhookMessageSchema = z
  .object({
    content: z.string().trim().max(MESSAGE_MAX_LENGTH).optional(),
    embeds: embedsSchema.optional(),
    components: webhookComponentsSchema.optional(),
  })
  .refine((value) => Object.values(value).some((v) => v !== undefined), { error: 'Değişiklik yok.' });
// POST /api/webhooks/:webhookId/:token/slack: Slack's incoming webhook format (text, username,
// icon_url, attachments as embeds).
export const slackWebhookSchema = z.object({
  text: z.string().max(MESSAGE_MAX_LENGTH).optional(),
  username: webhookNameSchema.optional(),
  icon_url: httpsUrlSchema.optional(),
  attachments: z
    .array(
      z.object({
        color: z.string().max(20).optional(),
        pretext: z.string().max(MESSAGE_MAX_LENGTH).optional(),
        author_name: z.string().max(256).optional(),
        author_link: httpsUrlSchema.optional(),
        author_icon: httpsUrlSchema.optional(),
        title: z.string().max(256).optional(),
        title_link: httpsUrlSchema.optional(),
        text: z.string().max(4096).optional(),
        fields: z.array(z.object({ title: z.string().max(256), value: z.string().max(1024), short: z.boolean().optional() })).max(25).optional(),
        image_url: httpsUrlSchema.optional(),
        thumb_url: httpsUrlSchema.optional(),
        footer: z.string().max(2048).optional(),
        footer_icon: httpsUrlSchema.optional(),
        ts: z.union([z.number(), z.string()]).optional(),
      }),
    )
    .max(10)
    .optional(),
});

// Bots ------------------------------------------------------------------------------------------
// A bot is a user account owned by another user. It authenticates with `Authorization: Bot <token>`
// on the same REST API and with `auth: { token }` on Socket.IO, and joins servers like a member.
export interface BotInfo {
  user: PublicUser;
  // Shown on the install page and the bot's profile.
  about: string | null;
  public: boolean;
  createdAt: string;
  // Owner only (null for everyone else): where interactions go instead of the bot's sockets.
  interactions: { url: string | null; publicKey: string } | null;
  // Privileged gateway intents turned on in the Developer Portal; shown on the install page too.
  privilegedIntents: PrivilegedIntent[];
  termsUrl: string | null;
  privacyUrl: string | null;
  // Owner only: OAuth2 settings. The client id is the bot's user id.
  oauth: { redirectUris: string[]; hasClientSecret: boolean } | null;
}

// Same rules as people's usernames, so bots can be @mentioned and can't pass for someone else.
export const createBotSchema = z.object({ username: usernameSchema });
export const updateBotSchema = z.object({
  username: createBotSchema.shape.username.optional(),
  public: z.boolean().optional(),
  about: aboutSchema.optional(),
  // Saving checks the endpoint with a signed ping first; null goes back to socket delivery.
  interactionsUrl: httpsUrlSchema.nullable().optional(),
  privilegedIntents: z.array(z.enum(privilegedIntents)).optional(),
  termsUrl: httpsUrlSchema.nullable().optional(),
  privacyUrl: httpsUrlSchema.nullable().optional(),
  redirectUris: z
    .array(redirectUriSchema)
    .max(OAUTH_REDIRECT_URIS_MAX)
    .refine((uris) => new Set(uris).size === uris.length, { error: 'Aynı adres iki kez eklenmiş.' })
    .optional(),
});

// GET /api/bots (the caller's own bots)
export interface BotsResponse {
  bots: BotInfo[];
}
// GET /api/bots/:botId (own or public bots), PATCH /api/bots/:botId, PUT /api/bots/:botId/avatar
export interface BotResponse {
  bot: BotInfo;
}
// GET /api/bots/:botId/servers (own or public bots): servers where the caller has MANAGE_SERVER, and
// whether the bot is in each.
export interface BotServersResponse {
  servers: { server: ServerSummary; added: boolean }[];
}
// POST /api/bots/:botId/client-secret (renews the OAuth2 client secret; the old one stops working)
export interface BotClientSecretResponse {
  clientSecret: string;
}
// POST /api/bots, POST /api/bots/:botId/token (renews; the old token stops working)
export interface BotSecretResponse {
  bot: BotInfo;
  token: string;
}
// POST /api/servers/:serverId/bots (MANAGE_SERVER; the bot must be public or the caller's own).
// permissions (decimal bit field) creates a role named after the bot that only the bot holds; the
// installer must have every one of those permissions. It goes away when the bot leaves.
export const addBotSchema = z.object({
  botId: z.uuid(),
  permissions: z.string().regex(/^\d{1,20}$/, { error: 'Geçersiz izin değeri.' }).optional(),
});
