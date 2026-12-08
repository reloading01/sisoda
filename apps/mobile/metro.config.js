const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
const sharedRoot = path.resolve(__dirname, '../../packages/shared');

// apps/mobile is outside the root npm workspaces, so @sisoda/shared is read from its build output,
// and zod always resolves to this app's copy: z.config (error language) must reach shared's schemas.
config.watchFolders = [sharedRoot];
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === '@sisoda/shared') {
    return { type: 'sourceFile', filePath: path.join(sharedRoot, 'dist/index.js') };
  }
  if (moduleName === 'zod' || moduleName.startsWith('zod/')) {
    return context.resolveRequest({ ...context, originModulePath: path.join(__dirname, 'package.json') }, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
