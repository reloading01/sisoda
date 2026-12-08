import type { ServerDetail, ServerExport, ServerExportResponse } from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Directory } from 'expo-file-system';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../../dialog';
import { api, downloadTo, errorText, queryClient, useCurrentUser } from '../../../api';
import { InfoRow, Section, SettingsScreen, useSettingsStyles } from '../../../components/SettingsList';
import { Button, copyText, ErrorText, IconButton, ListSkeleton, pickerCancelled, ToggleRow } from '../../../components/ui';
import { apiUrl } from '../../../config';
import { formatBytes, formatDateTime } from '../../../format';
import { upper } from '../../../i18n';
import { patchServer } from '../../../serverAdmin';
import { SettingsGate } from '../../../serverSettings';
import { Hint, QueryError } from '../../../serverTools';
import { serverKeys } from '../../../servers';
import { font, fonts, makeStyles, space, useColors } from '../../../theme';

function ExportSection({ serverId }: { serverId: string }) {
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const key = serverKeys.export(serverId);
  const state = useQuery({ queryKey: key, queryFn: () => api<ServerExportResponse>(`/api/servers/${serverId}/exports`) });
  const request = useMutation({
    mutationFn: () => api<ServerExportResponse>(`/api/servers/${serverId}/exports`, { method: 'POST' }),
    onSuccess: (data) => queryClient.setQueryData(key, data),
    // A 409 or 429 means the shown state is stale: one is already running or the day's export is done.
    onError: () => void queryClient.invalidateQueries({ queryKey: key }),
  });
  const [downloading, setDownloading] = useState(false);
  const current = state.data?.export ?? null;
  const busy = current?.status === 'PENDING' || current?.status === 'RUNNING';
  const nextAllowedAt = state.data?.nextAllowedAt ?? null;

  const download = async (ready: ServerExport) => {
    setDownloading(true);
    try {
      const directory = await Directory.pickDirectoryAsync();
      const day = (ready.finishedAt ?? ready.createdAt).slice(0, 10);
      const file = directory.createFile(`sisoda-sunucu-${day}.zip`, 'application/zip');
      try {
        await downloadTo(`/api/servers/${serverId}/exports/${ready.id}/download`, file);
      } catch (err) {
        file.delete();
        throw err;
      }
      Alert.alert(t('serverAdmin.archive.exportTitle'), t('serverAdmin.archive.saved', { name: file.name }));
    } catch (err) {
      if (pickerCancelled(err)) return;
      console.error('Downloading the server export failed', err);
      Alert.alert(t('serverAdmin.archive.exportTitle'), t('serverAdmin.archive.downloadFailed', { reason: errorText(err) }));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <View style={{ gap: space.md }}>
      <Text style={settingsStyles.section}>{upper(t('serverAdmin.archive.exportTitle'))}</Text>
      <Hint>{t('serverAdmin.archive.exportDescription')}</Hint>
      {state.isPending ? (
        <ListSkeleton rows={3} />
      ) : state.isError ? (
        <QueryError error={state.error} onRetry={() => void state.refetch()} />
      ) : (
        <>
          {current && (
            <Section hint={current.status === 'READY' && current.skippedFiles > 0 ? t('serverAdmin.archive.skippedHint') : undefined}>
              <View accessibilityLiveRegion="polite">
                <InfoRow label={t('serverAdmin.archive.status.label')} value={t(`serverAdmin.archive.status.${current.status}`)} />
              </View>
              {current.status === 'READY' ? (
                <>
                  {current.size !== null && <InfoRow label={t('serverAdmin.archive.size')} value={formatBytes(current.size)} />}
                  <InfoRow label={t('serverAdmin.archive.included')} value={String(current.includedFiles)} />
                  {current.skippedFiles > 0 && <InfoRow label={t('serverAdmin.archive.skipped')} value={String(current.skippedFiles)} />}
                  {current.expiresAt && <InfoRow label={t('serverAdmin.archive.expires')} value={formatDateTime(current.expiresAt)} />}
                </>
              ) : (
                <InfoRow label={t('serverAdmin.archive.requested')} value={formatDateTime(current.createdAt)} />
              )}
            </Section>
          )}
          {current?.status === 'FAILED' && <ErrorText>{t('serverAdmin.archive.failed')}</ErrorText>}
          {current?.status === 'READY' &&
            (current.requestedById === me.id ? (
              <Button title={t('serverAdmin.archive.download')} busy={downloading} onPress={() => void download(current)} />
            ) : (
              <Hint>{t('serverAdmin.archive.notMine')}</Hint>
            ))}
          <Button
            title={t('serverAdmin.archive.request')}
            variant={current?.status === 'READY' ? 'secondary' : 'primary'}
            busy={request.isPending}
            disabled={busy || !!nextAllowedAt}
            onPress={() => request.mutate()}
          />
          {request.error && <ErrorText>{errorText(request.error)}</ErrorText>}
          <Hint>{nextAllowedAt && !busy ? t('serverAdmin.archive.next', { date: formatDateTime(nextAllowedAt) }) : t('serverAdmin.archive.exportNote')}</Hint>
        </>
      )}
    </View>
  );
}

function PublicArchive({ server }: { server: ServerDetail }) {
  const colors = useColors();
  const styles = useStyles();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const hasArchive = server.channels.some((c) => c.archived && !c.private && !c.nsfw);
  const address = `${apiUrl}/archive/${server.id}`;

  const toggle = async (publicArchive: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await patchServer(server.id, { publicArchive });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: space.sm }}>
      <Section title={t('serverAdmin.archive.publicTitle')} hint={hasArchive ? undefined : t('serverAdmin.archive.publicNone')}>
        <View pointerEvents={busy ? 'none' : 'auto'} style={busy && { opacity: 0.5 }}>
          <ToggleRow
            label={t('serverAdmin.archive.publicSwitch')}
            hint={t('serverAdmin.archive.publicHint')}
            value={server.publicArchive}
            onChange={(value) => void toggle(value)}
          />
        </View>
        {server.publicArchive && hasArchive && (
          <View style={settingsStyles.row}>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={settingsStyles.rowSub}>{t('serverAdmin.archive.publicLink')}</Text>
              <Text selectable style={styles.link}>
                {address}
              </Text>
            </View>
            <IconButton
              icon={copied ? 'check' : 'copy'}
              label={copied ? t('serverTools.copied') : t('serverTools.copy')}
              color={copied ? colors.success : colors.muted}
              onPress={() => {
                void copyText(address);
                setCopied(true);
              }}
            />
          </View>
        )}
      </Section>
      {error && <ErrorText>{error}</ErrorText>}
    </View>
  );
}

function ArchiveSettings({ server }: { server: ServerDetail }) {
  const { t } = useTranslation();
  return (
    <SettingsScreen title={t('serverAdmin.archive.nav')} subtitle={server.name}>
      <ExportSection serverId={server.id} />
      <PublicArchive server={server} />
    </SettingsScreen>
  );
}

export default function ServerExportSettings() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="ownership" title={t('serverAdmin.archive.nav')}>
      {(server) => <ArchiveSettings server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  link: { color: colors.accent, fontSize: font.sm, fontFamily: fonts.medium },
}));
