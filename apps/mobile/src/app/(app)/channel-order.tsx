import { hasPermission, Permission, type ServerDetail, type ServerLayout, type UpdateLayoutInput } from '@sisoda/shared';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, errorText } from '../../api';
import {
  BarAction,
  BarActions,
  BottomBar,
  CategorySheet,
  PickRow,
  refreshServer,
  ScopeFallback,
  UnsavedChanges,
} from '../../channelSettings';
import { ScreenHeader } from '../../components/ScreenHeader';
import { useSettingsStyles } from '../../components/SettingsList';
import { EmptyState, Icon } from '../../components/ui';
import { upper } from '../../i18n';
import { byPosition, channelTypeIcons, setLayout, useServer } from '../../servers';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';

// Channel ids per group; NONE is the uncategorized group shown above all categories (web: channels.tsx).
const NONE = 'none';
interface Groups {
  categoryIds: string[];
  channels: Record<string, string[]>;
}

function toGroups(server: ServerLayout): Groups {
  const categoryIds = [...server.categories].sort(byPosition).map((c) => c.id);
  const channels: Record<string, string[]> = {};
  for (const key of [NONE, ...categoryIds]) {
    channels[key] = server.channels
      .filter((c) => (c.categoryId ?? NONE) === key)
      .sort(byPosition)
      .map((c) => c.id);
  }
  return { categoryIds, channels };
}

function layoutBody(groups: Groups): UpdateLayoutInput {
  return {
    categoryIds: groups.categoryIds,
    channels: [NONE, ...groups.categoryIds].flatMap((key) => (groups.channels[key] ?? []).map((id) => ({ id, categoryId: key === NONE ? null : key }))),
  };
}

function applyGroups(server: ServerLayout, groups: Groups): ServerLayout {
  const placement = new Map<string, { categoryId: string | null; position: number }>();
  for (const [key, ids] of Object.entries(groups.channels)) {
    ids.forEach((id, position) => placement.set(id, { categoryId: key === NONE ? null : key, position }));
  }
  return {
    categories: server.categories.map((c) => ({ ...c, position: groups.categoryIds.indexOf(c.id) })),
    channels: server.channels.map((c) => ({ ...c, ...placement.get(c.id) })),
  };
}

const groupOf = (groups: Groups, channelId: string) => Object.keys(groups.channels).find((key) => groups.channels[key]?.includes(channelId));

const swap = <T,>(list: T[], from: number, to: number) => {
  const next = [...list];
  [next[from], next[to]] = [next[to]!, next[from]!];
  return next;
};

// One step up or down; at either end of its group a channel crosses into the neighbouring group.
function moveChannel(groups: Groups, channelId: string, step: -1 | 1): Groups {
  const order = [NONE, ...groups.categoryIds];
  const from = groupOf(groups, channelId);
  if (!from) return groups;
  const ids = groups.channels[from] ?? [];
  const index = ids.indexOf(channelId);
  const to = index + step;
  if (to >= 0 && to < ids.length) return { ...groups, channels: { ...groups.channels, [from]: swap(ids, index, to) } };
  const neighbour = order[order.indexOf(from) + step];
  if (!neighbour) return groups;
  const target = groups.channels[neighbour] ?? [];
  return {
    ...groups,
    channels: {
      ...groups.channels,
      [from]: ids.filter((id) => id !== channelId),
      [neighbour]: step < 0 ? [...target, channelId] : [channelId, ...target],
    },
  };
}

function moveToGroup(groups: Groups, channelId: string, key: string): Groups {
  const from = groupOf(groups, channelId);
  if (!from || from === key) return groups;
  return {
    ...groups,
    channels: {
      ...groups.channels,
      [from]: (groups.channels[from] ?? []).filter((id) => id !== channelId),
      [key]: [...(groups.channels[key] ?? []), channelId],
    },
  };
}

type Picked = { kind: 'channel' | 'category'; id: string } | null;

export default function ChannelOrder() {
  const { t } = useTranslation();
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const server = useServer(serverId);
  if (!server.data || !hasPermission(server.data.permissions, Permission.MANAGE_CHANNELS)) {
    return <ScopeFallback title={t('channelSettings.order.title')} server={server} gone={t('channelSettings.noAccess')} />;
  }
  return <Arranger server={server.data} />;
}

