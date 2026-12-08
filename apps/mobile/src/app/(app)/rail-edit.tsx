import { normalizeServerRail, SERVER_FOLDER_NAME_MAX, type ServerRailEntry, type ServerRailFolder, type ServerSummary } from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { errorText } from '../../api';
import { BarAction, BarActions, BottomBar, PickRow, UnsavedChanges } from '../../channelSettings';
import { ColorSwatches } from '../../components/ColorSwatches';
import { ScreenHeader } from '../../components/ScreenHeader';
import { useSettingsStyles } from '../../components/SettingsList';
import { Button, EmptyState, Field, Icon, IconButton, ListSkeleton, ServerIcon, Sheet, SheetGroup, SheetHeader, SheetItem, SheetScroll } from '../../components/ui';
import { upper } from '../../i18n';
import { saveRail, useServerRail, useServers } from '../../servers';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';

type Picked = { kind: 'server'; id: string; folderId: string | null } | { kind: 'folder'; id: string } | null;

// Hermes has no crypto.randomUUID; a folder id only has to be unique within this user's rail.
const newId = () =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });

const swap = <T,>(list: T[], from: number, to: number) => {
  const next = [...list];
  [next[from], next[to]] = [next[to]!, next[from]!];
  return next;
};

const withoutEmpty = (entries: ServerRailEntry[]) => entries.filter((e) => e.type === 'server' || e.serverIds.length > 0);

const withoutServers = (entries: ServerRailEntry[], ids: string[]) =>
  entries.flatMap((e): ServerRailEntry[] => {
    if (e.type === 'server') return ids.includes(e.id) ? [] : [e];
    return [{ ...e, serverIds: e.serverIds.filter((id) => !ids.includes(id)) }];
  });

// Up or down one place; a server at either end of its folder steps out of it, next to the folder.
function moveEntry(entries: ServerRailEntry[], picked: NonNullable<Picked>, step: -1 | 1): ServerRailEntry[] {
  if (picked.kind === 'folder' || !picked.folderId) {
    const index = entries.findIndex((e) => e.type === picked.kind && e.id === picked.id);
    const to = index + step;
    return index === -1 || to < 0 || to >= entries.length ? entries : swap(entries, index, to);
  }
  const folderIndex = entries.findIndex((e) => e.id === picked.folderId);
  const folder = entries[folderIndex];
  if (folder?.type !== 'folder') return entries;
  const index = folder.serverIds.indexOf(picked.id);
  const to = index + step;
  if (to >= 0 && to < folder.serverIds.length) {
    return entries.map((e) => (e === folder ? { ...folder, serverIds: swap(folder.serverIds, index, to) } : e));
  }
  return takeOut(entries, picked.id, folder.id, step < 0 ? 'before' : 'after');
}

function takeOut(entries: ServerRailEntry[], serverId: string, folderId: string, place: 'before' | 'after') {
  const next = withoutServers(entries, [serverId]);
  const at = next.findIndex((e) => e.id === folderId) + (place === 'after' ? 1 : 0);
  return withoutEmpty([...next.slice(0, at), { type: 'server', id: serverId }, ...next.slice(at)]);
}

