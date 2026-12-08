import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  // API processes; each serves HTTP and sockets on one core. The default leaves the rest of a
  // shared 6-core host to Postgres, LiveKit and other services.
  API_WORKERS: z.coerce.number().int().min(1).max(32).default(3),
  // Set by the primary process (src/main.ts) for each worker; worker 0 also runs the background jobs.
  API_WORKER_SLOT: z.coerce.number().int().min(0).default(0),
  DATABASE_URL: z.url(),
  REDIS_URL: z.url(),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  S3_ENDPOINT: z.url(),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  LIVEKIT_URL: z.url(),
  LIVEKIT_API_KEY: z.string().min(1),
  LIVEKIT_API_SECRET: z.string().min(32),
  // End-to-end encrypted voice; off until mixed web/app rooms are verified to carry audio.
  VOICE_E2EE: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  // Listeners one stage channel takes; its user limit counts speakers.
  STAGE_AUDIENCE_MAX: z.coerce.number().int().positive().default(200),
  PUBLIC_URL: z.url().transform((url) => url.replace(/\/+$/, '')),
  // Compose passes unset optional values as empty strings.
  CONTACT_EMAIL: z.union([z.literal('').transform(() => null), z.email()]).default(''),
  // Empty turns GIF search off.
  KLIPY_APP_KEY: z.string().default(''),
  // Empty keys turn Web Push off; the subject is a mailto: or https: contact for the push services.
  VAPID_PUBLIC_KEY: z.string().default(''),
  VAPID_PRIVATE_KEY: z.string().default(''),
  VAPID_SUBJECT: z.union([z.literal(''), z.string().regex(/^(mailto:|https:\/\/)/)]).default(''),
  // Path to the Firebase service account key (JSON); empty turns phone app pushes off.
  FCM_SERVICE_ACCOUNT_FILE: z.string().default(''),
  FCM_API_URL: z.url().transform((url) => url.replace(/\/+$/, '')).default('https://fcm.googleapis.com'),
  // Apple Push Notification service token key (.p8) for the iOS app; an empty file path turns iOS pushes off.
  APNS_KEY_FILE: z.string().default(''),
  APNS_KEY_ID: z.string().default(''),
  APNS_TEAM_ID: z.string().default(''),
  APNS_TOPIC: z.string().default('app.sisoda'),
  APNS_HOST: z.url().transform((url) => url.replace(/\/+$/, '')).default('https://api.push.apple.com'),
  // OAuth apps for account connections; an empty pair hides that provider (Steam needs no key).
  SPOTIFY_CLIENT_ID: z.string().default(''),
  SPOTIFY_CLIENT_SECRET: z.string().default(''),
  GITHUB_CLIENT_ID: z.string().default(''),
  GITHUB_CLIENT_SECRET: z.string().default(''),
  // Last.fm API key for reading "now playing"; empty hides the Last.fm connection.
  LASTFM_API_KEY: z.string().default(''),
  // Only the e2e stack points this at a stand-in.
  LASTFM_API_URL: z.url().default('https://ws.audioscrobbler.com/2.0/'),
  DISCORD_API_URL: z.url().transform((url) => url.replace(/\/+$/, '')).default('https://discord.com/api/v10'),
  DISCORD_CDN_URL: z.url().transform((url) => url.replace(/\/+$/, '')).default('https://cdn.discordapp.com'),
  // The Sisoda Discord bot that copies message history; any of them empty hides "Discord sunucunu bağla".
  DISCORD_CLIENT_ID: z.string().default(''),
  DISCORD_CLIENT_SECRET: z.string().default(''),
  DISCORD_BOT_TOKEN: z.string().default(''),
  // Encrypts stored TOTP secrets; empty turns two-factor authentication off.
  TOTP_ENCRYPTION_KEY: z.union([z.literal(''), z.string().min(32)]).default(''),
  // SHA-256 fingerprints (AA:BB:..., comma-separated) of the certificates that sign the Android app;
  // passkeys made in the app are accepted only from these. deploy/Caddyfile's assetlinks.json lists the same ones.
  ANDROID_CERT_SHA256: z
    .string()
    .default('')
    .transform((value) => value.split(',').map((fingerprint) => fingerprint.trim().toUpperCase()).filter(Boolean))
    .pipe(z.array(z.string().regex(/^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/, 'AA:BB:... biçiminde 32 baytlık SHA-256 parmak izi olmalı'))),
  SMTP_HOST: z.string().default(''),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_SECURE: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  SMTP_USER: z.string().default(''),
  SMTP_PASS: z.string().default(''),
  SMTP_FROM: z.string().min(1).default('Sisoda <sisoda@localhost>'),
  // Off where test addresses (ornek.test) are used against Mailpit; such domains have no MX record.
  EMAIL_DOMAIN_CHECK: z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Ortam değişkenleri geçersiz:\n' + z.prettifyError(parsed.error));
  process.exit(1);
}

export const env = parsed.data;

// One process runs startup recovery, timers and queues; `npm run dev` (no cluster) is that process.
export const isLeader = env.API_WORKER_SLOT === 0;
