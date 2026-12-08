const { withGradleProperties } = require('expo/config-plugins');

// The sideloaded APK is downloaded by every user on every update, so it ships arm64 only (every
// phone since about 2019), with native libraries compressed in the APK and unused resources dropped.
// A `-PreactNativeArchitectures=...` flag on the gradle command still overrides the ABI list.
const properties = {
  reactNativeArchitectures: 'arm64-v8a',
  'expo.useLegacyPackaging': 'true',
  'android.enableShrinkResourcesInReleaseBuilds': 'true',
};

module.exports = function withReleaseSize(config) {
  return withGradleProperties(config, (config) => {
    config.modResults = config.modResults.filter((item) => !(item.type === 'property' && item.key in properties));
    for (const [key, value] of Object.entries(properties)) config.modResults.push({ type: 'property', key, value });
    return config;
  });
};
