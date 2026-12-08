import Passkeys from '../modules/passkeys';
import i18next from './i18n';

// iOS has no passkey module yet, so the buttons and the settings section stay hidden there.
export const passkeysSupported = Passkeys !== null;

const codes = ['NO_SCREEN_LOCK', 'NO_PLAY_SERVICES', 'NO_PROVIDER', 'NO_CREDENTIAL', 'CANCELLED', 'EXISTS'];

// Rejects with a message ready to show; the server's options and the device's answer pass through as JSON.
async function call(run: () => Promise<string>): Promise<Record<string, unknown>> {
  try {
    return JSON.parse(await run()) as Record<string, unknown>;
  } catch (err) {
    const code = err instanceof Error && 'code' in err ? String(err.code) : '';
    if (codes.includes(code)) throw new Error(i18next.t(`security.passkeys.errors.${code}`));
    console.error('Passkey request failed', err);
    throw new Error(i18next.t('security.passkeys.errors.FAILED', { reason: err instanceof Error ? err.message : String(err) }));
  }
}

export const createPasskey = (options: Record<string, unknown>) => call(() => Passkeys!.create(JSON.stringify(options)));
export const getPasskey = (options: Record<string, unknown>) => call(() => Passkeys!.get(JSON.stringify(options)));
