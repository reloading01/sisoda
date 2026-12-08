import { z } from 'zod';
import type { PublicUser } from './auth.js';
import { editMessageSchema, MESSAGE_MAX_LENGTH, reactionEmojiSchema, sendMessageSchema, type Attachment, type Message } from './messages.js';
import type { ServerToClientEvents } from './realtime.js';
import { channelTypeSchema } from './servers.js';

// Embeds ----------------------------------------------------------------------------------------
// Rich cards bots and webhooks attach to a message. Images are copied into our own storage when
// the message is sent (never hot-linked); one that can't be fetched is left out.
export const EMBEDS_PER_MESSAGE = 10;
export const EMBED_FIELDS_MAX = 25;
// Title, description, field names and values, author name and footer text of all embeds together.
export const EMBED_TOTAL_MAX = 6000;

// Public https hosts only; the fetch itself is also SSRF-checked.
export const httpsUrlSchema = z.url({ protocol: /^https$/, hostname: z.regexes.domain, error: 'Yalnızca https adresleri kullanılabilir.' }).max(2048);

const text = (max: number) => z.string().trim().min(1).max(max);

export const embedSchema = z
  .object({
    title: text(256).optional(),
    // Markdown, rendered like message content.
    description: text(4096).optional(),
    url: httpsUrlSchema.optional(),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, { error: 'Renk #rrggbb biçiminde olmalı.' })
      .transform((color) => color.toLowerCase())
      .optional(),
    author: z.object({ name: text(256), url: httpsUrlSchema.optional(), iconUrl: httpsUrlSchema.optional() }).optional(),
    fields: z
      .array(z.object({ name: text(256), value: text(1024), inline: z.boolean().default(false) }))
      .max(EMBED_FIELDS_MAX)
      .optional(),
    imageUrl: httpsUrlSchema.optional(),
    thumbnailUrl: httpsUrlSchema.optional(),
    footer: z.object({ text: text(2048), iconUrl: httpsUrlSchema.optional() }).optional(),
    timestamp: z.iso.datetime({ offset: true }).optional(),
  })
  .refine((e) => e.title || e.description || e.fields?.length || e.imageUrl || e.thumbnailUrl || e.author || e.footer, {
    error: 'Embed boş olamaz.',
  });
export type EmbedInput = z.output<typeof embedSchema>;

const embedLength = (e: EmbedInput) =>
  (e.title?.length ?? 0) +
  (e.description?.length ?? 0) +
  (e.author?.name.length ?? 0) +
  (e.footer?.text.length ?? 0) +
  (e.fields ?? []).reduce((sum, f) => sum + f.name.length + f.value.length, 0);

export const embedsSchema = z
  .array(embedSchema)
  .max(EMBEDS_PER_MESSAGE)
  .refine((embeds) => embeds.reduce((sum, e) => sum + embedLength(e), 0) <= EMBED_TOTAL_MAX, {
    error: `Embed'lerin toplam metni en fazla ${EMBED_TOTAL_MAX} karakter olabilir.`,
  });

export interface EmbedImage {
  // Our own copy (/files/...).
  url: string;
  width: number;
  height: number;
}

export interface MessageEmbed {
  title: string | null;
  description: string | null;
  url: string | null;
  color: string | null;
  author: { name: string; url: string | null; iconUrl: string | null } | null;
  fields: { name: string; value: string; inline: boolean }[];
  image: EmbedImage | null;
  thumbnail: EmbedImage | null;
  footer: { text: string; iconUrl: string | null } | null;
  timestamp: string | null;
}

// Components ------------------------------------------------------------------------------------
// Up to 5 rows; a row holds up to 5 buttons or exactly one select menu. Only bots send them;
// webhooks may send link buttons. Clicking one starts a component interaction for the bot.
export const COMPONENT_ROWS_MAX = 5;
export const BUTTONS_PER_ROW = 5;
export const SELECT_OPTIONS_MAX = 25;
export const buttonStyles = ['primary', 'secondary', 'success', 'danger', 'link'] as const;
export type ButtonStyle = (typeof buttonStyles)[number];

export const customIdSchema = z.string().min(1).max(100);

const buttonSchema = z
  .object({
    type: z.literal('button'),
    style: z.enum(buttonStyles),
    label: text(80).optional(),
    emoji: reactionEmojiSchema.optional(),
    customId: customIdSchema.optional(),
    url: httpsUrlSchema.optional(),
    disabled: z.boolean().default(false),
  })
  .refine((b) => b.label || b.emoji, { error: 'Düğmenin yazısı ya da emojisi olmalı.' })
  .refine((b) => (b.style === 'link' ? b.url && !b.customId : b.customId && !b.url), {
    error: 'Link düğmesinin url, diğer düğmelerin customId alanı olmalı.',
  });

const selectSchema = z
  .object({
    type: z.literal('select'),
    customId: customIdSchema,
    placeholder: text(150).optional(),
    options: z
      .array(
        z.object({
          label: text(100),
          value: z.string().min(1).max(100),
          description: text(100).optional(),
          // Picked when the menu opens.
          default: z.boolean().default(false),
        }),
      )
      .min(1)
      .max(SELECT_OPTIONS_MAX),
    minValues: z.int().min(0).max(SELECT_OPTIONS_MAX).default(1),
    maxValues: z.int().min(1).max(SELECT_OPTIONS_MAX).default(1),
    disabled: z.boolean().default(false),
  })
  .refine((s) => s.minValues <= s.maxValues && s.maxValues <= s.options.length, {
    error: 'minValues ≤ maxValues ≤ seçenek sayısı olmalı.',
  })
  .refine((s) => new Set(s.options.map((o) => o.value)).size === s.options.length, { error: 'Seçenek değerleri tekrar edemez.' });

