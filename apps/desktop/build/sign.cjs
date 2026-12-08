// The certificate's name has an Ö that codesign fails to match when electron-builder passes it by
// name, so the app is signed by the certificate's fingerprint instead.
const { signAsync } = require('@electron/osx-sign');

exports.default = (opts) => signAsync({ ...opts, identity: '8807891CB1560C9DF4E960AB0E6477231FE42111' });
