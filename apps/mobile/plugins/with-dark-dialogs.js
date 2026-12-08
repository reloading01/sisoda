const { withAndroidColors, withAndroidColorsNight, withAndroidStyles, AndroidConfig } = require('expo/config-plugins');

// React Native's Alert uses the system dialog theme, which follows the phone, not the app's theme.
// This gives alerts the app's surface, text and copper buttons; the night set is used while the app
// runs a dark theme (Appearance.setColorScheme in src/app/_layout.tsx).
const dialogStyle = 'SisodaAlertDialog';
const names = { background: 'sisoda_dialog_background', text: 'sisoda_dialog_text', accent: 'sisoda_dialog_accent' };

function withColors(xml, palette) {
  for (const [key, name] of Object.entries(names)) xml = AndroidConfig.Colors.assignColorValue(xml, { name, value: palette[key] });
  return xml;
}

module.exports = function withDarkDialogs(config, { light, dark }) {
  config = withAndroidColors(config, (config) => {
    config.modResults = withColors(config.modResults, light);
    return config;
  });
  config = withAndroidColorsNight(config, (config) => {
    config.modResults = withColors(config.modResults, dark);
    return config;
  });
  return withAndroidStyles(config, (config) => {
    const styles = config.modResults;
    styles.resources.style = (styles.resources.style ?? []).filter((style) => style.$.name !== dialogStyle);
    styles.resources.style.push({
      $: { name: dialogStyle, parent: 'ThemeOverlay.AppCompat.Dialog.Alert' },
      item: [
        { $: { name: 'android:background' }, _: `@color/${names.background}` },
        { $: { name: 'android:textColorPrimary' }, _: `@color/${names.text}` },
        { $: { name: 'android:textColor' }, _: `@color/${names.text}` },
        { $: { name: 'colorAccent' }, _: `@color/${names.accent}` },
        { $: { name: 'android:colorAccent' }, _: `@color/${names.accent}` },
      ],
    });
    const appTheme = AndroidConfig.Styles.getAppThemeGroup();
    for (const name of ['alertDialogTheme', 'android:alertDialogTheme']) {
      config.modResults = AndroidConfig.Styles.assignStylesValue(config.modResults, {
        add: true,
        parent: appTheme,
        name,
        value: `@style/${dialogStyle}`,
      });
    }
    return config;
  });
};