// The member picks people, roles (both for mentionableSelect) or channels of the server; the bot gets
// their ids and objects. defaultValues are picked when the menu opens.
export const entitySelectTypes = ['userSelect', 'roleSelect', 'mentionableSelect', 'channelSelect'] as const;
export type EntitySelectType = (typeof entitySelectTypes)[number];
export const selectDefaultTypes = ['user', 'role', 'channel'] as const;
const defaultTypesFor: Record<EntitySelectType, readonly (typeof selectDefaultTypes)[number][]> = {
  userSelect: ['user'],
  roleSelect: ['role'],
  mentionableSelect: ['user', 'role'],
  channelSelect: ['channel'],
};
const entitySelectSchema = z
  .object({
    type: z.enum(entitySelectTypes),
    customId: customIdSchema,
    placeholder: text(150).optional(),
    minValues: z.int().min(0).max(SELECT_OPTIONS_MAX).default(1),
    maxValues: z.int().min(1).max(SELECT_OPTIONS_MAX).default(1),
    disabled: z.boolean().default(false),
    defaultValues: z.array(z.object({ id: z.uuid(), type: z.enum(selectDefaultTypes) })).max(SELECT_OPTIONS_MAX).optional(),
    // channelSelect only: the channel types offered (all by default).
    channelTypes: z.array(channelTypeSchema).min(1).optional(),
  })
  .refine((s) => s.minValues <= s.maxValues, { error: 'minValues ≤ maxValues olmalı.' })
  .refine((s) => !s.channelTypes || s.type === 'channelSelect', { error: 'channelTypes yalnızca channelSelect menüsünde olur.' })
  .refine((s) => !s.defaultValues || (s.defaultValues.length >= s.minValues && s.defaultValues.length <= s.maxValues), {
    error: 'defaultValues sayısı minValues ile maxValues arasında olmalı.',
  })
  .refine((s) => (s.defaultValues ?? []).every((d) => defaultTypesFor[s.type].includes(d.type)), { error: 'defaultValues türü menüye uymuyor.' });

const componentSchema = z.union([buttonSchema, selectSchema, entitySelectSchema]);
export type MessageComponent = z.output<typeof componentSchema>;
export type MessageButton = Extract<MessageComponent, { type: 'button' }>;
export type MessageSelect = Extract<MessageComponent, { type: 'select' }>;
export type MessageEntitySelect = Extract<MessageComponent, { type: EntitySelectType }>;

const componentRowSchema = z
  .object({ components: z.array(componentSchema).min(1).max(BUTTONS_PER_ROW) })
  .refine((row) => row.components.every((c) => c.type === 'button') || row.components.length === 1, {
    error: 'Seçim menüsü satırda tek başına olmalı.',
  });
export type MessageComponentRow = z.output<typeof componentRowSchema>;

export const componentsSchema = z
  .array(componentRowSchema)
  .max(COMPONENT_ROWS_MAX)
  .refine(
    (rows) => {
      const ids = rows.flatMap((r) => r.components.flatMap((c) => (c.customId ? [c.customId] : [])));
      return new Set(ids).size === ids.length;
    },
    { error: 'customId değerleri bir mesajda tekrar edemez.' },
  );

// Who a bot message may ping. Left out: everyone mentioned in the content (and @everyone/@here and roles
// with the permission). parse: the kinds that ping by themselves; users/roles: only these (not together
// with the same kind in parse); repliedUser: false replies without notifying the replied-to author.
export const ALLOWED_MENTION_USERS_MAX = 100;
export const allowedMentionsSchema = z
  .object({
    parse: z.array(z.enum(['users', 'roles', 'everyone'])).max(3).default([]),
    users: z.array(z.uuid()).max(ALLOWED_MENTION_USERS_MAX).optional(),
    roles: z.array(z.uuid()).max(ALLOWED_MENTION_USERS_MAX).optional(),
    repliedUser: z.boolean().default(true),
  })
  .refine((a) => !(a.users && a.parse.includes('users')), { error: 'parse içinde "users" varken users listesi verilemez.' })
  .refine((a) => !(a.roles && a.parse.includes('roles')), { error: 'parse içinde "roles" varken roles listesi verilemez.' });
export type AllowedMentions = z.output<typeof allowedMentionsSchema>;

// silent: no push or sound for the people it pings (the mention still counts); suppressEmbeds: no link previews.
const messageFlags = {
  allowedMentions: allowedMentionsSchema.optional(),
  silent: z.boolean().default(false),
  suppressEmbeds: z.boolean().default(false),
};

// Bot messages: POST /api/channels/:channelId/messages and PATCH .../messages/:messageId with a bot
// token. Content may be empty when there are embeds. Other users' requests ignore these fields.
export const botMessageSchema = sendMessageSchema.omit({ replyPing: true }).extend({
  embeds: embedsSchema.optional(),
  components: componentsSchema.optional(),
  ...messageFlags,
});
export const editBotMessageSchema = z
  .object({
    content: editMessageSchema.shape.content.optional(),
    embeds: embedsSchema.optional(),
    components: componentsSchema.optional(),
    allowedMentions: allowedMentionsSchema.optional(),
    suppressEmbeds: z.boolean().optional(),
  })
  .refine((value) => Object.values(value).some((v) => v !== undefined), { error: 'Değişiklik yok.' });

