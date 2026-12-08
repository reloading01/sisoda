const { withAndroidManifest } = require('expo/config-plugins');

// Play reads the portrait lock and the Wi-Fi state permission as required hardware and hides the app
// from devices without them (Chromebooks, some tablets); the app works on those too.
const optional = ['android.hardware.screen.portrait', 'android.hardware.wifi'];

module.exports = function withOptionalFeatures(config) {
  return withAndroidManifest(config, (config) => {
    const manifest = config.modResults.manifest;
    const features = (manifest['uses-feature'] ?? []).filter((f) => !optional.includes(f.$['android:name']));
    manifest['uses-feature'] = [...features, ...optional.map((name) => ({ $: { 'android:name': name, 'android:required': 'false' } }))];
    return config;
  });
};
