import { displayNameOf, hasPermission, Permission, type PublicUser, type Relationship, type RelationshipResponse } from '@sisoda/shared';
import { useMutation, useQueries } from '@tanstack/react-query';
import {
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { api, useCurrentUser } from '../api';
import { serverDetailQuery, useServers } from '../servers';
import { upsertRelationship, useDms, useOpenDm, useRelationshipActions, useRelationships } from '../social';
import { ConfirmDialog, Dialog, DialogActions, ErrorDialog, Field, FormError, primaryButton, secondaryButton, ServerIcon, useContextMenu, useCopy, type MenuItem } from '../ui';
import { SendIcon, UserIcon, UserMinusIcon, UserPlusIcon, ChatIcon, BanIcon, FlagIcon, IdIcon, PencilIcon } from '../icons';
import { CheckIcon, PhoneIcon, UndoIcon, VolumeOffIcon } from '../voice/icons';
import { AtIcon } from './inbox';
import { startCall } from '../voice/calls';
import { inRoomWith, isIn, setLocalMute, setUserVolume, useVoice } from '../voice/connection';
import { isLocallyMuted, storedVolume } from '../voice/audio';
import { canMention, insertMention } from './composer';
import { useAppMenuItems } from './slashCommands';
import { FullProfileDialog } from './fullProfile';
import { ReportDialog, useMemberActions } from './moderation';

function InviteToServerDialog({ user, onClose }: { user: PublicUser; onClose: () => void }) {
  const { t } = useTranslation();
  const { t: tr } = useTranslation('reading');
  const servers = useServers();
  const details = useQueries({ queries: (servers.data ?? []).map((s) => serverDetailQuery(s.id)) });
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  const send = useMutation({
    mutationFn: (serverId: string) =>
      api<void>(`/api/servers/${serverId}/invites/send`, { method: 'POST', body: { userId: user.id } }),
    onSuccess: (_, serverId) => setSent((ids) => new Set(ids).add(serverId)),
  });
  const loading = servers.isPending || details.some((d) => d.isPending);
  const allowed = details.flatMap(({ data }) => (data && hasPermission(data.permissions, Permission.CREATE_INVITE) ? [data] : []));

  return (
    <Dialog onClose={onClose} title={t('friends.inviteTitle', { name: user.username })}>
      <div className="flex flex-col gap-3">
        <FormError message={servers.error?.message ?? send.error?.message} />
        {loading && <p className="text-sm text-muted">{t('common.loading')}</p>}
        {!loading && allowed.length === 0 && <p className="text-sm text-muted">{t('friends.noInviteServers')}</p>}
        {allowed.length > 0 && (
          <ul className="-mx-1 flex max-h-72 flex-col overflow-y-auto">
            {allowed.map((server) => (
              <li key={server.id} aria-label={server.name} className="flex h-11 items-center gap-2 rounded-md px-1 hover:bg-hover">
                <ServerIcon server={server} small />
                <span className="min-w-0 flex-1 truncate text-sm">{server.name}</span>
                {sent.has(server.id) ? (
                  <span className="px-2 text-xs text-muted">{tr('invite.sent')}</span>
                ) : (
                  <button
                    type="button"
                    className={secondaryButton}
                    disabled={send.isPending && send.variables === server.id}
                    onClick={() => send.mutate(server.id)}
                  >
                    {tr('invite.send')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('actions.close')}
          </button>
        </DialogActions>
      </div>
    </Dialog>
  );
}

function FriendNicknameDialog({ relationship, onClose }: { relationship: Relationship; onClose: () => void }) {
  const { t } = useTranslation('looks');
  const save = useMutation({
    mutationFn: (nickname: string | null) =>
      api<RelationshipResponse>(`/api/relationships/${relationship.user.id}/nickname`, { method: 'PUT', body: { nickname } }),
    onSuccess: ({ relationship: updated }) => {
      upsertRelationship(updated);
      onClose();
    },
  });
  return (
    <Dialog title={t('friendNickname.title', { name: displayNameOf(relationship.user) })} onClose={onClose}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(String(new FormData(e.currentTarget).get('nickname') ?? '').trim() || null);
        }}
      >
        <p className="text-sm text-muted">{t('friendNickname.hint')}</p>
        <Field
          label={t('friendNickname.label')}
          name="nickname"
          maxLength={32}
          autoComplete="off"
          autoFocus
          defaultValue={relationship.nickname ?? ''}
          placeholder={displayNameOf(relationship.user)}
        />
        <FormError message={save.error?.message} />
        <DialogActions>
          {relationship.nickname && (
            <button type="button" className={secondaryButton} disabled={save.isPending} onClick={() => save.mutate(null)}>
              {t('friendNickname.clear')}
            </button>
          )}
          <button type="submit" className={primaryButton} disabled={save.isPending}>
            {t('friendNickname.save')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

type Options = {
  // Replaces opening the full profile (the profile card opens its own); null leaves the item out.
  onViewProfile?: (() => void) | null;
  // False in the person's own DM row, which is the conversation already.
  withMessage?: boolean;
};

// One menu for a person wherever they appear (member list, chat, mentions, voice, friends, DMs,
// profile card): profile, mention, message, call, note, volume, friendship, block, then what the
// viewer may do to them in the current server, and their id.
export function useUserMenu(user: PublicUser, serverId: string | undefined, { onViewProfile, withMessage = true }: Options = {}) {
  const { t } = useTranslation();
  const { t: tp } = useTranslation('profiles');
  const { t: tv } = useTranslation('voice');
  const me = useCurrentUser();
  const self = user.id === me.id;
  const relationship = useRelationships().data?.find((r) => r.user.id === user.id);
  const dm = useDms().data?.find((d) => d.type === 'DM' && d.recipients.some((r) => r.id === user.id));
  const voice = useVoice();
  const openDm = useOpenDm();
  const relationshipActions = useRelationshipActions();
  const member = useMemberActions(serverId, user);
  const clipboard = useCopy();
  const [dialog, setDialog] = useState<'profile' | 'note' | 'nickname' | 'invite' | 'block' | 'remove' | 'report' | null>(null);
  const { t: looks } = useTranslation('looks');
  const { channelId = '' } = useParams();
  const [appError, setAppError] = useState<string | null>(null);
  const appItems = useAppMenuItems('user', member.isMember ? (serverId ?? null) : null, channelId, user.id, setAppError);
  const type = relationship?.type;
  const friend = type === 'FRIEND';
  const person = !self && !user.bot;

  function call() {
    if (dm) return startCall(dm, me.id, false);
    openDm.mutate([user.id], { onSuccess: ({ channel }) => startCall(channel, me.id, false) });
  }

  function items(): MenuItem[] {
    const friendship: MenuItem[] = !person
      ? []
      : type === 'FRIEND'
        ? [{ label: t('friends.remove'), icon: <UserMinusIcon />, onSelect: () => setDialog('remove') }]
        : type === 'INCOMING'
          ? [{ label: t('friends.accept'), icon: <CheckIcon />, onSelect: () => relationshipActions.accept.mutate(user.id) }]
          : type === 'OUTGOING' || type === 'BLOCKED'
            ? []
            : [{ label: t('friends.addFriend'), icon: <UserPlusIcon />, onSelect: () => relationshipActions.request.mutate(user.username) }];
    const listening = !self && voice.status !== 'idle' && inRoomWith(user.id);
    const memberItems = member.items();
    return [
      ...(onViewProfile !== null
        ? [{ label: t('friends.profile'), icon: <UserIcon />, onSelect: onViewProfile ?? (() => setDialog('profile')) }]
        : []),
      ...(canMention() ? [{ label: t('contextMenu.mention'), icon: <AtIcon />, onSelect: () => insertMention(user.username) }] : []),
      ...(person && withMessage ? [{ label: tp('sendMessage'), icon: <ChatIcon />, onSelect: () => openDm.mutate([user.id]) }] : []),
      ...(person && friend && !(dm && isIn(voice, dm.id)) ? [{ label: tv('call.voice'), icon: <PhoneIcon />, onSelect: call }] : []),
      ...(!self && onViewProfile !== null ? [{ label: t('contextMenu.addNote'), icon: <PencilIcon />, onSelect: () => setDialog('note') }] : []),
      ...(friend ? [{ label: looks('friendNickname.set'), icon: <PencilIcon />, onSelect: () => setDialog('nickname') }] : []),
      ...(listening
        ? [
            {
              label: tv('volume'),
              separatorBefore: true,
              range: {
                value: Math.round(storedVolume(user.id) * 100),
                min: 0,
                max: 200,
                step: 5,
                format: (value: number) => `${value}%`,
                onChange: (value: number) => setUserVolume(user.id, value / 100),
              },
            },
            {
              label: t('contextMenu.localMute'),
              icon: <VolumeOffIcon />,
              toggle: true,
              checked: isLocallyMuted(user.id),
              onSelect: () => setLocalMute(user.id, !isLocallyMuted(user.id)),
            },
          ]
        : []),
      ...[
        ...(friend ? [{ label: t('friends.inviteToServer'), icon: <SendIcon />, onSelect: () => setDialog('invite') }] : []),
        ...friendship,
        ...(person
          ? [
              type === 'BLOCKED'
                ? { label: t('friends.unblock'), icon: <UndoIcon />, onSelect: () => relationshipActions.unblock.mutate(user.id) }
                : { label: t('friends.block'), icon: <BanIcon />, danger: true, onSelect: () => setDialog('block') },
            ]
          : []),
      ].map((item, i) => (i === 0 ? { ...item, separatorBefore: true } : item)),
      ...memberItems,
      ...appItems,
      // A member's menu reports them from its server section; elsewhere the report has no server.
      ...(!self && !member.isMember ? [{ label: t('moderation.report'), icon: <FlagIcon />, separatorBefore: true, onSelect: () => setDialog('report') }] : []),
      { label: tp('copyId'), icon: <IdIcon />, separatorBefore: true, onSelect: () => void clipboard.copy('id', user.id) },
    ];
  }

  const close = () => setDialog(null);
  const confirm = dialog === 'block' ? relationshipActions.block : relationshipActions.remove;
  const error =
    openDm.error?.message ??
    relationshipActions.request.error?.message ??
    relationshipActions.accept.error?.message ??
    relationshipActions.unblock.error?.message ??
    clipboard.error ??
    appError;
  const dialogs = (
    <>
      {member.dialogs}
      {error && (
        <ErrorDialog
          message={error}
          onClose={() => {
            openDm.reset();
            relationshipActions.request.reset();
            relationshipActions.accept.reset();
            relationshipActions.unblock.reset();
            clipboard.reset();
            setAppError(null);
          }}
        />
      )}
      {(dialog === 'profile' || dialog === 'note') && (
        <FullProfileDialog user={user} serverId={serverId} focusNote={dialog === 'note'} onClose={close} />
      )}
      {dialog === 'invite' && <InviteToServerDialog user={user} onClose={close} />}
      {dialog === 'nickname' && relationship && <FriendNicknameDialog relationship={relationship} onClose={close} />}
      {(dialog === 'block' || dialog === 'remove') && (
        <ConfirmDialog
          onClose={() => {
            confirm.reset();
            close();
          }}
          title={t(dialog === 'block' ? 'friends.block' : 'friends.remove')}
          message={t(dialog === 'block' ? 'friends.blockMessage' : 'friends.removeMessage', { name: displayNameOf(user) })}
          confirmLabel={t(dialog === 'block' ? 'friends.block' : 'friends.remove')}
          pending={confirm.isPending}
          error={confirm.error?.message}
          onConfirm={() => confirm.mutate(user.id, { onSuccess: close })}
        />
      )}
      {dialog === 'report' && <ReportDialog target={{ user }} serverId={serverId ?? null} onClose={close} />}
      {clipboard.copied === 'id' && (
        <p role="status" className="sr-only">
          {tp('idCopied')}
        </p>
      )}
    </>
  );
  return { items, dialogs };
}

function UserMenuHost({ user, serverId, itemsRef }: { user: PublicUser; serverId: string | undefined; itemsRef: RefObject<() => MenuItem[]> }) {
  const menu = useUserMenu(user, serverId);
  itemsRef.current = menu.items;
  return menu.dialogs;
}

const noItems = (): MenuItem[] => [];

// The user menu for lists that show many people (chat authors, mentions, the member list): its hooks
// mount when the pointer or focus first reaches the person, or synchronously on the opening event.
// Render `menu` before a menu button that reads `items`, so the items exist when both mount together.
export function useLazyUserMenu(user: PublicUser, serverId: string | undefined) {
  const { t } = useTranslation();
  const [armed, setArmed] = useState(false);
  const itemsRef = useRef(noItems);
  const items = () => itemsRef.current();
  const contextMenu = useContextMenu(t('friends.personMenu'), items);
  const arm = () => setArmed(true);
  const armNow = () => {
    if (!armed) flushSync(arm);
  };
  return {
    handlers: {
      onPointerEnter: arm,
      onFocus: arm,
      onContextMenu: (e: ReactMouseEvent<HTMLElement>) => {
        if (!e.defaultPrevented) armNow();
        contextMenu.handlers.onContextMenu(e);
      },
      onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => {
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) armNow();
        contextMenu.handlers.onKeyDown(e);
      },
    },
    items,
    menu: (
      <>
        {armed && <UserMenuHost user={user} serverId={serverId} itemsRef={itemsRef} />}
        {contextMenu.menu}
      </>
    ),
  };
}

// Gives whatever shows a person (a message author's name or avatar, a mention) their menu on right click.
export function UserContextMenu({ user, serverId, children }: { user: PublicUser; serverId: string | undefined; children: ReactNode }) {
  const menu = useLazyUserMenu(user, serverId);
  return (
    <span className="contents" {...menu.handlers}>
      {children}
      {menu.menu}
    </span>
  );
}