// Application commands ----------------------------------------------------------------------------
// chatInput commands are typed after "/"; user and message commands are listed under "Apps" when a
// member right-clicks a person or a message. A bot registers them globally (every server it is in) or
// for one server; both may hold the same name.
export const commandTypes = ['chatInput', 'user', 'message'] as const;
export type CommandType = (typeof commandTypes)[number];
// Per bot and per scope (global, or one server).
export const COMMAND_LIMITS: Record<CommandType, number> = { chatInput: 100, user: 15, message: 15 };
export const COMMAND_OPTIONS_MAX = 25;
export const OPTION_STRING_MAX = 1000;
export const valueOptionTypes = ['string', 'integer', 'number', 'boolean', 'user', 'channel', 'role', 'mentionable', 'attachment'] as const;
export type CommandOptionType = (typeof valueOptionTypes)[number];

// The interface languages; a command's localized names and descriptions are shown to members using them.
export const commandLocales = ['tr', 'en'] as const;
export type CommandLocale = (typeof commandLocales)[number];
const localized = <T extends z.ZodType>(value: T) => z.partialRecord(z.enum(commandLocales), value).optional();
export type Localizations = Partial<Record<CommandLocale, string>>;

// Lowercase like Discord, with the Turkish letters.
export const commandNameSchema = z
  .string()
  .regex(/^[a-z0-9_\-çğıöşü]{1,32}$/, { error: 'Ad 1-32 karakter olmalı: küçük harf, rakam, - ve _.' });
// User and message command names may have capitals and spaces ("Rapor et").
export const contextCommandNameSchema = z
  .string()
  .trim()
  .regex(/^[^\p{C}]{1,32}$/u, { error: 'Ad 1-32 karakter olmalı.' });
const descriptionSchema = text(100);

const choiceSchema = z.object({
  name: text(100),
  nameLocalizations: localized(text(100)),
  value: z.union([z.string().min(1).max(100), z.number()]),
});
export type CommandChoice = z.output<typeof choiceSchema>;

const numeric = (type: CommandOptionType) => type === 'integer' || type === 'number';

const naming = {
  name: commandNameSchema,
  nameLocalizations: localized(commandNameSchema),
  description: descriptionSchema,
  descriptionLocalizations: localized(descriptionSchema),
};

const valueOptionSchema = z
  .object({
    ...naming,
    type: z.enum(valueOptionTypes),
    required: z.boolean().default(false),
    // For string, integer and number options: the value must be one of these.
    choices: z.array(choiceSchema).min(1).max(25).optional(),
    // For string, integer and number options without choices: the bot suggests values as the member types.
    autocomplete: z.boolean().default(false),
    minValue: z.number().optional(),
    maxValue: z.number().optional(),
    minLength: z.int().min(0).max(OPTION_STRING_MAX).optional(),
    maxLength: z.int().min(1).max(OPTION_STRING_MAX).optional(),
    // For channel options: the channel types the member may pick (all by default).
    channelTypes: z.array(channelTypeSchema).min(1).optional(),
  })
  .refine(
    (o) =>
      !o.choices ||
      o.choices.every((c) =>
        o.type === 'string' ? typeof c.value === 'string' : o.type === 'integer' ? Number.isInteger(c.value) : o.type === 'number' && typeof c.value === 'number',
      ),
    { error: 'Seçenek değerleri seçeneğin türüne uymalı.' },
  )
  .refine((o) => !o.autocomplete || ((o.type === 'string' || numeric(o.type)) && !o.choices), {
    error: 'autocomplete yalnızca choices olmayan string, integer ve number seçeneklerinde kullanılabilir.',
  })
  .refine((o) => (o.minValue === undefined && o.maxValue === undefined) || numeric(o.type), { error: 'minValue ve maxValue yalnızca sayı seçeneklerinde olur.' })
  .refine((o) => (o.minLength === undefined && o.maxLength === undefined) || o.type === 'string', { error: 'minLength ve maxLength yalnızca string seçeneklerinde olur.' })
  .refine((o) => !o.channelTypes || o.type === 'channel', { error: 'channelTypes yalnızca channel seçeneklerinde olur.' })
  .refine((o) => o.minValue === undefined || o.maxValue === undefined || o.minValue <= o.maxValue, { error: 'minValue, maxValue değerinden büyük olamaz.' })
  .refine((o) => o.minLength === undefined || o.maxLength === undefined || o.minLength <= o.maxLength, { error: 'minLength, maxLength değerinden büyük olamaz.' });
export type CommandValueOption = z.output<typeof valueOptionSchema>;

const uniqueNames = (options: { name: string }[]) => new Set(options.map((o) => o.name)).size === options.length;
const requiredFirst = (options: { required: boolean }[]) => options.every((o, i) => !o.required || options.slice(0, i).every((before) => before.required));

const valueOptionsSchema = z
  .array(valueOptionSchema)
  .max(COMMAND_OPTIONS_MAX)
  .refine(uniqueNames, { error: 'Seçenek adları tekrar edemez.' })
  .refine(requiredFirst, { error: 'Zorunlu seçenekler isteğe bağlı olanlardan önce gelmeli.' });

const subcommandSchema = z.object({
  type: z.literal('subcommand'),
  ...naming,
  options: valueOptionsSchema.default([]),
});
export type CommandSubcommand = z.output<typeof subcommandSchema>;

const subcommandGroupSchema = z.object({
  type: z.literal('subcommandGroup'),
  ...naming,
  options: z.array(subcommandSchema).min(1).max(COMMAND_OPTIONS_MAX).refine(uniqueNames, { error: 'Alt komut adları tekrar edemez.' }),
});
export type CommandSubcommandGroup = z.output<typeof subcommandGroupSchema>;

