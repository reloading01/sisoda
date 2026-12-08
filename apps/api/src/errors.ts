import type { ApiErrorBody, ErrorCode } from '@sisoda/shared';
import { z } from 'zod';
import { Prisma } from './generated/prisma/client.ts';

export class ApiError extends Error {
  retryAfter?: number;
  suspension?: { reason: string | null; until: string | null };

  constructor(
    readonly statusCode: number,
    readonly code: ErrorCode,
    message: string,
    readonly fields?: Record<string, string>,
    readonly englishFields?: Record<string, string>,
  ) {
    super(message);
  }

  toBody(): ApiErrorBody {
    return {
      error: { code: this.code, message: this.message, fields: this.fields, retryAfter: this.retryAfter, suspension: this.suspension },
    };
  }
}

export function rateLimited(retryAfterSeconds: number, message = 'Çok fazla deneme. Biraz bekleyip tekrar dene.') {
  const error = new ApiError(429, 'RATE_LIMITED', message);
  error.retryAfter = Math.max(1, Math.ceil(retryAfterSeconds));
  return error;
}

const englishZod = z.locales.en();

function issueFields(issues: z.core.$ZodIssue[]) {
  const fields: Record<string, string> = {};
  for (const issue of issues) {
    const path = issue.path.join('.');
    fields[path] ??= issue.message;
  }
  return fields;
}

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.output<T> {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  // zod's own messages follow the global Turkish locale; the language of the request is only known
  // to the error handler, so the English wording is produced here as well.
  const english = schema.safeParse(data, { error: englishZod.localeError });
  throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', issueFields(result.error.issues), issueFields(english.error!.issues));
}

export const unauthorized = () => new ApiError(401, 'UNAUTHORIZED', 'Oturumun sona erdi, tekrar giriş yap.');

// With the pg driver adapter, P2002 reports the violated index name instead of `meta.target`.
export function violatedUniqueIndex(error: unknown): string | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return null;
  const meta = error.meta as { driverAdapterError?: { cause?: { constraint?: { index?: string } } } } | undefined;
  return meta?.driverAdapterError?.cause?.constraint?.index ?? null;
}
