import Constants from 'expo-constants';

// Inlined by Metro when the bundle is built; see README.md for pointing the app at a local stack.
export const apiUrl = (process.env.EXPO_PUBLIC_API_URL ?? 'https://localhost:8443').replace(/\/+$/, '');

// The API returns file and avatar URLs relative to its own origin.
export const absoluteUrl = (url: string) => (url.startsWith('/') ? `${apiUrl}${url}` : url);

// Built with SISODA_STORE=play: updates come from Google Play and the gallery is reached only through the system photo picker.
export const playBuild = Constants.expoConfig?.extra?.playStore === true;