const commandOptionSchema = z.union([subcommandSchema, subcommandGroupSchema, valueOptionSchema]);
export type BotCommandOption = z.output<typeof commandOptionSchema>;

export const isSubcommandOption = (o: BotCommandOption): o is CommandSubcommand | CommandSubcommandGroup =>
  o.type === 'subcommand' || o.type === 'subcommandGroup';

// Decimal permission bits; members without all of them don't see or run the command. Null: everyone.
// "0" is refused: Discord reads it as "administrators only", here it would mean everyone.
const commandPermissionsSchema = z
  .string()
  .regex(/^\d{1,20}$/, { error: 'Geçersiz izin değeri.' })
  .refine((bits) => BigInt(bits) !== 0n, { error: 'En az bir izin olmalı; herkese açmak için null kullan.' })
  .nullable();

// user and message commands take no description and no options; their names follow contextCommandNameSchema.
export const commandSchema = z
  .object({
    type: z.enum(commandTypes).default('chatInput'),
    name: z.string().trim(),
    nameLocalizations: z.partialRecord(z.enum(commandLocales), z.string().trim()).optional(),
    description: z.string().default(''),
    descriptionLocalizations: localized(descriptionSchema),
    // Either value options, or only subcommands and subcommand groups (the command itself can't be run).
    options: z.array(commandOptionSchema).max(COMMAND_OPTIONS_MAX).default([]),
    defaultMemberPermissions: commandPermissionsSchema.default(null),
  })
  .superRefine((c, ctx) => {
    const nameSchema = c.type === 'chatInput' ? commandNameSchema : contextCommandNameSchema;
    const check = (path: string[], schema: z.ZodType, value: unknown) => {
      const result = schema.safeParse(value);
      if (!result.success) ctx.addIssue({ code: 'custom', path, message: result.error.issues[0]?.message ?? 'Geçersiz değer.' });
    };
    check(['name'], nameSchema, c.name);
    for (const [locale, value] of Object.entries(c.nameLocalizations ?? {})) check(['nameLocalizations', locale], nameSchema, value);
    if (c.type !== 'chatInput') {
      if (c.description !== '' || c.descriptionLocalizations) {
        ctx.addIssue({ code: 'custom', path: ['description'], message: 'Kişi ve mesaj komutlarının açıklaması olmaz.' });
      }
      if (c.options.length > 0) ctx.addIssue({ code: 'custom', path: ['options'], message: 'Kişi ve mesaj komutlarının seçeneği olmaz.' });
      return;
    }
    check(['description'], descriptionSchema, c.description);
    if (!uniqueNames(c.options)) ctx.addIssue({ code: 'custom', path: ['options'], message: 'Seçenek adları tekrar edemez.' });
    if (c.options.some(isSubcommandOption) && !c.options.every(isSubcommandOption)) {
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'Alt komutlar başka seçeneklerle bir arada olamaz.' });
    }
    if (!requiredFirst(c.options.filter((o): o is CommandValueOption => !isSubcommandOption(o)))) {
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'Zorunlu seçenekler isteğe bağlı olanlardan önce gelmeli.' });
    }
  });
export type CommandInput = z.input<typeof commandSchema>;

// What a member actually runs: the command itself, or one of its subcommands (inside a group or not).
export interface CommandLeaf {
  group: string | null;
  subcommand: string | null;
  description: string;
  options: CommandValueOption[];
}

// What the member types after the slash: "name", "name sub" or "name group sub".
export const commandPath = (name: string, leaf: Pick<CommandLeaf, 'group' | 'subcommand'>) =>
  [name, leaf.group, leaf.subcommand].filter(Boolean).join(' ');

export function commandLeaves(command: { description: string; options: BotCommandOption[] }): CommandLeaf[] {
  if (!command.options.some(isSubcommandOption)) {
    return [{ group: null, subcommand: null, description: command.description, options: command.options as CommandValueOption[] }];
  }
  return command.options.flatMap((option): CommandLeaf[] => {
    if (option.type === 'subcommand') return [{ group: null, subcommand: option.name, description: option.description, options: option.options }];
    if (option.type === 'subcommandGroup') {
      return option.options.map((sub) => ({ group: option.name, subcommand: sub.name, description: sub.description, options: sub.options }));
    }
    return [];
  });
}

// The name or description in the member's language, falling back to the default.
export const localize = (value: string, localizations: Localizations | null | undefined, locale: string) =>
  localizations?.[locale as CommandLocale] ?? value;

// PUT /api/bots/@me/commands and PUT /api/bots/@me/servers/:serverId/commands replace the whole list of
// that scope. Names are unique per type.
export const bulkCommandsSchema = z
  .array(commandSchema)
  .refine((commands) => new Set(commands.map((c) => `${c.type}:${c.name}`)).size === commands.length, { error: 'Komut adları tekrar edemez.' })
  .refine((commands) => commandTypes.every((type) => commands.filter((c) => c.type === type).length <= COMMAND_LIMITS[type]), {
    error: `En fazla ${COMMAND_LIMITS.chatInput} slash, ${COMMAND_LIMITS.user} kişi ve ${COMMAND_LIMITS.message} mesaj komutu olabilir.`,
  });

export interface BotCommand {
  id: string;
  botId: string;
  type: CommandType;
  // Null for global commands; set for commands registered for one server.
  serverId: string | null;
  name: string;
  nameLocalizations: Localizations | null;
  description: string;
  descriptionLocalizations: Localizations | null;
  options: BotCommandOption[];
  defaultMemberPermissions: string | null;
}

