import { displayNameOf, Permission, type PublicUser, type ServerDetail } from '@sisoda/shared';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../dialog';
import { api, errorText, useCurrentUser } from '../api';
import { openLocation } from '../navigation';
import { canAny, displayName, hierarchy, upsertMember, useMembers, useServer, useServerDetails, useServers, type Member } from '../servers';
import { closeProfile, openProfile, userMenu, type UserMenuTarget } from '../sheets';
import { acceptFriend, blockUser, openDm, removeFriend, sendFriendRequest, setFriendNickname, unblockUser, useRelationships } from '../social';
import { font, fonts, makeStyles, space, useColors } from '../theme';
import { startCall } from '../voice/calls';
import { setUserMuted, setUserVolume, useRoomParticipants, useVoice, useVoiceStates } from '../voice/connection';
import { useVoicePrefs, volumeOf } from '../voice/prefs';
import { NameForm, NicknameForm } from './ServerMenu';
import { AppCommandItems, useAppCommands } from './ComposerExtras';
import { Avatar, copyText, ServerIcon, Sheet, SheetGroup, SheetHeader, SheetItem, SheetScroll, Slider } from './ui';

const closeUserMenu = () => userMenu.set(null);

const timeoutMinutes = [1, 5, 10, 60, 1440, 10080] as const;

// The friend gets a DM with an invite card for each server picked here.
function InvitePage({ userId }: { userId: string }) {
  const { t } = useTranslation();
  const colors = useColors();
  const styles = useStyles();
  const servers = useServers();
  const details = useServerDetails((servers.data ?? []).map((s) => s.id));
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  const loading = servers.isPending || details.some((d) => d.isPending);
  const allowed = details.flatMap(({ data }) => (data && canAny(data.permissions, Permission.CREATE_INVITE | Permission.ADMINISTRATOR) ? [data] : []));
  const send = (server: ServerDetail) =>
    api<void>(`/api/servers/${server.id}/invites/send`, { method: 'POST', body: { userId } }).then(
      () => setSent((ids) => new Set(ids).add(server.id)),
      (err: unknown) => Alert.alert(t('userMenu.inviteToServer'), errorText(err)),
    );
  if (loading) return <ActivityIndicator color={colors.muted} style={styles.page} />;
  if (servers.isError) return <Text style={[styles.hint, styles.page]}>{errorText(servers.error)}</Text>;
  if (allowed.length === 0) return <Text style={[styles.hint, styles.page]}>{t('userMenu.noInviteServers')}</Text>;
  return (
    <SheetScroll>
      <SheetGroup>
        {allowed.map((server) => (
          <SheetItem
            key={server.id}
            leading={<ServerIcon server={server} size={28} />}
            label={server.name}
            hint={sent.has(server.id) ? t('userMenu.inviteSent') : t('userMenu.inviteSend')}
            selected={sent.has(server.id)}
            onPress={() => {
              if (!sent.has(server.id)) void send(server);
            }}
          />
        ))}
      </SheetGroup>
    </SheetScroll>
  );
}
const deleteMessageHours = [0, 1, 24, 168] as const;

type Page = 'menu' | 'roles' | 'nickname' | 'friendNickname' | 'timeout' | 'move' | 'ban' | 'apps' | 'invite';

// Mounted once in the signed-in layout.
export function UserMenu() {
  const current = userMenu.use();
  return (
    <Sheet visible={current !== null} onClose={closeUserMenu}>
      {current && <Body key={`${current.user.id}:${current.serverId}`} target={current} />}
    </Sheet>
  );
}

