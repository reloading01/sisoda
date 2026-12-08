export const errorCodes = [
  'VALIDATION',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'RATE_LIMITED',
  'INVALID_CREDENTIALS',
  'EMAIL_TAKEN',
  'USERNAME_TAKEN',
  'INVALID_INVITE',
  'CONFLICT',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_MEDIA',
  'EMAIL_NOT_VERIFIED',
  'TERMS_NOT_ACCEPTED',
  // An instance admin suspended the account; `suspension` says why and until when.
  'ACCOUNT_SUSPENDED',
  // An AutoMod rule refused the message; `message` is the notice for the sender.
  'AUTOMOD_BLOCKED',
  'INTERNAL',
] as const;
export type ErrorCode = (typeof errorCodes)[number];

// Every non-2xx API response has this body; `message` follows Accept-Language (Turkish unless English is asked for) and is safe to show to the user.
export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    fields?: Record<string, string>;
    // Set on 429: seconds until the request may be tried again (also in the Retry-After header).
    retryAfter?: number;
    // With ACCOUNT_SUSPENDED; until null = until an admin lifts it.
    suspension?: { reason: string | null; until: string | null };
  };
}