// GET /api/bots/@me/commands, PUT /api/bots/@me/commands (global), the same under
// /api/bots/@me/servers/:serverId/commands (that server's), GET /api/bots/:botId/commands (owner: all of them).
export interface BotCommandsResponse {
  commands: BotCommand[];
}
// POST /api/bots/@me/commands (creates, or replaces the one with the same type and name),
// GET/PATCH /api/bots/@me/commands/:commandId (PATCH changes only the fields sent; the type stays),
// DELETE .../:commandId; the same under /api/bots/@me/servers/:serverId/commands.
export interface BotCommandResponse {
  command: BotCommand;
}
// GET /api/servers/:serverId/commands?channelId=&type=: the global and server commands of the bots in that
// server the caller may run (in that channel, when given). type: chatInput (default), user, message or all.
export const serverCommandsQuerySchema = z.object({
  channelId: z.uuid().optional(),
  type: z.enum([...commandTypes, 'all']).default('chatInput'),
});
export interface ServerCommandsResponse {
  commands: (BotCommand & { bot: PublicUser })[];
}

// Interactions ----------------------------------------------------------------------------------
// A member runs a command, clicks a component or submits a modal; the bot gets interaction:create
// (or a signed POST to its interactions URL) and must answer within INTERACTION_ACK_MS through the
// callback URL, or the member sees "did not respond". Autocomplete answers are waited for directly.
export const INTERACTION_ACK_MS = 3000;
export const AUTOCOMPLETE_WAIT_MS = 2500;
export const INTERACTION_TTL_SECONDS = 15 * 60;
export const AUTOCOMPLETE_CHOICES_MAX = 25;
export const MODAL_FIELDS_MAX = 5;
export const MODAL_VALUE_MAX = 4000;
export const MODAL_TEXT_MAX = 2000;

const optionValueSchema = z.union([z.string().max(OPTION_STRING_MAX), z.number(), z.boolean()]);
// A command is named by its id, or (slash commands only) by the bot and name; a server command of that
// name wins over the global one.
const commandTarget = {
  commandId: z.uuid().optional(),
  botId: z.uuid().optional(),
  name: commandNameSchema.optional(),
  group: commandNameSchema.nullable().default(null),
  subcommand: commandNameSchema.nullable().default(null),
};
const namesCommand = (t: { commandId?: string | undefined; botId?: string | undefined; name?: string | undefined }) =>
  !!t.commandId || (!!t.botId && !!t.name);
const commandTargetError = { error: 'commandId ya da botId ve name gerekli.' };

// POST /api/channels/:channelId/interactions
// Attachment options take the id of a file the member uploaded with POST .../attachments. User and
// message commands take targetId: the person or the message (in this channel) they were used on.
export const createInteractionSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('command'),
      ...commandTarget,
      options: z.record(commandNameSchema, optionValueSchema).default({}),
      targetId: z.uuid().optional(),
    })
    .refine(namesCommand, commandTargetError),
  z.object({
    type: z.literal('component'),
    messageId: z.uuid(),
    customId: customIdSchema,
    values: z.array(z.string().min(1).max(100)).max(SELECT_OPTIONS_MAX).optional(),
  }),
  z.object({
    type: z.literal('modalSubmit'),
    // The interaction the bot answered with the modal.
    interactionId: z.uuid(),
    // Text inputs take a string, select menus the picked values.
    fields: z.record(customIdSchema, z.union([z.string().max(MODAL_VALUE_MAX), z.array(z.string().min(1).max(100)).max(SELECT_OPTIONS_MAX)])),
  }),
]);
export type CreateInteractionInput = z.input<typeof createInteractionSchema>;
export interface InteractionResponse {
  interaction: { id: string };
}

// POST /api/channels/:channelId/autocomplete: what the member has typed so far; the bot's suggestions
// come back in the response (empty if it doesn't answer in AUTOCOMPLETE_WAIT_MS).
export const autocompleteSchema = z
  .object({
    ...commandTarget,
    options: z.record(commandNameSchema, z.string().max(OPTION_STRING_MAX)).default({}),
    focused: commandNameSchema,
  })
  .refine(namesCommand, commandTargetError);
export type AutocompleteInput = z.input<typeof autocompleteSchema>;
export interface AutocompleteResponse {
  choices: CommandChoice[];
}

export interface InteractionOption {
  name: string;
  type: CommandOptionType;
  // User, channel, role, mentionable and attachment options carry the id here and the object below.
  value: string | number | boolean;
  user?: PublicUser & { nickname: string | null };
  channel?: { id: string; name: string; type: string };
  role?: { id: string; name: string; color: string | null };
  attachment?: Attachment;
  // Autocomplete only: the option the member is typing in. Values there are raw text.
  focused?: boolean;
}

export interface InteractionResolved {
  users: (PublicUser & { nickname: string | null })[];
  roles: { id: string; name: string; color: string | null }[];
  channels: { id: string; name: string; type: string }[];
}