function Body({ target: { user, serverId, onMention, channelId } }: { target: UserMenuTarget }) {
  const colors = useColors();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const server = useServer(serverId).data;
  const members = useMembers(serverId).data;
  const member = members?.find((m) => m.user.id === user.id);
  const relationship = useRelationships().data?.find((r) => r.user.id === user.id);
  const voice = useVoice();
  const prefs = useVoicePrefs();
  const room = useRoomParticipants(voice.serverId, voice.channelId).participants;
  const voiceStates = useVoiceStates(serverId).data;
  const [page, setPage] = useState<Page>('menu');
  const apps = useAppCommands('user', member ? serverId : null, channelId);

  const self = user.id === me.id;
  const name = member ? displayName(member) : displayNameOf(user);
  const run = (title: string, action: () => Promise<unknown>) => {
    closeUserMenu();
    action().catch((err: unknown) => Alert.alert(title, errorText(err)));
  };
  const confirm = (title: string, text: string, action: () => Promise<unknown>) =>
    Alert.alert(title, text, [
      { text: t('actions.cancel'), style: 'cancel' },
      { text: title, style: 'destructive', onPress: () => run(title, action) },
    ]);

  const inMyRoom = !self && voice.status !== 'idle' && room.some((p) => p.user.id === user.id);
  const locallyMuted = prefs.mutedUsers.includes(user.id);
  // Where this person sits in this server's voice channels, for moderators.
  const inVoice = voiceStates?.flatMap((state) => state.participants.filter((p) => p.user.id === user.id).map((participant) => ({ channelId: state.channelId, participant })))[0];
  const voiceChannel = inVoice && server?.channels.find((c) => c.id === inVoice.channelId);
  const may = (perms: string | undefined, bit: bigint) => !!perms && canAny(perms, bit | Permission.ADMINISTRATOR);
  const ranks = server && member ? hierarchy(server, members, me.id).outranksMember(member) : false;
  const perms = server?.permissions;
  const voiceMod = (body: { muted?: boolean; deafened?: boolean }) =>
    api<unknown>(`/api/voice/${inVoice!.channelId}/participants/${user.id}`, { method: 'POST', body });

  const titles: Record<Page, string> = {
    menu: name,
    roles: t('userMenu.roles'),
    nickname: t('serverMenu.nickname'),
    friendNickname: t('looks.friendNickname.set'),
    timeout: t('userMenu.timeout'),
    move: t('userMenu.move'),
    ban: t('userMenu.ban'),
    apps: t('userMenu.apps'),
    invite: t('userMenu.inviteToServer'),
  };

  const header = (
    <SheetHeader
      leading={<Avatar user={user} size={40} ring={colors.surface} />}
      title={titles[page]}
      subtitle={page === 'menu' ? `@${user.username}` : name}
      onBack={page === 'menu' ? undefined : () => setPage('menu')}
    />
  );

  if (page !== 'menu') {
    return (
      <>
        {header}
        {page === 'roles' && server && member && <RolesPage server={server} members={members} member={member} />}
        {page === 'nickname' && server && member && (
          <NicknameForm serverId={server.id} userId={user.id} current={member.nickname} placeholder={displayNameOf(user)} onDone={closeUserMenu} />
        )}
        {page === 'friendNickname' && relationship && (
          <NameForm
            label={t('looks.friendNickname.label')}
            hint={t('looks.friendNickname.hint')}
            initial={relationship.nickname ?? ''}
            placeholder={displayNameOf(user)}
            maxLength={32}
            submit={t('looks.friendNickname.save')}
            onSubmit={async (value) => {
              await setFriendNickname(user.id, value.trim() || null);
              closeUserMenu();
            }}
          />
        )}
        {page === 'timeout' && server && member && <TimeoutPage serverId={server.id} member={member} />}
        {page === 'move' && server && inVoice && <MovePage server={server} userId={user.id} fromChannelId={inVoice.channelId} />}
        {page === 'ban' && server && <BanPage serverId={server.id} user={user} name={name} />}
        {page === 'apps' && channelId && (
          <SheetScroll>
            <SheetGroup>
              <AppCommandItems commands={apps} channelId={channelId} targetId={user.id} onDone={closeUserMenu} />
            </SheetGroup>
          </SheetScroll>
        )}
        {page === 'invite' && <InvitePage userId={user.id} />}
      </>
    );
  }

  const moderation = server && member && [
    may(perms, Permission.MANAGE_ROLES) && (ranks || self) && <SheetItem key="roles" icon="tag" label={t('userMenu.roles')} more onPress={() => setPage('roles')} />,
    ((self && may(perms, Permission.CHANGE_NICKNAME)) || (ranks && may(perms, Permission.MANAGE_NICKNAMES))) && (
      <SheetItem key="nick" icon="pencil" label={t(self ? 'serverMenu.nickname' : 'userMenu.changeNickname')} more onPress={() => setPage('nickname')} />
    ),
    ranks && may(perms, Permission.MODERATE_MEMBERS) && (
      <SheetItem
        key="timeout"
        icon="clock"
        label={t('userMenu.timeout')}
        hint={member.timeoutUntil && Date.parse(member.timeoutUntil) > Date.now() ? t('userMenu.timedOut') : undefined}
        more
        onPress={() => setPage('timeout')}
      />
    ),
    ranks && inVoice && may(voiceChannel?.permissions, Permission.MUTE_MEMBERS) && (
      <SheetItem
        key="vmute"
        icon={inVoice.participant.serverMuted ? 'mic' : 'micOff'}
        label={t(inVoice.participant.serverMuted ? 'userMenu.serverUnmute' : 'userMenu.serverMute')}
        onPress={() => run(t('userMenu.serverMute'), () => voiceMod({ muted: !inVoice.participant.serverMuted }))}
      />
    ),
    ranks && inVoice && may(voiceChannel?.permissions, Permission.DEAFEN_MEMBERS) && (
      <SheetItem
        key="vdeafen"
        icon={inVoice.participant.serverDeafened ? 'headphones' : 'headphonesOff'}
        label={t(inVoice.participant.serverDeafened ? 'userMenu.serverUndeafen' : 'userMenu.serverDeafen')}
        onPress={() => run(t('userMenu.serverDeafen'), () => voiceMod({ deafened: !inVoice.participant.serverDeafened }))}
      />
    ),
    ranks && inVoice && may(voiceChannel?.permissions, Permission.MOVE_MEMBERS) && (
      <SheetItem key="move" icon="move" label={t('userMenu.move')} more onPress={() => setPage('move')} />
    ),
    ranks && inVoice && may(voiceChannel?.permissions, Permission.MOVE_MEMBERS) && (
      <SheetItem
        key="disconnect"
        icon="hangup"
        label={t('voiceExtras.disconnect')}
        danger
        onPress={() =>
          run(t('voiceExtras.disconnect'), () =>
            api<unknown>(`/api/voice/${inVoice.channelId}/participants/${user.id}/disconnect`, { method: 'POST' }),
          )
        }
      />
    ),
    ranks && may(perms, Permission.KICK_MEMBERS) && (
      <SheetItem
        key="kick"
        icon="userMinus"
        label={t('userMenu.kick')}
        danger
        onPress={() =>
          confirm(t('userMenu.kick'), t('userMenu.kickConfirm', { name }), () =>
            api<unknown>(`/api/servers/${server.id}/members/${user.id}`, { method: 'DELETE', body: { reason: null } }),
          )
        }
      />
    ),
    ranks && may(perms, Permission.BAN_MEMBERS) && <SheetItem key="ban" icon="ban" label={t('userMenu.ban')} danger more onPress={() => setPage('ban')} />,
  ].filter(Boolean);

  const friendItem = !self && !user.bot && (
    !relationship ? (
      <SheetItem icon="userPlus" label={t('profile.addFriend')} onPress={() => run(t('profile.addFriend'), () => sendFriendRequest(user.username))} />
    ) : relationship.type === 'INCOMING' ? (
      <SheetItem icon="check" label={t('friends.accept')} onPress={() => run(t('friends.accept'), () => acceptFriend(user.id))} />
    ) : relationship.type === 'OUTGOING' ? (
      <SheetItem icon="close" label={t('friends.cancel')} onPress={() => run(t('friends.cancel'), () => removeFriend(user.id))} />
    ) : relationship.type === 'FRIEND' ? (
      <>
      <SheetItem icon="userPlus" label={t('userMenu.inviteToServer')} more onPress={() => setPage('invite')} />
      <SheetItem icon="pencil" label={t('looks.friendNickname.set')} more onPress={() => setPage('friendNickname')} />
      <SheetItem
        icon="userMinus"
        label={t('friends.remove')}
        danger
        onPress={() => confirm(t('friends.remove'), t('friends.removeConfirm', { name }), () => removeFriend(user.id))}
      />
      </>
    ) : null
  );

  return (
    <>
      {header}
      <SheetScroll>
        <SheetGroup>
          <SheetItem
            icon="users"
            label={t('userMenu.profile')}
            onPress={() => {
              closeUserMenu();
              openProfile(user.id, serverId);
            }}
          />
          {onMention && (
            <SheetItem
              icon="at"
              label={t('userMenu.mention')}
              onPress={() => {
                closeUserMenu();
                onMention(user);
              }}
            />
          )}
          {!self && !user.bot && relationship?.type !== 'BLOCKED' && (
            <SheetItem
              icon="chat"
              label={t('userMenu.message')}
              onPress={() =>
                run(t('userMenu.message'), async () => {
                  const channel = await openDm([user.id]);
                  closeProfile();
                  openLocation({ serverId: null, channelId: channel.id });
                  router.dismissTo('/');
                })
              }
            />
          )}
          {relationship?.type === 'FRIEND' && (
            <SheetItem
              icon="phone"
              label={t('voice.startVoiceCall')}
              onPress={() =>
                run(t('voice.startVoiceCall'), async () => {
                  const channel = await openDm([user.id]);
                  closeProfile();
                  startCall(channel, me.id, false);
                  router.push('/voice');
                })
              }
            />
          )}
        </SheetGroup>
        {inMyRoom && (
          <SheetGroup>
            <VolumeRow userId={user.id} name={name} />
            <SheetItem
              icon={locallyMuted ? 'speaker' : 'speakerOff'}
              label={t(locallyMuted ? 'userMenu.localUnmute' : 'userMenu.localMute')}
              onPress={() => {
                closeUserMenu();
                setUserMuted(user.id, !locallyMuted);
              }}
            />
          </SheetGroup>
        )}
        {apps.length > 0 && channelId && (
          <SheetGroup>
            <SheetItem icon="bot" label={t('userMenu.apps')} more onPress={() => setPage('apps')} />
          </SheetGroup>
        )}
        {moderation && moderation.length > 0 && <SheetGroup>{moderation}</SheetGroup>}
        <SheetGroup>
          {friendItem}
          {!self && !user.bot && (
            relationship?.type === 'BLOCKED' ? (
              <SheetItem icon="ban" label={t('friends.unblock')} onPress={() => run(t('friends.unblock'), () => unblockUser(user.id))} />
            ) : (
              <SheetItem icon="ban" label={t('profile.block')} danger onPress={() => confirm(t('profile.block'), t('profile.blockConfirm', { name }), () => blockUser(user.id))} />
            )
          )}
          {!self && (
            <SheetItem
              icon="flag"
              label={t('report.user')}
              danger
              onPress={() => {
                closeUserMenu();
                closeProfile();
                router.push({ pathname: '/report', params: { userId: user.id, ...(serverId && { serverId }) } });
              }}
            />
          )}
          <SheetItem
            icon="copy"
            label={t('userMenu.copyUserId')}
            onPress={() => {
              closeUserMenu();
              void copyText(user.id);
            }}
          />
        </SheetGroup>
      </SheetScroll>
    </>
  );
}