function Arranger({ server }: { server: ServerDetail }) {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = useState<Groups | null>(null);
  const [picked, setPicked] = useState<Picked>(null);
  const [movingTo, setMovingTo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const base = toGroups(server);
  const groups = draft ?? base;
  const dirty = draft !== null && JSON.stringify(layoutBody(draft)) !== JSON.stringify(layoutBody(base));
  const channelsById = new Map(server.channels.map((c) => [c.id, c]));
  const categoriesById = new Map(server.categories.map((c) => [c.id, c]));
  const order = [NONE, ...groups.categoryIds];
  const pickedGroup = picked?.kind === 'channel' ? groupOf(groups, picked.id) : undefined;
  const pickedIndex = picked?.kind === 'channel' && pickedGroup ? (groups.channels[pickedGroup] ?? []).indexOf(picked.id) : -1;

  const change = (next: Groups) => {
    setError(null);
    setDraft(next);
  };
  const toggle = (next: Picked) => setPicked(picked?.id === next?.id ? null : next);

  const move = (step: -1 | 1) => {
    if (!picked) return;
    if (picked.kind === 'channel') return change(moveChannel(groups, picked.id, step));
    const index = groups.categoryIds.indexOf(picked.id);
    const to = index + step;
    if (index !== -1 && to >= 0 && to < groups.categoryIds.length) change({ ...groups, categoryIds: swap(groups.categoryIds, index, to) });
  };

  const canUp =
    picked?.kind === 'category'
      ? groups.categoryIds.indexOf(picked.id) > 0
      : picked?.kind === 'channel' && (pickedIndex > 0 || pickedGroup !== NONE);
  const canDown =
    picked?.kind === 'category'
      ? groups.categoryIds.indexOf(picked.id) < groups.categoryIds.length - 1
      : picked?.kind === 'channel' &&
        pickedGroup !== undefined &&
        (pickedIndex < (groups.channels[pickedGroup]?.length ?? 0) - 1 || pickedGroup !== order[order.length - 1]);

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      await api<void>(`/api/servers/${server.id}/layout`, { method: 'PUT', body: layoutBody(draft) });
      setLayout(server.id, applyGroups(server, draft));
      setDraft(null);
      setPicked(null);
    } catch (err) {
      setError(errorText(err));
      void refreshServer(server.id);
    } finally {
      setBusy(false);
    }
  };

  const showBar = picked !== null || dirty || error !== null;

  return (
    <View style={[settingsStyles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('channelSettings.order.title')} subtitle={server.name} />
      {server.channels.length === 0 && server.categories.length === 0 ? (
        <EmptyState title={t('channelSettings.order.empty')} />
      ) : (
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={[styles.content, { paddingBottom: (showBar ? 0 : insets.bottom) + space.xl }]}>
          <Text style={settingsStyles.sectionHint}>{t('channelSettings.order.hint')}</Text>
          {order.map((key) => {
            const category = key === NONE ? null : categoriesById.get(key);
            const ids = groups.channels[key] ?? [];
            return (
              <View key={key} style={styles.group}>
                {category ? (
                  <PickRow
                    leading={<Icon name="folder" size={20} color={colors.muted} />}
                    label={category.name}
                    selected={picked?.id === category.id}
                    onPress={() => toggle({ kind: 'category', id: category.id })}
                  />
                ) : (
                  <Text style={styles.noneTitle}>{upper(t('channelSettings.uncategorized'))}</Text>
                )}
                {ids.map((id) => {
                  const channel = channelsById.get(id);
                  if (!channel) return null;
                  return (
                    <PickRow
                      key={id}
                      indent={category !== null}
                      leading={<Icon name={channelTypeIcons[channel.type]} size={18} color={colors.faint} />}
                      label={channel.name}
                      selected={picked?.id === id}
                      onPress={() => toggle({ kind: 'channel', id })}
                    />
                  );
                })}
                {ids.length === 0 && (
                  <Text style={[styles.emptyGroup, category !== null && styles.emptyIndent]}>{t('channelSettings.order.emptyCategory')}</Text>
                )}
              </View>
            );
          })}
        </ScrollView>
      )}
      {showBar && (
        <BottomBar>
          {picked && (
            <BarActions>
              <BarAction icon="arrowUp" label={t('channelSettings.order.moveUp')} disabled={!canUp} onPress={() => move(-1)} />
              <BarAction icon="arrowDown" label={t('channelSettings.order.moveDown')} disabled={!canDown} onPress={() => move(1)} />
              {picked.kind === 'channel' && (
                <BarAction icon="move" label={t('channelSettings.order.moveTo')} onPress={() => setMovingTo(true)} />
              )}
            </BarActions>
          )}
          {(dirty || error) && (
            <UnsavedChanges
              error={error}
              busy={busy}
              onReset={() => {
                setError(null);
                setDraft(null);
              }}
              onSave={() => void save()}
            />
          )}
        </BottomBar>
      )}
      <CategorySheet
        visible={movingTo}
        categories={server.categories}
        value={pickedGroup === undefined || pickedGroup === NONE ? null : pickedGroup}
        onPick={(categoryId) => picked && change(moveToGroup(groups, picked.id, categoryId ?? NONE))}
        onClose={() => setMovingTo(false)}
      />
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  content: { padding: space.md, gap: space.md },
  group: { backgroundColor: colors.surface, borderRadius: radius.xl, padding: space.xs },
  noneTitle: {
    color: colors.faint,
    fontSize: font.xs,
    fontFamily: fonts.bold,
    letterSpacing: 0.5,
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
    paddingBottom: space.xs,
  },
  emptyGroup: { color: colors.faint, fontSize: font.sm, fontFamily: fonts.regular, paddingHorizontal: space.lg, paddingVertical: space.sm },
  emptyIndent: { paddingLeft: space.xl + space.lg },
}));