// Payload of interaction:create, sent only to the bot's own sockets (or its interactions URL).
export interface Interaction {
  id: string;
  // Secret for the callback URLs; valid for INTERACTION_TTL_SECONDS.
  token: string;
  type: 'command' | 'component' | 'autocomplete' | 'modalSubmit';
  serverId: string;
  channelId: string;
  user: PublicUser;
  member: { nickname: string | null; roleIds: string[]; permissions: string };
  // The member's interface language, for answering in it.
  locale: CommandLocale;
  // The bot's own permissions in the channel (decimal bit field).
  appPermissions: string;
  // group and subcommand name the subcommand that ran; options are its options. User and message
  // commands carry what they were used on in target (a message the bot may read in full).
  command: {
    id: string;
    type: CommandType;
    name: string;
    group: string | null;
    subcommand: string | null;
    options: InteractionOption[];
    target: { user: (PublicUser & { nickname: string | null }) | null; message: Message | null } | null;
  } | null;
  component: { customId: string; type: MessageComponent['type']; values: string[]; resolved: InteractionResolved | null } | null;
  modal: { customId: string; fields: { customId: string; value: string; values?: string[] }[] } | null;
  // The message the component is on (also for a modal opened from a component); ephemeral: true when only
  // the member sees it.
  message: Message | null;
}

const responseData = z.object({
  content: z.string().max(MESSAGE_MAX_LENGTH).optional(),
  embeds: embedsSchema.optional(),
  components: componentsSchema.optional(),
  // Shown only to the member who started the interaction and kept for INTERACTION_TTL_SECONDS, never stored.
  ephemeral: z.boolean().default(false),
  ...messageFlags,
});
const editData = z.object({
  content: responseData.shape.content,
  embeds: responseData.shape.embeds,
  components: responseData.shape.components,
  allowedMentions: allowedMentionsSchema.optional(),
  suppressEmbeds: z.boolean().optional(),
});

const modalTextInputSchema = z
  .object({
    type: z.literal('textInput').default('textInput'),
    customId: customIdSchema,
    label: text(45),
    style: z.enum(['short', 'paragraph']).default('short'),
    required: z.boolean().default(true),
    minLength: z.int().min(0).max(MODAL_VALUE_MAX).optional(),
    maxLength: z.int().min(1).max(MODAL_VALUE_MAX).optional(),
    placeholder: text(100).optional(),
    value: z.string().max(MODAL_VALUE_MAX).optional(),
  })
  .refine((f) => f.minLength === undefined || f.maxLength === undefined || f.minLength <= f.maxLength, {
    error: 'minLength, maxLength değerinden büyük olamaz.',
  });
const modalSelectSchema = z
  .object({
    type: z.literal('select'),
    customId: customIdSchema,
    label: text(45),
    required: z.boolean().default(true),
    placeholder: text(150).optional(),
    options: z
      .array(
        z.object({
          label: text(100),
          value: z.string().min(1).max(100),
          description: text(100).optional(),
          // Picked when the form opens.
          default: z.boolean().default(false),
        }),
      )
      .min(1)
      .max(SELECT_OPTIONS_MAX),
    minValues: z.int().min(0).max(SELECT_OPTIONS_MAX).default(1),
    maxValues: z.int().min(1).max(SELECT_OPTIONS_MAX).default(1),
  })
  .refine((s) => s.minValues <= s.maxValues && s.maxValues <= s.options.length, { error: 'minValues ≤ maxValues ≤ seçenek sayısı olmalı.' })
  .refine((s) => new Set(s.options.map((o) => o.value)).size === s.options.length, { error: 'Seçenek değerleri tekrar edemez.' });
// Text shown in the form (markdown), not an input.
const modalTextSchema = z.object({ type: z.literal('text'), content: text(MODAL_TEXT_MAX) });
const modalFieldSchema = z.union([modalSelectSchema, modalTextSchema, modalTextInputSchema]);
export type ModalField = z.output<typeof modalFieldSchema>;
export type ModalInputField = Exclude<ModalField, { type: 'text' }>;

export const modalSchema = z
  .object({
    customId: customIdSchema,
    title: text(45),
    fields: z.array(modalFieldSchema).min(1).max(MODAL_FIELDS_MAX),
  })
  .refine((m) => m.fields.some((f) => f.type !== 'text'), { error: 'Formda en az bir alan olmalı.' })
  .refine(
    (m) => uniqueNames(m.fields.flatMap((f) => (f.type === 'text' ? [] : [{ name: f.customId }]))),
    { error: 'Alan customId değerleri tekrar edemez.' },
  );
export type InteractionModal = z.output<typeof modalSchema>;

// POST /api/interactions/:id/:token/callback, once per interaction.
// message: answer with a new message; update: change the component's message (component only);
// defer: "thinking…" until PATCH .../original; deferUpdate: acknowledge a click, change nothing yet;
// modal: open a form for the member (not for a modal submit); autocomplete: suggestions (autocomplete only).
export const interactionCallbackSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('message'), data: responseData }),
  z.object({ type: z.literal('update'), data: editData }),
  z.object({ type: z.literal('defer'), data: z.object({ ephemeral: z.boolean().default(false) }).default({ ephemeral: false }) }),
  z.object({ type: z.literal('deferUpdate') }),
  z.object({ type: z.literal('modal'), data: modalSchema }),
  z.object({ type: z.literal('autocomplete'), data: z.object({ choices: z.array(choiceSchema).max(AUTOCOMPLETE_CHOICES_MAX) }) }),
]);
export type InteractionCallback = z.input<typeof interactionCallbackSchema>;

// POST /api/interactions/:id/:token/followup: another message after the first answer.
export const interactionFollowupSchema = responseData;
// GET /api/interactions/:id/:token/original: the answer (ephemeral ones too, while they last).
// PATCH /api/interactions/:id/:token/original: edits the answer, or posts it after a defer.
// GET/PATCH /api/interactions/:id/:token/messages/:messageId: a follow-up. DELETE on either removes it.
export const interactionEditSchema = editData;