function VolumeRow({ userId, name }: { userId: string; name: string }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [volume, setVolume] = useState(() => volumeOf(userId));
  return (
    <View style={styles.page}>
      <View style={styles.volumeRow}>
        <Text style={styles.hint}>{t('voice.userVolume')}</Text>
        <Text style={styles.value}>{Math.round(volume * 100)}%</Text>
      </View>
      <Slider
        value={volume}
        min={0}
        max={2}
        step={0.05}
        label={t('voice.userVolumeOf', { name })}
        onChange={setVolume}
        onDone={(value) => setUserVolume(userId, value)}
      />
    </View>
  );
}

function RolesPage({ server, members, member }: { server: ServerDetail; members: Member[] | undefined; member: Member }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const { outranksRole } = hierarchy(server, members, me.id);
  const roles = server.roles.filter((r) => !r.isDefault).sort((a, b) => b.position - a.position);
  const toggle = (roleId: string, add: boolean) =>
    api<unknown>(`/api/servers/${server.id}/members/${member.user.id}/roles/${roleId}`, { method: add ? 'PUT' : 'DELETE' }).then(
      () =>
        upsertMember(server.id, {
          ...member,
          roleIds: add ? [...new Set([...member.roleIds, roleId])] : member.roleIds.filter((id) => id !== roleId),
        }),
      (err: unknown) => Alert.alert(t('userMenu.roles'), errorText(err)),
    );
  if (roles.length === 0) return <Text style={[styles.hint, styles.page]}>{t('userMenu.noRoles')}</Text>;
  return (
    <SheetScroll>
      <Text style={[styles.hint, styles.pageHint]}>{t('userMenu.rolesHint')}</Text>
      <SheetGroup>
        {roles.map((role) => {
          const has = member.roleIds.includes(role.id);
          const locked = !outranksRole(role) || !!role.botId;
          return (
            <View key={role.id} style={locked && styles.locked} pointerEvents={locked ? 'none' : 'auto'}>
              <SheetItem
                leading={<View style={[styles.roleDot, { backgroundColor: role.color ?? colors.faint }]} />}
                label={role.name}
                selected={has}
                onPress={() => void toggle(role.id, !has)}
              />
            </View>
          );
        })}
      </SheetGroup>
    </SheetScroll>
  );
}

