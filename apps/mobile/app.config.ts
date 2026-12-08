import type { ExpoConfig } from 'expo/config';

// Expo evaluates this file with Node as CommonJS; the app's TypeScript setup has no Node types.
declare const __dirname: string;
const { existsSync } = require('node:fs') as { existsSync: (path: string) => boolean };

const sunken = '#0e1116';

// Firebase's Android config; without it the app builds and runs with push turned off (see README.md).
const googleServicesFile = './google-services.json';
const pushEnabled = existsSync(`${__dirname}/${googleServicesFile}`);
// SISODA_STORE=play builds the Google Play bundle, which may only update through Play.
const playStore = process.env.SISODA_STORE === 'play';

// The Sisoda server the app talks to; src/config.ts reads the same variable.
const apiUrl = process.env.EXPO_PUBLIC_API_URL ?? 'https://localhost:8443';
// Links opened from anywhere (chat, browser, other apps) land in the app; see README.md for App Links.
const inviteHosts = [new URL(apiUrl).hostname];
const appleTeamId = process.env.APPLE_TEAM_ID;

// iOS permission prompts; the phone's language picks one through `locales`.
const permissionTexts = {
  tr: {
    NSMicrophoneUsageDescription: 'Ses kanallarında konuşmak, arama yapmak ve sesli mesaj kaydetmek için mikrofonu kullanır.',
    NSCameraUsageDescription: 'Görüntülü aramada ve ses kanallarında kameranı açmak, fotoğraf çekip göndermek için kamerayı kullanır.',
    NSPhotoLibraryUsageDescription: 'Sohbete resim ve video göndermek, profil resmi seçmek için fotoğraflarını kullanır.',
    NSPhotoLibraryAddUsageDescription: 'Sohbetteki resimleri fotoğraflarına kaydetmek için kullanır.',
  },
  en: {
    NSMicrophoneUsageDescription: 'Uses the microphone to talk in voice channels, make calls and record voice messages.',
    NSCameraUsageDescription: 'Uses the camera to turn on video in calls and voice channels, and to take photos to send.',
    NSPhotoLibraryUsageDescription: 'Uses your photos to send pictures and videos in chats and to pick a profile picture.',
    NSPhotoLibraryAddUsageDescription: 'Uses your photos to save pictures from chats.',
  },
};

// App Store privacy manifest entry: linked to the account, never used for tracking.
const collected = (type: string, purposes: string[]) => ({
  NSPrivacyCollectedDataType: `NSPrivacyCollectedDataType${type}`,
  NSPrivacyCollectedDataTypeLinked: true,
  NSPrivacyCollectedDataTypeTracking: false,
  NSPrivacyCollectedDataTypePurposes: purposes.map((purpose) => `NSPrivacyCollectedDataTypePurpose${purpose}`),
});

