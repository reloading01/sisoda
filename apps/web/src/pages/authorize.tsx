import {
  displayNameOf,
  Permission,
  type BotServersResponse,
  type OAuthApproveResponse,
  type OAuthAuthorizeInfo,
  type OAuthScope,
  type PermissionName,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { api, ApiError, useCurrentUser, useLogout } from '../api';
import { Avatar, FormError, primaryButton, secondaryButton, SelectField } from '../ui';
import { AuthFrame, AuthHeading } from './auth';
import { permissionGroups } from '../components/roles';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Shown in this order; bot is the server picker below the list.
const grantScopes = ['identify', 'email', 'servers'] as const satisfies OAuthScope[];

function requestedBits(raw: string | null) {
  if (raw === null || raw === '') return 0n;
  return /^\d{1,20}$/.test(raw) ? BigInt(raw) : null;
}

// /oauth2/authorize: the consent screen of OAuth2. With the bot scope (the default) a manager adds the bot
// to one of their servers; other scopes let the application read the person's account and come back
// to its redirect_uri with a code.
export function AuthorizePage() {
  const { t } = useTranslation(['developers', 'common']);
  const [params] = useSearchParams();
  const me = useCurrentUser();
  const logout = useLogout();
  const botId = params.get('client_id') ?? '';
  const permissions = requestedBits(params.get('permissions'));
  const validLink = uuid.test(botId) && permissions !== null;
  const query = Object.fromEntries(params.entries());
  const [serverId, setServerId] = useState(params.get('server_id') ?? '');
  const [addedTo, setAddedTo] = useState<{ id: string; name: string } | null>(null);

  const info = useQuery({
    queryKey: ['oauth2', params.toString()],
    queryFn: () => api<OAuthAuthorizeInfo>(`/api/oauth2/authorize?${params.toString()}`),
    enabled: validLink,
    retry: false,
  });
  const install = !!info.data?.scopes.includes('bot');
  const servers = useQuery({
    queryKey: ['bots', botId, 'servers'],
    queryFn: async () => (await api<BotServersResponse>(`/api/bots/${botId}/servers`)).servers,
    enabled: install,
  });
  const authorize = useMutation({
    mutationFn: () => api<OAuthApproveResponse>('/api/oauth2/authorize', { method: 'POST', body: { ...query, ...(install && { server_id: serverId }) } }),
    onSuccess: ({ location }) => {
      if (location) window.location.assign(location);
      else setAddedTo({ id: serverId, name: servers.data?.find((s) => s.server.id === serverId)?.server.name ?? '' });
    },
  });

  function cancel() {
    const redirect = info.data?.redirectUri;
    if (!redirect) return;
    const url = new URL(redirect);
    url.searchParams.set('error', 'access_denied');
    const state = params.get('state');
    if (state !== null) url.searchParams.set('state', state);
    window.location.assign(url.toString());
  }

  const requested: PermissionName[] = permissionGroups.flatMap((g) => g.names).filter((name) => permissions !== null && (permissions & Permission[name]) !== 0n);
  const choices = servers.data?.filter((s) => !s.added) ?? [];
  const missing = !validLink || (info.error instanceof ApiError && info.error.status === 404);
  const app = info.data?.application;
  const granted = grantScopes.filter((scope) => info.data?.scopes.includes(scope));

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!install || serverId) authorize.mutate();
  }

  return (
    <AuthFrame>
      <div className="flex flex-col gap-5">
        {missing && (
          <>
            <p>{t('authorize.invalid')}</p>
            <Link to="/app" className={secondaryButton}>
              {t('authorize.home')}
            </Link>
          </>
        )}
        {!missing && info.isPending && <p className="text-sm text-muted">{t('common:common.loading')}</p>}
        {!missing && info.isError && <FormError message={info.error.message} />}
        {app && info.data && (
          <>
            <Avatar user={app.user} size="lg" />
            <AuthHeading
              title={install ? t('authorize.title', { bot: app.user.username }) : t('authorize.accessTitle', { app: app.user.username })}
              subtitle={app.about ?? undefined}
            />
            <div className="-mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
              <Avatar user={me} size="sm" />
              <span>{t('authorize.signedInAs', { name: displayNameOf(me) })}</span>
              <button
                type="button"
                className="text-text underline decoration-faint underline-offset-2 hover:decoration-text"
                disabled={logout.isPending}
                onClick={() => logout.mutate()}
              >
                {t('authorize.notYou')}
              </button>
            </div>
            <FormError message={logout.error?.message} />
            {addedTo ? (
              <div className="flex flex-col gap-4">
                <p role="status">{t('authorize.done', { bot: app.user.username, server: addedTo.name })}</p>
                <Link to={`/app/servers/${addedTo.id}`} className={primaryButton}>
                  {t('authorize.goToServer')}
                </Link>
              </div>
            ) : (
              <form onSubmit={submit} className="flex flex-col gap-4">
                {granted.length > 0 && (
                  <div className="flex flex-col gap-2">
                    <p className="text-sm font-medium text-muted">{t('authorize.access', { app: app.user.username })}</p>
                    <ul className="flex flex-col gap-1 text-sm">
                      {granted.map((scope) => (
                        <li key={scope} className="flex items-baseline gap-2">
                          <span aria-hidden className="text-success">
                            ✓
                          </span>
                          {t(`authorize.scope.${scope}`)}
                        </li>
                      ))}
                    </ul>
                    {info.data.alreadyAuthorized && <p className="text-xs text-faint">{t('authorize.already')}</p>}
                  </div>
                )}
                {install && (
                  <>
                    <SelectField label={t('authorize.server')} value={serverId} onChange={(e) => setServerId(e.target.value)} disabled={choices.length === 0}>
                      <option value="">{servers.isPending ? t('common:common.loading') : t('authorize.pickServer')}</option>
                      {choices.map(({ server }) => (
                        <option key={server.id} value={server.id}>
                          {server.name}
                        </option>
                      ))}
                    </SelectField>
                    {servers.data && choices.length === 0 && <p className="text-sm text-muted">{t('authorize.noServers')}</p>}
                    <div className="flex flex-col gap-2">
                      <p className="text-sm font-medium text-muted">{t('authorize.permissions')}</p>
                      {requested.length === 0 ? (
                        <p className="text-sm text-muted">{t('authorize.noPermissions')}</p>
                      ) : (
                        <ul className="flex flex-col gap-1 text-sm">
                          {requested.map((name) => (
                            <li key={name} className="flex items-baseline gap-2">
                              <span aria-hidden className="text-success">
                                ✓
                              </span>
                              {t(`common:permissions.${name}.label`)}
                            </li>
                          ))}
                        </ul>
                      )}
                      {requested.length > 0 && <p className="text-xs text-faint">{t('authorize.roleNote', { name: app.user.username })}</p>}
                    </div>
                    {info.data.privilegedIntents.length > 0 && (
                      <div className="flex flex-col gap-2">
                        <p className="text-sm font-medium text-muted">{t('authorize.intents')}</p>
                        <ul className="flex flex-col gap-1 text-sm">
                          {info.data.privilegedIntents.map((name) => (
                            <li key={name}>{t(`intents.${name}.label`)}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </>
                )}
                {(app.termsUrl || app.privacyUrl) && (
                  <p className="flex flex-wrap gap-x-3 text-xs text-faint">
                    {app.termsUrl && (
                      <a href={app.termsUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-text">
                        {t('authorize.terms')}
                      </a>
                    )}
                    {app.privacyUrl && (
                      <a href={app.privacyUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-text">
                        {t('authorize.privacy')}
                      </a>
                    )}
                  </p>
                )}
                <FormError message={servers.error?.message ?? authorize.error?.message} />
                <div className="grid grid-cols-2 gap-2">
                  {info.data.redirectUri ? (
                    <button type="button" className={secondaryButton} onClick={cancel}>
                      {t('common:actions.cancel')}
                    </button>
                  ) : (
                    <Link to="/app" className={secondaryButton}>
                      {t('common:actions.cancel')}
                    </Link>
                  )}
                  <button type="submit" className={primaryButton} disabled={(install && !serverId) || authorize.isPending}>
                    {t('authorize.submit')}
                  </button>
                </div>
              </form>
            )}
          </>
        )}
      </div>
    </AuthFrame>
  );
}