function TimeoutPage({ serverId, member }: { serverId: string; member: Member }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const active = !!member.timeoutUntil && Date.parse(member.timeoutUntil) > Date.now();
  const set = (minutes: number | null) => {
    closeUserMenu();
    api<unknown>(`/api/servers/${serverId}/members/${member.user.id}/timeout`, { method: 'PUT', body: { minutes, reason: null } }).catch(
      (err: unknown) => Alert.alert(t('userMenu.timeout'), errorText(err)),
    );
  };
  return (
    <SheetScroll>
      <Text style={[styles.hint, styles.pageHint]}>
        {active ? t('userMenu.timedOutUntil', { date: new Date(member.timeoutUntil!).toLocaleString() }) : t('userMenu.timeoutHint')}
      </Text>
      <SheetGroup>
        {timeoutMinutes.map((minutes) => (
          <SheetItem key={minutes} icon="clock" label={t(`userMenu.durations.${minutes}`)} onPress={() => set(minutes)} />
        ))}
      </SheetGroup>
      {active && (
        <SheetGroup>
          <SheetItem icon="close" label={t('userMenu.removeTimeout')} onPress={() => set(null)} />
        </SheetGroup>
      )}
    </SheetScroll>
  );
}

function MovePage({ server, userId, fromChannelId }: { server: ServerDetail; userId: string; fromChannelId: string }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const targets = server.channels.filter((c) => c.type === 'VOICE' && c.id !== fromChannelId).sort((a, b) => a.position - b.position);
  if (targets.length === 0) return <Text style={[styles.hint, styles.page]}>{t('userMenu.noOtherVoice')}</Text>;
  return (
    <SheetScroll>
      <SheetGroup>
        {targets.map((channel) => (
          <SheetItem
            key={channel.id}
            icon="speaker"
            label={channel.name}
            onPress={() => {
              closeUserMenu();
              api<unknown>(`/api/voice/${fromChannelId}/participants/${userId}/move`, { method: 'POST', body: { channelId: channel.id } }).catch(
                (err: unknown) => Alert.alert(t('userMenu.move'), errorText(err)),
              );
            }}
          />
        ))}
      </SheetGroup>
    </SheetScroll>
  );
}

