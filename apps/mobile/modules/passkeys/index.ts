import { requireOptionalNativeModule } from 'expo';

// Android Credential Manager. Both take and return the WebAuthn JSON forms as strings:
// creation/request options in, RegistrationResponseJSON/AuthenticationResponseJSON out.
// Rejections carry `code`: NO_SCREEN_LOCK, NO_PLAY_SERVICES, NO_PROVIDER, NO_CREDENTIAL, CANCELLED, EXISTS or FAILED.
interface PasskeysModule {
  create(requestJson: string): Promise<string>;
  get(requestJson: string): Promise<string>;
}

// Android only: null on iOS.
export default requireOptionalNativeModule<PasskeysModule>('SisodaPasskeys');
