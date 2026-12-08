import { z } from 'zod';
import type { PublicUser } from './auth.js';
import { timeZoneSchema } from './users.js';

// Question of the day and birthdays. GET /api/servers/:serverId/rituals and PATCH the same address
// need MANAGE_SERVER. Questions go out at questionMinute (minutes after midnight in timeZone),
// birthdays at BIRTHDAY_MINUTE; null channels turn either off.
export const questionLanguages = ['tr', 'en'] as const;
export type QuestionLanguage = (typeof questionLanguages)[number];
export const BIRTHDAY_MINUTE = 9 * 60;

export interface ServerRituals {
  questionChannelId: string | null;
  questionMinute: number;
  questionLanguage: QuestionLanguage;
  birthdayChannelId: string | null;
  timeZone: string;
}
export interface ServerRitualsResponse {
  rituals: ServerRituals;
}

export const updateRitualsSchema = z
  .object({
    questionChannelId: z.uuid().nullable(),
    questionMinute: z.int().min(0).max(1439),
    questionLanguage: z.enum(questionLanguages),
    birthdayChannelId: z.uuid().nullable(),
    timeZone: timeZoneSchema,
  })
  .partial()
  .refine((value) => Object.values(value).some((v) => v !== undefined), { error: 'Değişiklik yok.' });
export type UpdateRitualsInput = z.infer<typeof updateRitualsSchema>;

// Members suggest questions; managers approve or delete them. Approved ones are asked before the
// built-in list, oldest first, each once.
export const DAILY_QUESTION_MAX = 200;
export const PENDING_QUESTIONS_MAX = 100;
export const suggestQuestionSchema = z.object({
  text: z
    .string()
    .transform((text) => text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim())
    .pipe(
      z
        .string()
        .min(5, { error: 'Soru en az 5 karakter olmalı.' })
        .max(DAILY_QUESTION_MAX, { error: `Soru en fazla ${DAILY_QUESTION_MAX} karakter olabilir.` }),
    ),
});

export type DailyQuestionStatus = 'PENDING' | 'APPROVED';
export interface DailyQuestionSuggestion {
  id: string;
  text: string;
  // Null once the account is deleted.
  author: PublicUser | null;
  status: DailyQuestionStatus;
  createdAt: string;
}
// GET /api/servers/:serverId/questions (MANAGE_SERVER): suggestions not asked yet, oldest first.
export interface DailyQuestionsResponse {
  questions: DailyQuestionSuggestion[];
}
export interface DailyQuestionResponse {
  question: DailyQuestionSuggestion;
}

// Newcomers: members who joined in the last NEWCOMER_DAYS days and have not written anything in the
// server yet. GET /api/servers/:serverId/newcomers is for members holding a greeter role.
export const NEWCOMER_DAYS = 7;
export interface Newcomer {
  user: PublicUser;
  joinedAt: string;
  // Friends get a DM; everyone else a mention in the system channel.
  friend: boolean;
  greetedBy: PublicUser | null;
  greetedAt: string | null;
}
export interface NewcomersResponse {
  newcomers: Newcomer[];
  // Where non-friends are greeted; null when the server has none or the viewer can't write there.
  greetChannelId: string | null;
}
// POST /api/servers/:serverId/newcomers/:userId/greet: opens (or finds) the DM with a friend, or
// posts the greeting in the system channel as the greeter.
export interface GreetResponse {
  newcomer: Newcomer;
  // The DM to open for a friend; null when the greeting went to the system channel.
  dmChannelId: string | null;
  channelId: string;
  messageId: string | null;
}