function BanPage({ serverId, user, name }: { serverId: string; user: PublicUser; name: string }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const ban = (deleteMessagesHours: number) =>
    Alert.alert(t('userMenu.ban'), t('userMenu.banConfirm', { name }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('userMenu.ban'),
        style: 'destructive',
        onPress: () => {
          closeUserMenu();
          api<unknown>(`/api/servers/${serverId}/bans/${user.id}`, { method: 'PUT', body: { reason: null, deleteMessagesHours } }).catch(
            (err: unknown) => Alert.alert(t('userMenu.ban'), errorText(err)),
          );
        },
      },
    ]);
  return (
    <>
      <Text style={[styles.hint, styles.pageHint]}>{t('userMenu.banHint')}</Text>
      <SheetGroup>
        {deleteMessageHours.map((hours) => (
          <SheetItem key={hours} icon="trash" label={t(`userMenu.deleteMessages.${hours}`)} danger={hours > 0} onPress={() => ban(hours)} />
        ))}
      </SheetGroup>
    </>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  page: { paddingHorizontal: space.xl, paddingVertical: space.sm, gap: space.sm },
  pageHint: { paddingHorizontal: space.xl, paddingBottom: space.xs },
  hint: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19, flexShrink: 1 },
  value: { color: colors.text, fontSize: font.lg, fontFamily: fonts.semibold, fontVariant: ['tabular-nums'] },
  volumeRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md },
  roleDot: { width: 14, height: 14, borderRadius: 7, marginHorizontal: 3 },
  locked: { opacity: 0.45 },
}));
