const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod } = require('expo/config-plugins');

// R8 in release builds strips WebRTC's JNI-called classes and stops on one LiveKit never ships.
const rules = `
# LiveKit WebRTC (added by plugins/with-webrtc-proguard.js)
-keep class livekit.org.webrtc.** { *; }
-keep class com.oney.WebRTCModule.** { *; }
-dontwarn livekit.org.jni_zero.JniZeroJni
`;

module.exports = function withWebrtcProguard(config) {
  return withDangerousMod(config, [
    'android',
    (config) => {
      const file = path.join(config.modRequest.platformProjectRoot, 'app/proguard-rules.pro');
      const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      if (!current.includes('with-webrtc-proguard')) fs.writeFileSync(file, current + rules);
      return config;
    },
  ]);
};
