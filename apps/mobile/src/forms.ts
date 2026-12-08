import type { z } from 'zod';
import { ApiError, errorText } from './api';
import { issueMessage } from './i18n';

export type FieldErrors = Record<string, string>;

// First message per top-level field, in the current language.
export function issuesByField(error: z.ZodError): FieldErrors {
  const fields: FieldErrors = {};
  for (const issue of error.issues) {
    const field = String(issue.path[0] ?? '');
    fields[field] ??= issueMessage(issue.message);
  }
  return fields;
}

// A failed request as form errors: per-field messages when the API names fields, else one for the form ('').
export function requestErrors(err: unknown): FieldErrors {
  if (err instanceof ApiError && err.fields) {
    return Object.fromEntries(Object.entries(err.fields).map(([field, message]) => [field, issueMessage(message)]));
  }
  return { '': errorText(err) };
}