export default function RailEdit() {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const servers = useServers();
  const rail = useServerRail();
  const [draft, setDraft] = useState<ServerRailEntry[] | null>(null);
  const [picked, setPicked] = useState<Picked>(null);
  const [grouping, setGrouping] = useState<string[] | null>(null);
  const [sheet, setSheet] = useState<'folder' | 'moveTo' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const title = t('channelSettings.rail.title');
  if (!rail || !servers.data) {
    return (
      <View style={[settingsStyles.root, { paddingTop: insets.top }]}>
        <ScreenHeader title={title} />
        {servers.isError ? (
          <EmptyState
            title={errorText(servers.error)}
            action={<Button title={t('actions.retry')} variant="secondary" onPress={() => void servers.refetch()} />}
          />
        ) : (
          <ListSkeleton rows={8} avatar />
        )}
      </View>
    );
  }

  const entries = draft ?? rail;
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(rail);
  const byId = new Map(servers.data.map((s) => [s.id, s]));
  const folders = entries.filter((e): e is ServerRailFolder => e.type === 'folder');
  const folderLabel = (folder: ServerRailFolder) =>
    folder.name ?? t('channelSettings.rail.unnamedFolder', { names: folder.serverIds.map((id) => byId.get(id)?.name ?? '').join(', ') });
  const pickedFolder = picked?.kind === 'folder' ? folders.find((f) => f.id === picked.id) : undefined;

  const change = (next: ServerRailEntry[]) => {
    setError(null);
    setDraft(next);
  };
  const toggle = (next: NonNullable<Picked>) => setPicked(picked?.id === next.id ? null : next);

  const topIndex = picked ? entries.findIndex((e) => e.id === (picked.kind === 'server' && picked.folderId ? picked.folderId : picked.id)) : -1;
  const inFolder = picked?.kind === 'server' && picked.folderId !== null;
  const canUp = inFolder || topIndex > 0;
  const canDown = inFolder || (topIndex !== -1 && topIndex < entries.length - 1);

  const move = (step: -1 | 1) => {
    if (!picked) return;
    const next = moveEntry(entries, picked, step);
    change(next);
    // A server that stepped out of its folder is now a top-level entry.
    if (picked.kind === 'server' && picked.folderId && next.some((e) => e.type === 'server' && e.id === picked.id)) {
      setPicked({ kind: 'server', id: picked.id, folderId: null });
    }
  };

  const createFolder = (ids: string[]) => {
    const ordered = entries.flatMap((e) => (e.type === 'server' ? [e.id] : e.serverIds)).filter((id) => ids.includes(id));
    const folder: ServerRailFolder = { type: 'folder', id: newId(), name: null, color: null, serverIds: ordered };
    // The folder takes the place of the first entry it draws a server from.
    let placed = false;
    const next = entries.flatMap((e) => {
      const hit = e.type === 'server' ? ids.includes(e.id) : e.serverIds.some((id) => ids.includes(id));
      const kept = withoutServers([e], ids);
      if (!hit || placed) return kept;
      placed = true;
      return [folder, ...kept];
    });
    change(withoutEmpty(next));
    setGrouping(null);
    setPicked({ kind: 'folder', id: folder.id });
    setSheet('folder');
  };

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      await saveRail(normalizeServerRail(draft, servers.data.map((s) => s.id)));
      setDraft(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const serverRow = (server: ServerSummary, folderId: string | null) => {
    const selected = grouping ? grouping.includes(server.id) : picked?.id === server.id;
    return (
      <PickRow
        key={server.id}
        indent={folderId !== null}
        leading={<ServerIcon server={server} size={32} />}
        label={server.name}
        selected={selected}
        onPress={() =>
          grouping
            ? setGrouping(selected ? grouping.filter((id) => id !== server.id) : [...grouping, server.id])
            : toggle({ kind: 'server', id: server.id, folderId })
        }
      />
    );
  };

  const showBar = grouping !== null || picked !== null || dirty || error !== null;

  return (
    <View style={[settingsStyles.root, { paddingTop: insets.top }]}>
      <ScreenHeader
        title={title}
        actions={
          servers.data.length > 1 &&
          !grouping && (
            <IconButton
              icon="folder"
              label={t('channelSettings.rail.newFolder')}
              color={colors.text}
              onPress={() => {
                setPicked(null);
                setGrouping([]);
              }}
            />
          )
        }
      />
      {entries.length === 0 ? (
        <EmptyState title={t('channelSettings.rail.empty')} />
      ) : (
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={[styles.content, { paddingBottom: (showBar ? 0 : insets.bottom) + space.xl }]}>
          <Text style={settingsStyles.sectionHint}>{t(grouping ? 'channelSettings.rail.pickServers' : 'channelSettings.rail.hint')}</Text>
          <View style={styles.list}>
            {entries.map((entry) => {
              if (entry.type === 'server') {
                const server = byId.get(entry.id);
                return server && serverRow(server, null);
              }
              const tint = entry.color ?? colors.fieldBorder;
              return (
                <View key={entry.id} style={[styles.folder, entry.color !== null && { backgroundColor: `${entry.color}1a` }]}>
                  <PickRow
                    leading={
                      <View style={[styles.folderIcon, { backgroundColor: `${tint}33` }]}>
                        <Icon name="folder" size={18} color={tint} />
                      </View>
                    }
                    label={folderLabel(entry)}
                    hint={entry.name ? undefined : upper(t('channelSettings.rail.folder'))}
                    selected={!grouping && picked?.id === entry.id}
                    disabled={grouping !== null}
                    onPress={() => toggle({ kind: 'folder', id: entry.id })}
                  />
                  {entry.serverIds.map((id) => {
                    const server = byId.get(id);
                    return server && serverRow(server, entry.id);
                  })}
                </View>
              );
            })}
          </View>
        </ScrollView>
      )}
      {showBar && (
        <BottomBar>
          {grouping ? (
            <View style={styles.groupingRow}>
              <View style={{ flex: 1 }}>
                <Button title={t('actions.cancel')} variant="secondary" onPress={() => setGrouping(null)} />
              </View>
              <View style={{ flex: 1 }}>
                <Button
                  title={t('channelSettings.rail.createFolder', { count: grouping.length })}
                  disabled={grouping.length < 2}
                  onPress={() => createFolder(grouping)}
                />
              </View>
            </View>
          ) : (
            picked && (
              <BarActions>
                <BarAction icon="arrowUp" label={t('channelSettings.order.moveUp')} disabled={!canUp} onPress={() => move(-1)} />
                <BarAction icon="arrowDown" label={t('channelSettings.order.moveDown')} disabled={!canDown} onPress={() => move(1)} />
                {picked.kind === 'folder' && (
                  <>
                    <BarAction icon="pencil" label={t('channelSettings.rail.editFolder')} onPress={() => setSheet('folder')} />
                    <BarAction
                      icon="layers"
                      label={t('channelSettings.rail.ungroup')}
                      onPress={() => {
                        change(entries.flatMap((e) => (e.id === picked.id && e.type === 'folder' ? e.serverIds.map((id) => ({ type: 'server' as const, id })) : [e])));
                        setPicked(null);
                      }}
                    />
                  </>
                )}
                {picked.kind === 'server' && picked.folderId && (
                  <BarAction
                    icon="logout"
                    label={t('channelSettings.rail.removeFromFolder')}
                    onPress={() => {
                      change(takeOut(entries, picked.id, picked.folderId!, 'after'));
                      setPicked({ ...picked, folderId: null });
                    }}
                  />
                )}
                {picked.kind === 'server' && !picked.folderId && folders.length > 0 && (
                  <BarAction icon="folder" label={t('channelSettings.rail.moveToFolder')} onPress={() => setSheet('moveTo')} />
                )}
              </BarActions>
            )
          )}
          {!grouping && (dirty || error) && (
            <UnsavedChanges
              error={error}
              busy={busy}
              onReset={() => {
                setError(null);
                setDraft(null);
                setPicked(null);
              }}
              onSave={() => void save()}
            />
          )}
        </BottomBar>
      )}

      <Sheet visible={sheet === 'moveTo'} onClose={() => setSheet(null)}>
        <SheetHeader title={t('channelSettings.rail.moveToFolder')} />
        <SheetScroll>
          <SheetGroup>
            {folders.map((folder) => (
              <SheetItem
                key={folder.id}
                leading={<Icon name="folder" color={folder.color ?? colors.fieldBorder} />}
                label={folderLabel(folder)}
                onPress={() => {
                  setSheet(null);
                  if (picked?.kind !== 'server') return;
                  change(withoutServers(entries, [picked.id]).map((e) => (e.id === folder.id && e.type === 'folder' ? { ...e, serverIds: [...e.serverIds, picked.id] } : e)));
                  setPicked({ ...picked, folderId: folder.id });
                }}
              />
            ))}
          </SheetGroup>
        </SheetScroll>
      </Sheet>

      <Sheet visible={sheet === 'folder' && pickedFolder !== undefined} onClose={() => setSheet(null)}>
        {pickedFolder && (
          <FolderForm
            key={pickedFolder.id}
            folder={pickedFolder}
            onDone={(folder) => {
              setSheet(null);
              change(entries.map((e) => (e.id === folder.id ? folder : e)));
            }}
          />
        )}
      </Sheet>
    </View>
  );
}

function FolderForm({ folder, onDone }: { folder: ServerRailFolder; onDone: (folder: ServerRailFolder) => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [name, setName] = useState(folder.name ?? '');
  const [color, setColor] = useState(folder.color);
  const done = () => onDone({ ...folder, name: name.trim() || null, color });
  return (
    <>
      <SheetHeader title={t('channelSettings.rail.editFolder')} />
      <View style={styles.form}>
        <Field
          label={t('channelSettings.rail.folderName')}
          value={name}
          onChangeText={setName}
          placeholder={t('channelSettings.rail.folder')}
          maxLength={SERVER_FOLDER_NAME_MAX}
          returnKeyType="done"
          onSubmitEditing={done}
        />
        <View style={{ gap: space.sm }}>
          <Text style={styles.label}>{upper(t('channelSettings.rail.folderColor'))}</Text>
          <ColorSwatches value={color} onChange={setColor} />
        </View>
        <Button title={t('actions.save')} onPress={done} />
      </View>
    </>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  content: { padding: space.md, gap: space.md },
  list: { backgroundColor: colors.surface, borderRadius: radius.xl, padding: space.xs, gap: 2 },
  folder: { borderRadius: radius.lg, backgroundColor: colors.base },
  folderIcon: { width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  groupingRow: { flexDirection: 'row', gap: space.sm },
  form: { paddingHorizontal: space.lg, paddingTop: space.sm, paddingBottom: space.sm, gap: space.lg },
  label: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
}));