const config: ExpoConfig = {
  name: 'Sisoda',
  slug: 'sisoda',
  version: '1.0.5',
  scheme: 'sisoda',
  orientation: 'portrait',
  icon: './assets/icon.png',
  userInterfaceStyle: 'dark',
  backgroundColor: sunken,
  android: {
    package: 'app.sisoda',
    // Raise for every release: the in-app updater compares it with desktop/android.json.
    versionCode: 50,
    adaptiveIcon: { foregroundImage: './assets/adaptive-icon.png', backgroundColor: sunken },
    softwareKeyboardLayoutMode: 'resize',
    ...(pushEnabled && { googleServicesFile }),
    permissions: [
      'android.permission.RECORD_AUDIO',
      'android.permission.CAMERA',
      'android.permission.MODIFY_AUDIO_SETTINGS',
      'android.permission.BLUETOOTH_CONNECT',
      'android.permission.POST_NOTIFICATIONS',
      'android.permission.FOREGROUND_SERVICE',
      'android.permission.FOREGROUND_SERVICE_MICROPHONE',
      'android.permission.FOREGROUND_SERVICE_CAMERA',
      'android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION',
      'android.permission.WAKE_LOCK',
      // The in-app updater hands downloaded releases to the package installer.
      ...(playStore ? [] : ['android.permission.REQUEST_INSTALL_PACKAGES']),
    ],
    // Play allows broad photo access only to gallery-type apps; its build uses the system photo picker.
    blockedPermissions: playStore ? ['android.permission.READ_MEDIA_IMAGES', 'android.permission.READ_MEDIA_VISUAL_USER_SELECTED'] : [],
    intentFilters: [
      {
        action: 'VIEW',
        autoVerify: true,
        data: inviteHosts.flatMap((host) => ['/invite/', '/template/', '/oauth2/authorize'].map((pathPrefix) => ({ scheme: 'https', host, pathPrefix }))),
        category: ['BROWSABLE', 'DEFAULT'],
      },
    ],
  },
  ios: {
    bundleIdentifier: 'app.sisoda',
    appleTeamId,
    // Raise for every TestFlight upload; App Store Connect refuses a build number it has seen.
    buildNumber: '29',
    supportsTablet: true,
    associatedDomains: inviteHosts.map((host) => `applinks:${host}`),
    infoPlist: {
      ...permissionTexts.tr,
      // Keeps a voice channel or call going while the app is in the background or the screen is locked.
      UIBackgroundModes: ['audio'],
      ITSAppUsesNonExemptEncryption: false,
    },
    privacyManifests: {
      NSPrivacyTracking: false,
      NSPrivacyAccessedAPITypes: [
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults', NSPrivacyAccessedAPITypeReasons: ['CA92.1'] },
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp', NSPrivacyAccessedAPITypeReasons: ['C617.1', '0A2A.1', '3B52.1'] },
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategorySystemBootTime', NSPrivacyAccessedAPITypeReasons: ['35F9.1'] },
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryDiskSpace', NSPrivacyAccessedAPITypeReasons: ['E174.1', '85F4.1'] },
      ],
      NSPrivacyCollectedDataTypes: [
        ...['EmailAddress', 'UserID', 'DeviceID', 'EmailsOrTextMessages', 'PhotosorVideos', 'AudioData', 'CustomerSupport', 'OtherUserContent', 'OtherDataTypes'].map(
          (type) => collected(type, ['AppFunctionality']),
        ),
        collected('ProductInteraction', ['AppFunctionality', 'Analytics']),
      ],
    },
  },
  locales: { tr: { ios: permissionTexts.tr }, en: { ios: permissionTexts.en } },
  extra: { pushEnabled, playStore },
  plugins: [
    'expo-router',
    ['expo-localization', { supportedLocales: { ios: ['tr', 'en'] } }],
    // Button navigation icons follow the theme (src/app/_layout.tsx) instead of a system scrim.
    ['expo-navigation-bar', { enforceContrast: false }],
    [
      'expo-font',
      {
        fonts: [
          ...['400Regular', '400Regular_Italic', '500Medium', '600SemiBold', '700Bold'].map(
            (weight) => `./node_modules/@expo-google-fonts/figtree/${weight}/Figtree_${weight}.ttf`,
          ),
          './node_modules/@expo-google-fonts/ibm-plex-mono/400Regular/IBMPlexMono_400Regular.ttf',
        ],
      },
    ],
    ['expo-splash-screen', { image: './assets/logo-mark.png', imageWidth: 120, backgroundColor: sunken }],
    'expo-image-picker',
    ['expo-media-library', { granularPermissions: ['photo'], isAccessMediaLocationEnabled: false }],
    ['expo-audio', { enableBackgroundPlayback: false, enableBackgroundRecording: false }],
    // No APNs path yet (the API sends FCM data messages only), so iOS gets local notifications alone.
    ['expo-notifications', { icon: './assets/notification-icon.png', color: '#d99a5b', defaultChannel: 'messages_v2', sounds: ['./assets/sounds/message.mp3'], mode: 'production' }],
    // Sender avatars on iOS notifications (communication notifications). The extension has its own App ID
    // and store profile; the app group carries the payload key mapping set in src/push.ts.
    [
      '@pierrecapo/expo-notification-service-extension',
      {
        extensionBundleId: 'app.sisoda.NotificationServiceExtension',
        appGroupId: 'group.group.app.sisoda',
        signing: { style: 'manual', developmentTeam: appleTeamId, provisioningProfile: 'Sisoda NSE App Store', codeSignIdentity: 'Apple Distribution' },
      },
    ],
    ['./plugins/with-ios-release-signing.js', { profile: 'Sisoda App Store', identity: 'Apple Distribution' }],
    ['@livekit/react-native-expo-plugin', { android: { audioType: 'communication', enableScreenShareService: true } }],
    '@config-plugins/react-native-webrtc',
    './plugins/with-webrtc-proguard.js',
    './plugins/with-animated-webp.js',
    './plugins/with-release-size.js',
    './plugins/with-optional-features.js',
    [
      './plugins/with-dark-dialogs.js',
      { light: { background: '#f9fafb', text: '#1c232b', accent: '#a8662b' }, dark: { background: '#1a1f26', text: '#e8ecf1', accent: '#d99a5b' } },
    ],
    // Lets a debug build trust the local stack's self-signed certificate; see README.md.
    ['./plugins/with-dev-ca.js', { certificate: process.env.SISODA_DEV_CA }],
  ],
};

export default config;
