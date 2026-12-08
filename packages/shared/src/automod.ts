import { z } from 'zod';

// AutoMod rules are managed with MANAGE_SERVER under /api/servers/:serverId/automod/rules.
export const AUTOMOD_RULES_PER_SERVER = 20;
// Across all keyword rules of a server.
export const AUTOMOD_KEYWORDS_PER_SERVER = 1000;
export const AUTOMOD_KEYWORD_MAX_LENGTH = 60;
// Allow list entries and allowed domains, per rule.
export const AUTOMOD_LIST_MAX = 100;
export const AUTOMOD_NOTICE_MAX = 200;

export const automodRuleTypes = ['KEYWORD', 'LINK', 'MENTION_SPAM', 'SPAM'] as const;
export type AutoModRuleType = (typeof automodRuleTypes)[number];

const dedupe = (list: string[]) => [...new Map(list.map((item) => [item.toLocaleLowerCase('tr'), item])).values()];

// Plain text matched on word boundaries; a leading or trailing * lets the match continue into the
// word: "kötü*" (starts with), "*kötü" (ends with), "*kötü*" (anywhere). Never a regex.
export const automodKeywordSchema = z
  .string()
  .trim()
  .max(AUTOMOD_KEYWORD_MAX_LENGTH, { error: `Bir kelime en fazla ${AUTOMOD_KEYWORD_MAX_LENGTH} karakter olabilir.` })
  .refine((keyword) => !keyword.slice(1, -1).includes('*'), { error: '* yalnızca kelimenin başında veya sonunda olabilir.' })
  .refine((keyword) => keyword.replace(/^\*|\*$/g, '').trim().length >= 2, { error: 'Bir kelime en az 2 harf olmalı.' });

const keywordListSchema = (max: number) => z.array(automodKeywordSchema).max(max).transform(dedupe);

export const automodKeywordConfigSchema = z.object({
  keywords: keywordListSchema(AUTOMOD_KEYWORDS_PER_SERVER).refine((list) => list.length > 0, { error: 'En az bir kelime ekle.' }),
  // Words that never trigger the rule even when a keyword matches inside them.
  allow: keywordListSchema(AUTOMOD_LIST_MAX).default([]),
});

export const automodDomainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .transform((domain) => domain.replace(/^https?:\/\//, '').replace(/^\*\./, '').replace(/\/.*$/, ''))
  .pipe(z.string().regex(/^(?=.{1,253}$)[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+$/u, { error: 'Geçerli bir alan adı gir (ornek.com).' }));

export const automodLinkConfigSchema = z
  .object({
    // Links to other sites; an empty allow list blocks them all. Links to this Sisoda never count.
    blockLinks: z.boolean(),
    // A domain also allows its subdomains.
    allowedDomains: z.array(automodDomainSchema).max(AUTOMOD_LIST_MAX).default([]).transform(dedupe),
    // Invite links to other servers on this Sisoda.
    blockInvites: z.boolean(),
  })
  .refine((config) => config.blockLinks || config.blockInvites, { error: 'Linkleri veya davetleri engelle.' });

export const automodMentionConfigSchema = z.object({
  // Unique people and roles mentioned; more than this triggers the rule.
  maxMentions: z.int().min(1).max(50),
  // @everyone and @here count as one mention each.
  countEveryone: z.boolean(),
});

const windowSchema = (maxCount: number, maxSeconds: number) =>
  z.object({ max: z.int().min(1).max(maxCount), seconds: z.int().min(2).max(maxSeconds) });

export const automodSpamConfigSchema = z
  .object({
    // The same text more than `max` times within `seconds`.
    duplicates: windowSchema(20, 3600).nullable(),
    // More than `max` messages within `seconds`.
    rate: windowSchema(60, 300).nullable(),
  })
  .refine((config) => config.duplicates || config.rate, { error: 'Tekrar veya hız sınırından en az birini aç.' });

export const automodActionsSchema = z
  .object({
    block: z.boolean(),
    // Shown to the sender instead of the default text.
    notice: z
      .string()
      .trim()
      .max(AUTOMOD_NOTICE_MAX, { error: `Uyarı en fazla ${AUTOMOD_NOTICE_MAX} karakter olabilir.` })
      .transform((notice) => notice || null)
      .nullable()
      .default(null),
    // A text channel of the server that gets a short report of each trigger.
    alertChannelId: z.uuid().nullable().default(null),
    timeoutMinutes: z
      .int()
      .min(1)
      .max(60 * 24 * 28)
      .nullable()
      .default(null),
  })
  .refine((actions) => actions.block || actions.alertChannelId || actions.timeoutMinutes, { error: 'En az bir işlem seç.' });

const ruleFields = {
  name: z
    .string()
    .trim()
    .min(1, { error: 'Kural adını gir.' })
    .max(64, { error: 'Kural adı en fazla 64 karakter olabilir.' }),
  enabled: z.boolean(),
  actions: automodActionsSchema,
  exemptRoleIds: z.array(z.uuid()).max(50).default([]).transform(dedupe),
  // A thread follows its parent channel.
  exemptChannelIds: z.array(z.uuid()).max(100).default([]).transform(dedupe),
};

// POST .../automod/rules and PUT .../automod/rules/:ruleId (the whole rule each time).
export const automodRuleSchema = z.discriminatedUnion('type', [
  z.object({ ...ruleFields, type: z.literal('KEYWORD'), config: automodKeywordConfigSchema }),
  z.object({ ...ruleFields, type: z.literal('LINK'), config: automodLinkConfigSchema }),
  z.object({ ...ruleFields, type: z.literal('MENTION_SPAM'), config: automodMentionConfigSchema }),
  z.object({ ...ruleFields, type: z.literal('SPAM'), config: automodSpamConfigSchema }),
]);
export type AutoModRuleInput = z.input<typeof automodRuleSchema>;
export type AutoModRuleData = z.output<typeof automodRuleSchema>;

export type AutoModRule = AutoModRuleData & { id: string; createdAt: string; updatedAt: string };

// GET .../automod/rules
export interface AutoModRulesResponse {
  rules: AutoModRule[];
}
export interface AutoModRuleResponse {
  rule: AutoModRule;
}
