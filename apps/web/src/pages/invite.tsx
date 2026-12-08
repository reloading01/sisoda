import { isTextChannelType } from '@sisoda/shared';
import type { InvitePreviewResponse, ServerResponse } from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { SettingsLink } from './settings';
import { api, ApiError } from '../api';
import { upsertServer } from '../servers';
import { FormError, PresenceDot, primaryButton, secondaryButton, ServerIcon } from '../ui';
import { MenuButton } from './shell';

export function InvitePage() {
  const { t } = useTranslation();
  const { t: tm } = useTranslation('messageView');
  const { t: tAdmin } = useTranslation('serverAdmin');
  const { code = '' } = useParams();
  const navigate = useNavigate();
  const invite = useQuery({
    queryKey: ['invite', code],
    queryFn: async () => (await api<InvitePreviewResponse>(`/api/invites/${encodeURIComponent(code)}`)).invite,
  });
  const accept = useMutation({
    mutationFn: () => api<ServerResponse>(`/api/invites/${encodeURIComponent(code)}/accept`, { method: 'POST' }),
    onSuccess: ({ server }) => {
      upsertServer(server);
      navigate(destination, { replace: true });
    },
  });

  const invalid = invite.error instanceof ApiError && [400, 404].includes(invite.error.status);
  const channel = invite.data?.channel;
  const server = invite.data?.server;
  // Servers often repeat their name as the description; showing it twice reads like a glitch.
  const description = server?.description?.trim().toLocaleLowerCase('tr') === server?.name.trim().toLocaleLowerCase('tr') ? null : server?.description;
  const destination = invite.data ? `/app/servers/${invite.data.server.id}${channel ? `/${channel.id}` : ''}` : '/app';

  return (
    <>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        <MenuButton />
        <p className="truncate font-semibold">{t('invitePage.title')}</p>
      </header>
      <div className="flex min-h-0 flex-1 items-center-safe justify-center overflow-y-auto px-4 py-8">
        <div className="flex w-full max-w-sm flex-col items-center gap-5 overflow-hidden rounded-xl border border-border bg-surface px-6 pt-7 pb-6 text-center shadow-pop">
          {invite.isPending && <p className="text-sm text-muted">{t('common.loading')}</p>}
          {invalid && (
            <>
              <p>{t('invitePage.invalid')}</p>
              <Link to="/app" className={`${secondaryButton} w-full`}>
                {t('invitePage.goHome')}
              </Link>
            </>
          )}
          {invite.isError && !invalid && (
            <>
              <FormError message={invite.error.message} />
              <button type="button" className={secondaryButton} onClick={() => invite.refetch()}>
                {t('actions.retry')}
              </button>
            </>
          )}
          {invite.data && server && (
            <>
              {server.bannerUrl && (
                <img src={server.bannerUrl} alt="" className="-mx-6 -mt-7 aspect-[5/2] w-[calc(100%+3rem)] max-w-none object-cover" />
              )}
              <span className={server.bannerUrl ? '-mt-14 rounded-2xl bg-surface p-1' : ''}>
                <ServerIcon server={server} large />
              </span>
              <div className="flex w-full flex-col items-center gap-1.5">
                <p className="text-xs font-semibold tracking-wide text-faint uppercase">
                  {t(invite.data.alreadyMember ? 'invitePage.alreadyMember' : 'invitePage.invited')}
                </p>
                <h1 className="text-xl font-semibold break-words">{server.name}</h1>
                <p className="flex items-center gap-1.5 text-sm text-muted">
                  <PresenceDot presence="ONLINE" />
                  {tm('invite.counts', { online: server.onlineCount, count: server.memberCount })}
                </p>
                {channel && (
                  <p className="max-w-full truncate rounded-sm bg-raised px-2 py-0.5 text-sm text-muted">
                    {isTextChannelType(channel.type) ? `#${channel.name}` : channel.name}
                  </p>
                )}
                {description && <p className="mt-1 text-sm break-words whitespace-pre-line text-muted">{description}</p>}
              </div>
              <div className="flex w-full flex-col gap-2">
                <FormError message={accept.error?.message} />
                {/* A 403 here is a ban: the bans page holds the appeal form. */}
                {accept.error instanceof ApiError && accept.error.status === 403 && !invite.data.invitesPaused && (
                  <SettingsLink section="bans" className="text-sm text-text underline underline-offset-2">
                    {tAdmin('myBans.appealLink')}
                  </SettingsLink>
                )}
                {invite.data.invitesPaused && !invite.data.alreadyMember && (
                  <p className="text-sm text-muted">{tAdmin('safety.invitesPausedNotice')}</p>
                )}
                {invite.data.alreadyMember ? (
                  <Link to={destination} className={`${primaryButton} w-full`}>
                    {t('invitePage.goToServer')}
                  </Link>
                ) : (
                  <button
                    type="button"
                    className={`${primaryButton} w-full`}
                    disabled={accept.isPending || invite.data.invitesPaused}
                    onClick={() => accept.mutate()}
                  >
                    {t('invitePage.join')}
                  </button>
                )}
                <Link to="/app" className="text-sm text-muted hover:text-text hover:underline">
                  {t('invitePage.goHome')}
                </Link>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
