const { withXcodeProject } = require('expo/config-plugins');

// Store builds are signed by hand (no devices are registered for automatic signing). Setting the
// app target's own profile lets the notification extension keep the profile its plugin gives it,
// which a command-line PROVISIONING_PROFILE_SPECIFIER would override for every target.
module.exports = function withIosReleaseSigning(config, { profile, identity }) {
  return withXcodeProject(config, (config) => {
    const project = config.modResults;
    const target = project.getFirstTarget().firstTarget;
    const lists = project.pbxXCConfigurationList();
    const configs = project.pbxXCBuildConfigurationSection();
    for (const ref of lists[target.buildConfigurationList].buildConfigurations) {
      const settings = configs[ref.value].buildSettings;
      if (configs[ref.value].name !== 'Release') continue;
      settings.CODE_SIGN_STYLE = 'Manual';
      settings['"CODE_SIGN_IDENTITY[sdk=iphoneos*]"'] = `"${identity}"`;
      settings['"PROVISIONING_PROFILE_SPECIFIER[sdk=iphoneos*]"'] = `"${profile}"`;
    }
    return config;
  });
};
