const { withGradleProperties } = require('expo/config-plugins');

// Server emoji are animated WebP; React Native's <Image> draws them only with this Fresco module on.
module.exports = function withAnimatedWebp(config) {
  return withGradleProperties(config, (config) => {
    config.modResults = config.modResults.filter((item) => !(item.type === 'property' && item.key === 'expo.webp.animated'));
    config.modResults.push({ type: 'property', key: 'expo.webp.animated', value: 'true' });
    return config;
  });
};