// Interactions URL --------------------------------------------------------------------------------
// When a bot has one, interactions are POSTed there instead of its sockets, signed with Ed25519:
// X-Signature-Ed25519 (hex) over X-Signature-Timestamp + raw body, checked with the bot's public key.
// A JSON callback in the response answers right away; any other 2xx means "answering via the callback URL".
export const INTERACTION_SIGNATURE_HEADER = 'x-signature-ed25519';
export const INTERACTION_TIMESTAMP_HEADER = 'x-signature-timestamp';
// Sent when the URL is saved; the endpoint must answer { "type": "pong" } after checking the signature.
export interface InteractionPing {
  type: 'ping';
}

// Gateway intents ---------------------------------------------------------------------------------
// A bot picks the events it wants when it connects: io(origin, { auth: { token, intents } }), intents a
// decimal bit field (number or string). Left out, it gets every intent it is allowed. Bits follow
// Discord's. The privileged ones must first be turned on for the application in the Developer Portal;
// asking for one that isn't fails with connect_error "DISALLOWED_INTENTS", unknown bits with "INVALID_INTENTS".
// Events without an intent (ready, interaction:create, server:joined/left/deleted) always arrive.
export const Intent = {
  SERVERS: 1 << 0,
  SERVER_MEMBERS: 1 << 1,
  SERVER_MODERATION: 1 << 2,
  SERVER_EXPRESSIONS: 1 << 3,
  SERVER_WEBHOOKS: 1 << 5,
  SERVER_INVITES: 1 << 6,
  SERVER_VOICE_STATES: 1 << 7,
  SERVER_PRESENCES: 1 << 8,
  SERVER_MESSAGES: 1 << 9,
  SERVER_MESSAGE_REACTIONS: 1 << 10,
  SERVER_MESSAGE_TYPING: 1 << 11,
  // No events of its own: without it, messages arrive with content, embeds, attachments, components and
  // polls emptied, except the bot's own, those mentioning it and the targets of its message commands.
  MESSAGE_CONTENT: 1 << 15,
  SERVER_SCHEDULED_EVENTS: 1 << 16,
  SERVER_MESSAGE_POLLS: 1 << 24,
} as const;
export type IntentName = keyof typeof Intent;
export const ALL_INTENTS = Object.values(Intent).reduce((all, bit) => all | bit, 0);
export const privilegedIntents = ['SERVER_MEMBERS', 'SERVER_PRESENCES', 'MESSAGE_CONTENT'] as const satisfies IntentName[];
export type PrivilegedIntent = (typeof privilegedIntents)[number];
export const PRIVILEGED_INTENTS = privilegedIntents.reduce((all, name) => all | Intent[name], 0);

// Which intent each event needs.
export const intentEvents: Partial<Record<keyof ServerToClientEvents, IntentName>> = {
  'server:updated': 'SERVERS',
  'server:layout': 'SERVERS',
  'server:roles': 'SERVERS',
  'server:permissions': 'SERVERS',
  'thread:upserted': 'SERVERS',
  'thread:deleted': 'SERVERS',
  'forumPost:upserted': 'SERVERS',
  'forum:updated': 'SERVERS',
  'boardCard:upserted': 'SERVERS',
  'boardCard:moved': 'SERVERS',
  'boardCard:deleted': 'SERVERS',
  'board:columns': 'SERVERS',
  'stage:state': 'SERVERS',
  'stage:started': 'SERVERS',
  'member:joined': 'SERVER_MEMBERS',
  'member:updated': 'SERVER_MEMBERS',
  'member:left': 'SERVER_MEMBERS',
  'user:updated': 'SERVER_MEMBERS',
  'ban:added': 'SERVER_MODERATION',
  'ban:removed': 'SERVER_MODERATION',
  'auditLog:created': 'SERVER_MODERATION',
  'emojis:updated': 'SERVER_EXPRESSIONS',
  'stickers:updated': 'SERVER_EXPRESSIONS',
  'soundboard:updated': 'SERVER_EXPRESSIONS',
  'webhooks:updated': 'SERVER_WEBHOOKS',
  'invite:created': 'SERVER_INVITES',
  'invite:deleted': 'SERVER_INVITES',
  'voice:state': 'SERVER_VOICE_STATES',
  'soundboard:played': 'SERVER_VOICE_STATES',
  'focus:state': 'SERVER_VOICE_STATES',
  'activity:state': 'SERVER_VOICE_STATES',
  'presence:updated': 'SERVER_PRESENCES',
  'message:created': 'SERVER_MESSAGES',
  'message:updated': 'SERVER_MESSAGES',
  'message:deleted': 'SERVER_MESSAGES',
  'reaction:updated': 'SERVER_MESSAGE_REACTIONS',
  'typing:started': 'SERVER_MESSAGE_TYPING',
  'event:upserted': 'SERVER_SCHEDULED_EVENTS',
  'event:reminder': 'SERVER_SCHEDULED_EVENTS',
  'event:rsvp': 'SERVER_SCHEDULED_EVENTS',
  'poll:updated': 'SERVER_MESSAGE_POLLS',
};

export function parseIntents(raw: unknown): number | null {
  const value = typeof raw === 'string' && /^\d{1,10}$/.test(raw) ? Number(raw) : raw;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && (value & ~ALL_INTENTS) === 0 ? value : null;
}

// First event on every bot connection (also after a recovered reconnect, then with recovered: true).
export interface GatewayReady {
  user: PublicUser;
  application: { id: string };
  serverIds: string[];
  // The intents in effect for this connection.
  intents: number;
  recovered: boolean;
}

