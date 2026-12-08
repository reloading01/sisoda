import { englishMessage, type ApiErrorBody } from '@sisoda/shared';
import type { FastifyRequest } from 'fastify';
import type { ApiError } from './errors.ts';

export type Language = 'tr' | 'en';

// The first Turkish or English tag wins; clients list tags in order of preference.
export function requestLanguage(request: FastifyRequest): Language {
  for (const part of (request.headers['accept-language'] ?? '').split(',')) {
    const tag = part.trim().toLowerCase();
    if (tag.startsWith('en')) return 'en';
    if (tag.startsWith('tr')) return 'tr';
  }
  return 'tr';
}

const untranslated = new Set<string>();

function toEnglish(message: string, request: FastifyRequest) {
  const english = englishMessage(message);
  if (english !== undefined) return english;
  if (!untranslated.has(message)) {
    untranslated.add(message);
    request.log.debug({ message }, 'API message has no English translation');
  }
  return message;
}

export function errorBody(error: ApiError, request: FastifyRequest): ApiErrorBody {
  const body = error.toBody();
  if (requestLanguage(request) === 'tr') return body;
  const { code, message, fields } = body.error;
  const englishFields =
    fields &&
    Object.fromEntries(
      Object.entries(fields).map(([path, text]) => {
        // A message that changed with zod's locale is zod's own; the rest come from our schemas.
        const zodText = error.englishFields?.[path];
        return [path, zodText !== undefined && zodText !== text ? zodText : toEnglish(text, request)];
      }),
    );
  return {
    error: { code, message: toEnglish(message, request), fields: englishFields, retryAfter: body.error.retryAfter, suspension: body.error.suspension },
  };
}
