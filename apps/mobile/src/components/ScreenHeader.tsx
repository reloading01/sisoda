import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { font, fonts, makeStyles, space, useColors } from '../theme';
import { IconButton } from './ui';

// Top bar of a pushed screen: back, title, optional actions on the right.
export function ScreenHeader({ title, subtitle, actions, close }: { title: string; subtitle?: string; actions?: ReactNode; close?: boolean }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View style={styles.header}>
      <IconButton
        icon={close ? 'close' : 'chevronLeft'}
        label={close ? t('actions.close') : t('actions.back')}
        color={colors.text}
        // A screen opened straight from a link has nothing under it to go back to.
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
      />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text accessibilityRole="header" numberOfLines={1} style={styles.title}>
          {title}
        </Text>
        {subtitle && (
          <Text numberOfLines={1} style={styles.subtitle}>
            {subtitle}
          </Text>
        )}
      </View>
      {actions}
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.xs,
    paddingRight: space.sm,
    minHeight: 56,
  },
  title: { color: colors.text, fontSize: 18, fontFamily: fonts.bold },
  subtitle: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular },
}));