// OAuth2 --------------------------------------------------------------------------------------------
// Authorization code grant (RFC 6749, PKCE per RFC 7636) for "log in with Sisoda" and for adding the bot.
// The authorize page is {origin}/oauth2/authorize; tokens come from POST /api/oauth2/token.
export const oauthScopes = ['identify', 'email', 'servers', 'bot', 'applications.commands'] as const;
export type OAuthScope = (typeof oauthScopes)[number];
export const OAUTH_REDIRECT_URIS_MAX = 10;
export const OAUTH_CODE_TTL_SECONDS = 10 * 60;
export const OAUTH_ACCESS_TTL_SECONDS = 7 * 24 * 60 * 60;

// https on a public host, or http on localhost / 127.0.0.1 while developing.
export const redirectUriSchema = z
  .string()
  .max(2048)
  .refine(
    (value) => {
      try {
        const url = new URL(value);
        const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
        return !url.hash && !url.username && !url.password && (url.protocol === 'https:' || (url.protocol === 'http:' && local));
      } catch {
        return false;
      }
    },
    { error: 'Yönlendirme adresi https ile (geliştirirken http://localhost ile) başlamalı ve # içermemeli.' },
  );

const scopeListSchema = z
  .string()
  .max(200)
  .transform((value) => [...new Set(value.split(/[\s+]+/).filter(Boolean))])
  .pipe(z.array(z.enum(oauthScopes, { error: 'Geçersiz izin kapsamı.' })).min(1, { error: 'En az bir kapsam gerekli.' }));

// GET /api/oauth2/authorize: the query of the authorize page, checked before the consent screen shows.
// response_type and redirect_uri are needed unless the only scopes are bot (and applications.commands).
export const oauthAuthorizeQuerySchema = z.object({
  client_id: z.uuid({ error: 'Geçersiz uygulama.' }),
  scope: scopeListSchema.default(['bot']),
  response_type: z.literal('code').optional(),
  redirect_uri: redirectUriSchema.optional(),
  state: z.string().max(500).optional(),
  code_challenge: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/, { error: 'Geçersiz code_challenge.' }).optional(),
  code_challenge_method: z.literal('S256').optional(),
  permissions: z.string().regex(/^\d{1,20}$/, { error: 'Geçersiz izin değeri.' }).optional(),
  // Preselects the server for the bot scope.
  server_id: z.uuid().optional(),
});
export type OAuthAuthorizeQuery = z.input<typeof oauthAuthorizeQuerySchema>;
export interface OAuthAuthorizeInfo {
  application: { id: string; user: PublicUser; about: string | null; termsUrl: string | null; privacyUrl: string | null };
  scopes: OAuthScope[];
  redirectUri: string | null;
  // The bot's privileged intents, shown with the bot scope.
  privilegedIntents: PrivilegedIntent[];
  // Whether this person already granted these scopes (the page can then say so).
  alreadyAuthorized: boolean;
}

// POST /api/oauth2/authorize (signed-in person, after pressing "Authorize"): the same fields as the query
// in the body (server_id required for the bot scope). location: where to send the browser next, with
// code and state (null for bot-only installs).
export interface OAuthApproveResponse {
  location: string | null;
}

// POST /api/oauth2/token (application/x-www-form-urlencoded or JSON). The client authenticates with
// HTTP Basic (client id : client secret) or client_id/client_secret fields; a public client using PKCE
// sends only client_id and code_verifier.
export const oauthTokenSchema = z.discriminatedUnion('grant_type', [
  z.object({
    grant_type: z.literal('authorization_code'),
    code: z.string().min(1).max(200),
    redirect_uri: redirectUriSchema,
    code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/).optional(),
    client_id: z.uuid().optional(),
    client_secret: z.string().max(200).optional(),
  }),
  z.object({
    grant_type: z.literal('refresh_token'),
    refresh_token: z.string().min(1).max(200),
    client_id: z.uuid().optional(),
    client_secret: z.string().max(200).optional(),
  }),
]);
export interface OAuthTokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}
// Errors of the token endpoints follow RFC 6749 instead of the API's own shape.
export interface OAuthErrorResponse {
  error: 'invalid_request' | 'invalid_client' | 'invalid_grant' | 'unsupported_grant_type' | 'invalid_scope';
  error_description: string;
}
// POST /api/oauth2/token/revoke: ends the whole authorization the token belongs to.
export const oauthRevokeSchema = z.object({
  token: z.string().min(1).max(200),
  token_type_hint: z.enum(['access_token', 'refresh_token']).optional(),
  client_id: z.uuid().optional(),
  client_secret: z.string().max(200).optional(),
});

// GET /api/oauth2/@me with Authorization: Bearer <access token>. user needs identify; email and
// emailVerified also need the email scope.
export interface OAuthMeResponse {
  application: { id: string; username: string; avatarUrl: string | null };
  scopes: OAuthScope[];
  expires: string;
  user: (PublicUser & { email?: string; emailVerified?: boolean }) | null;
}
// GET /api/oauth2/@me/servers (servers scope): the servers the person is in.
export interface OAuthServersResponse {
  servers: { id: string; name: string; iconUrl: string | null; owner: boolean; permissions: string }[];
}

// GET /api/oauth2/authorizations: the applications the signed-in person authorized;
// DELETE /api/oauth2/authorizations/:applicationId ends one (its tokens stop working).
export interface OAuthAuthorizationsResponse {
  authorizations: { application: PublicUser; scopes: OAuthScope[]; createdAt: string }[];
}
