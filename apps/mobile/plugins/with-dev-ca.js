const fs = require('node:fs');
const path = require('node:path');
const { withAndroidManifest, withDangerousMod } = require('expo/config-plugins');

// The local stack (https://localhost:8443) uses Caddy's own CA. With `certificate` set at prebuild,
// debuggable builds trust it (debug-overrides are ignored in release builds) and may reach Metro
// over plain HTTP on localhost. Without it the generated project is left as is.
const networkConfig = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">localhost</domain>
    <domain includeSubdomains="false">10.0.2.2</domain>
  </domain-config>
  <debug-overrides>
    <trust-anchors>
      <certificates src="system" />
      <certificates src="@raw/sisoda_dev_ca" />
    </trust-anchors>
  </debug-overrides>
</network-security-config>
`;

module.exports = function withDevCa(config, { certificate } = {}) {
  if (!certificate) return config;
  const source = path.resolve(certificate);
  if (!fs.existsSync(source)) throw new Error(`SISODA_DEV_CA points to a missing file: ${source}`);

  config = withDangerousMod(config, [
    'android',
    (config) => {
      const res = path.join(config.modRequest.platformProjectRoot, 'app/src/main/res');
      fs.mkdirSync(path.join(res, 'raw'), { recursive: true });
      fs.mkdirSync(path.join(res, 'xml'), { recursive: true });
      fs.copyFileSync(source, path.join(res, 'raw/sisoda_dev_ca.crt'));
      fs.writeFileSync(path.join(res, 'xml/network_security_config.xml'), networkConfig);
      return config;
    },
  ]);
  return withAndroidManifest(config, (config) => {
    config.modResults.manifest.application[0].$['android:networkSecurityConfig'] = '@xml/network_security_config';
    return config;
  });
};
