import {
  changeEmailSchema,
  deleteAccountSchema,
  displayNameOf,
  friendRequestPrivacySchema,
  profileVisibilitySchema,
  renamePasskeySchema,
  type ChangeEmailInput,
  type DeleteAccountInput,
  type MeResponse,
  type Passkey,
  type PasskeyLoginOptionsResponse,
  type PasskeyResponse,
  type PasskeysResponse,
  type SessionInfo,
  type SessionsResponse,
  type UserPreferences,
  type UserProfile,
  type UserResponse,
  type WebAuthnOptionsResponse,
} from '@sisoda/shared';
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ZodType } from 'zod';
import { Link, useSearchParams } from 'react-router';
import { api, ApiError, meKey, queryClient, useAuthStatus, useCurrentUser, useMe } from '../api';
import { updatePreferences } from '../favorites';
import { formatDateTime } from '../format';
import { setMe, useUpdateProfile } from '../profile';
import { useRelationshipActions, useRelationships } from '../social';
import {
  Avatar,
  ConfirmDialog,
  dangerButton,
  dangerOutlineButton,
  Dialog,
  DialogActions,
  Field,
  FormError,
  ghostButton,
  groupCard,
  groupRow,
  issuesToFields,
  optionCard,
  primaryButton,
  SaveBar,
  secondaryButton,
  Switch,
  type FieldErrors,
} from '../ui';
import { AuthorizedApps, BirthYearDialog, ChangePasswordDialog, DeleteAccount, EmailVerificationState, ExportData, PasswordField, TwoFactorCodeField, TwoFactorSettings } from './account';
import { AuthHeading } from './auth';
import { hidesPersonal, useStreamerMode } from '../streamer';
import { Section, settingRow, SettingsLink, switchRow } from './settings';

const linkClass = 'text-text underline decoration-faint underline-offset-2 hover:decoration-text';

// The browser rejects with NotAllowedError when the prompt is dismissed or times out.
function webAuthnErrorMessage(err: unknown, cancelled: string) {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error && (err.name === 'NotAllowedError' || err.name === 'AbortError')) return cancelled;
  console.error('WebAuthn request failed', err);
  return err instanceof Error ? err.message : cancelled;
}

const asRequestOptions = (options: Record<string, unknown>) => options as unknown as PublicKeyCredentialRequestOptionsJSON;

// The password-plus-code form shared by the email change, adding a key and freezing the account.
function useConfirmedAction<I, T>(schema: ZodType<I>, run: (input: I) => Promise<T>, onSuccess?: (data: T) => void) {
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const mutation = useMutation({
    mutationFn: run,
    onSuccess,
    onError: (err) => setFieldErrors((err instanceof ApiError && err.fields) || {}),
  });
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    mutation.reset();
    const parsed = schema.safeParse(Object.fromEntries(new FormData(e.currentTarget)));
    setFieldErrors(parsed.success ? {} : issuesToFields(parsed.error.issues));
    if (parsed.success) mutation.mutate(parsed.data);
  }
  const onField = mutation.error instanceof ApiError && mutation.error.fields;
  return { mutation, fieldErrors, submit, generalError: mutation.error && !onField ? mutation.error.message : null };
}

function ChangeEmailDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('security');
  const me = useCurrentUser();
  const emailEnabled = useAuthStatus().data?.emailEnabled;
  const change = useConfirmedAction<ChangeEmailInput, MeResponse>(
    changeEmailSchema,
    (input) => api<MeResponse>('/api/users/me/email', { method: 'POST', body: input }),
    ({ user }) => setMe(user),
  );
  const done = change.mutation.data?.user;
  return (
    <Dialog onClose={onClose} title={t('email.change')}>
      {done ? (
        <div className="flex flex-col gap-3">
          <p role="status" className="text-sm">
            {done.pendingEmail ? t('email.sent', { email: done.pendingEmail }) : t('email.changed')}
          </p>
          <DialogActions>
            <button type="button" className={primaryButton} onClick={onClose}>
              {t('actions.close', { ns: 'common' })}
            </button>
          </DialogActions>
        </div>
      ) : (
        <form noValidate onSubmit={change.submit} className="flex flex-col gap-3">
          <p className="text-sm text-muted">{emailEnabled ? t('email.hint') : t('email.hintNoMail')}</p>
          <Field label={t('email.newEmail')} name="email" type="email" autoComplete="email" autoFocus error={change.fieldErrors.email} />
          <PasswordField error={change.fieldErrors.password} />
          {me.twoFactorEnabled && <TwoFactorCodeField error={change.fieldErrors.code} />}
          <FormError message={change.generalError} />
          <DialogActions>
            <button type="button" className={secondaryButton} onClick={onClose}>
              {t('actions.cancel', { ns: 'common' })}
            </button>
            <button type="submit" className={primaryButton} disabled={change.mutation.isPending}>
              {emailEnabled ? t('email.submit') : t('email.submitNoMail')}
            </button>
          </DialogActions>
        </form>
      )}
    </Dialog>
  );
}

function PendingEmail() {
  const { t } = useTranslation('security');
  const me = useCurrentUser();
  const cancel = useMutation({
    mutationFn: () => api<MeResponse>('/api/users/me/email', { method: 'DELETE' }),
    onSuccess: ({ user }) => setMe(user),
  });
  const streamer = useStreamerMode();
  if (!me.pendingEmail) return null;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p className="text-warning">{t('email.pending', { email: hidesPersonal(streamer) ? '•••' : me.pendingEmail })}</p>
      <p className="text-faint">{t('email.pendingHint')}</p>
      <button type="button" className={`${linkClass} self-start`} disabled={cancel.isPending} onClick={() => cancel.mutate()}>
        {t('email.cancel')}
      </button>
      <FormError message={cancel.error?.message} />
    </div>
  );
}

export function ConfirmEmailChange() {
  const { t } = useTranslation('security');
  const token = useSearchParams()[0].get('token') ?? '';
  const loggedIn = !!useMe().data;
  const confirm = useMutation({
    mutationFn: () => api<void>('/api/auth/confirm-email-change', { method: 'POST', body: { token } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: meKey }),
  });
  const { mutate } = confirm;
  useEffect(() => {
    if (token) mutate();
  }, [token, mutate]);
  return (
    <div className="flex flex-col gap-4">
      <AuthHeading title={t('email.confirmTitle')} />
      {!token && <FormError message={t('account.invalidLink', { ns: 'common' })} />}
      {confirm.isPending && <p className="text-sm text-muted">{t('common.loading', { ns: 'common' })}</p>}
      <FormError message={confirm.error?.message} />
      {confirm.isSuccess && (
        <p role="status" className="text-sm">
          {t('email.confirmDone')}
        </p>
      )}
      {(confirm.isSuccess || confirm.isError || !token) && (
        <Link to={loggedIn ? '/app' : '/login'} className={primaryButton}>
          {loggedIn ? t('account.continue', { ns: 'common' }) : t('auth.login', { ns: 'common' })}
        </Link>
      )}
    </div>
  );
}

const passkeysKey = ['passkeys'];

function AddPasskeyDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('security');
  const me = useCurrentUser();
  const add = useConfirmedAction<DeleteAccountInput, PasskeyResponse>(
    deleteAccountSchema,
    async (input) => {
      const { options } = await api<WebAuthnOptionsResponse>('/api/users/me/passkeys/options', { method: 'POST', body: input });
      const credential = await startRegistration({ optionsJSON: options as unknown as PublicKeyCredentialCreationOptionsJSON });
      return api<PasskeyResponse>('/api/users/me/passkeys', { method: 'POST', body: { credential } });
    },
    () => {
      void queryClient.invalidateQueries({ queryKey: passkeysKey });
      onClose();
    },
  );
  const error = add.mutation.error && !(add.mutation.error instanceof ApiError && add.mutation.error.fields)
    ? webAuthnErrorMessage(add.mutation.error, t('passkeys.cancelled'))
    : null;
  return (
    <Dialog onClose={onClose} title={t('passkeys.addTitle')}>
      <form noValidate onSubmit={add.submit} className="flex flex-col gap-3">
        <p className="text-sm text-muted">{t('passkeys.addText')}</p>
        <PasswordField error={add.fieldErrors.password} autoFocus />
        {me.twoFactorEnabled && <TwoFactorCodeField error={add.fieldErrors.code} />}
        <FormError message={error} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('actions.cancel', { ns: 'common' })}
          </button>
          <button type="submit" className={primaryButton} disabled={add.mutation.isPending}>
            {add.mutation.isPending ? t('passkeys.waiting') : t('passkeys.continue')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function RenamePasskeyDialog({ passkey, onClose }: { passkey: Passkey; onClose: () => void }) {
  const { t } = useTranslation('security');
  const [error, setError] = useState<string | undefined>();
  const rename = useMutation({
    mutationFn: (name: string) => api<PasskeyResponse>(`/api/users/me/passkeys/${passkey.id}`, { method: 'PATCH', body: { name } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: passkeysKey });
      onClose();
    },
  });
  return (
    <Dialog onClose={onClose} title={t('passkeys.renameTitle')}>
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          const parsed = renamePasskeySchema.safeParse(Object.fromEntries(new FormData(e.currentTarget)));
          setError(parsed.success ? undefined : issuesToFields(parsed.error.issues).name);
          if (parsed.success) rename.mutate(parsed.data.name);
        }}
      >
        <Field label={t('passkeys.name')} name="name" defaultValue={passkey.name} maxLength={64} autoFocus error={error ?? rename.error?.message} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('actions.cancel', { ns: 'common' })}
          </button>
          <button type="submit" className={primaryButton} disabled={rename.isPending}>
            {t('actions.save', { ns: 'common' })}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function PasskeySettings() {
  const { t } = useTranslation('security');
  const list = useQuery({ queryKey: passkeysKey, queryFn: async () => (await api<PasskeysResponse>('/api/users/me/passkeys')).passkeys });
  const [dialog, setDialog] = useState<{ kind: 'add' } | { kind: 'rename' | 'remove'; passkey: Passkey } | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api<void>(`/api/users/me/passkeys/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: passkeysKey });
      setDialog(null);
    },
  });
  const supported = browserSupportsWebAuthn();
  const close = () => setDialog(null);
  return (
    <section aria-labelledby="passkeys-title" className="flex flex-col divide-y divide-field-border/30">
      <div className={settingRow}>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 id="passkeys-title" className="font-medium">
            {t('passkeys.title')}
          </h3>
          <p className="text-xs text-faint">{supported ? t('passkeys.hint') : t('passkeys.unsupported')}</p>
          <FormError message={list.error?.message} />
        </div>
        {supported && (
          <button type="button" className={`${secondaryButton} self-start sm:self-center`} onClick={() => setDialog({ kind: 'add' })}>
            {t('passkeys.add')}
          </button>
        )}
      </div>
      {list.data && list.data.length > 0 && (
        <ul aria-label={t('passkeys.title')} className="flex flex-col divide-y divide-field-border/30">
          {list.data.map((passkey) => (
            <li key={passkey.id} className={`${groupRow} flex-wrap pl-8`}>
              <div className="min-w-0 flex-1">
                <p className="flex items-baseline gap-2 truncate font-medium">
                  {passkey.name}
                  {passkey.synced && <span className="text-xs font-normal text-faint">{t('passkeys.synced')}</span>}
                </p>
                <p className="truncate text-xs text-faint">
                  {passkey.lastUsedAt ? t('passkeys.lastUsed', { date: formatDateTime(passkey.lastUsedAt) }) : t('passkeys.added', { date: formatDateTime(passkey.createdAt) })}
                </p>
              </div>
              <div className="flex gap-2">
                <button type="button" className={secondaryButton} onClick={() => setDialog({ kind: 'rename', passkey })}>
                  {t('passkeys.rename')}
                </button>
                <button type="button" className={dangerOutlineButton} onClick={() => setDialog({ kind: 'remove', passkey })}>
                  {t('passkeys.remove')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {dialog?.kind === 'add' && <AddPasskeyDialog onClose={close} />}
      {dialog?.kind === 'rename' && <RenamePasskeyDialog passkey={dialog.passkey} onClose={close} />}
      {dialog?.kind === 'remove' && (
        <ConfirmDialog
          onClose={close}
          title={t('passkeys.removeTitle')}
          message={t('passkeys.removeText', { name: dialog.passkey.name })}
          confirmLabel={t('passkeys.remove')}
          onConfirm={() => remove.mutate(dialog.passkey.id)}
          pending={remove.isPending}
          error={remove.error?.message}
        />
      )}
    </section>
  );
}

// Passwordless sign-in from the login page.
export function PasskeySignIn() {
  const { t } = useTranslation('security');
  const signIn = useMutation({
    mutationFn: async () => {
      const { flow, options } = await api<PasskeyLoginOptionsResponse>('/api/auth/passkey/options', { method: 'POST' });
      const credential = await startAuthentication({ optionsJSON: asRequestOptions(options) });
      return api<UserResponse>('/api/auth/passkey', { method: 'POST', body: { flow, credential } });
    },
    onSuccess: ({ user }) => queryClient.setQueryData(meKey, user),
  });
  if (!browserSupportsWebAuthn()) return null;
  const suspended = signIn.error instanceof ApiError && signIn.error.code === 'ACCOUNT_SUSPENDED' ? signIn.error : null;
  return (
    <div className="flex flex-col gap-3">
      <p className="flex items-center gap-3 text-xs text-faint before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
        {t('passkeys.or')}
      </p>
      <button type="button" className={secondaryButton} disabled={signIn.isPending} onClick={() => signIn.mutate()}>
        {signIn.isPending ? t('passkeys.waiting') : t('passkeys.signIn')}
      </button>
      {suspended ? <SuspensionNotice error={suspended} /> : <FormError message={signIn.error ? webAuthnErrorMessage(signIn.error, t('passkeys.cancelled')) : null} />}
    </div>
  );
}

// The passkey alternative on the second login step.
export function usePasskeyTwoFactor(ticket: string) {
  const { t } = useTranslation('security');
  const mutation = useMutation({
    mutationFn: async () => {
      const { options } = await api<WebAuthnOptionsResponse>('/api/auth/login/2fa/passkey/options', { method: 'POST', body: { ticket } });
      const credential = await startAuthentication({ optionsJSON: asRequestOptions(options) });
      return api<UserResponse>('/api/auth/login/2fa/passkey', { method: 'POST', body: { ticket, credential } });
    },
    onSuccess: ({ user }) => queryClient.setQueryData(meKey, user),
  });
  return { mutation, error: mutation.error ? webAuthnErrorMessage(mutation.error, t('passkeys.cancelled')) : null, label: mutation.isPending ? t('passkeys.waiting') : t('passkeys.useKey') };
}

export function SuspensionNotice({ error }: { error: ApiError }) {
  const { t } = useTranslation('security');
  const contactEmail = useAuthStatus().data?.contactEmail;
  const suspension = error.body.error.suspension;
  return (
    <div role="alert" className="flex flex-col gap-1 rounded-md border border-danger/50 px-3 py-2.5 text-sm">
      <p className="font-semibold text-danger">{t('suspended.title')}</p>
      <p>{suspension?.reason ? t('suspended.reason', { reason: suspension.reason }) : t('suspended.noReason')}</p>
      <p className="text-muted">{suspension?.until ? t('suspended.until', { date: formatDateTime(suspension.until) }) : t('suspended.indefinite')}</p>
      {contactEmail && <p className="text-muted">{t('suspended.contact', { email: contactEmail })}</p>}
    </div>
  );
}

function DeactivateDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('security');
  const me = useCurrentUser();
  const deactivate = useConfirmedAction<DeleteAccountInput, void>(
    deleteAccountSchema,
    (input) => api<void>('/api/users/me/deactivate', { method: 'POST', body: input }),
    () => {
      queryClient.setQueryData(meKey, null);
      queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== meKey[0] });
    },
  );
  return (
    <Dialog onClose={onClose} title={t('deactivate.title')}>
      <form noValidate onSubmit={deactivate.submit} className="flex flex-col gap-3">
        <p className="text-sm text-muted">{t('deactivate.text')}</p>
        <PasswordField error={deactivate.fieldErrors.password} autoFocus />
        {me.twoFactorEnabled && <TwoFactorCodeField error={deactivate.fieldErrors.code} />}
        <FormError message={deactivate.generalError} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('actions.cancel', { ns: 'common' })}
          </button>
          <button type="submit" className={dangerButton} disabled={deactivate.mutation.isPending}>
            {t('deactivate.confirm')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function DeactivateAccount() {
  const { t } = useTranslation('security');
  const [open, setOpen] = useState(false);
  return (
    <section className={settingRow}>
      <div className="min-w-0 flex-1">
        <h3 className="font-medium">{t('deactivate.title')}</h3>
        <p className="text-xs text-faint">{t('deactivate.hint')}</p>
      </div>
      <button type="button" className={`${dangerOutlineButton} self-start sm:self-center`} onClick={() => setOpen(true)}>
        {t('deactivate.title')}
      </button>
      {open && <DeactivateDialog onClose={() => setOpen(false)} />}
    </section>
  );
}

const sessionsKey = ['sessions'];

function useDeviceName() {
  const { t } = useTranslation('security');
  return (session: SessionInfo) => {
    const app = session.client === 'web' ? (session.browser ?? t('devices.unknownBrowser')) : t(`devices.clients.${session.client}`);
    return [app, session.os].filter(Boolean).join(', ');
  };
}

function DeviceRow({ session, onLogout }: { session: SessionInfo; onLogout?: () => void }) {
  const { t } = useTranslation('security');
  const name = useDeviceName()(session);
  return (
    <li className={groupRow}>
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{name}</p>
        <p className="truncate text-xs text-faint">
          {session.current ? t('devices.since', { date: formatDateTime(session.createdAt) }) : t('devices.lastActive', { date: formatDateTime(session.lastActiveAt) })}
        </p>
      </div>
      {onLogout && (
        <button type="button" className={secondaryButton} aria-label={`${t('devices.logout')}: ${name}`} onClick={onLogout}>
          {t('devices.logout')}
        </button>
      )}
    </li>
  );
}

export function DevicesSettings() {
  const { t } = useTranslation('security');
  const deviceName = useDeviceName();
  const list = useQuery({ queryKey: sessionsKey, queryFn: async () => (await api<SessionsResponse>('/api/users/me/sessions')).sessions });
  const [confirm, setConfirm] = useState<SessionInfo | 'all' | null>(null);
  const logout = useMutation({
    mutationFn: (target: SessionInfo | 'all') =>
      api<void>(target === 'all' ? '/api/users/me/sessions' : `/api/users/me/sessions/${target.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: sessionsKey });
      setConfirm(null);
    },
  });
  const current = list.data?.find((s) => s.current);
  const others = list.data?.filter((s) => !s.current) ?? [];
  return (
    <Section title={t('devices.title')} description={t('devices.description')}>
      {list.isPending && <p className="text-sm text-muted">{t('common.loading', { ns: 'common' })}</p>}
      <FormError message={list.error?.message} />
      {current && (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium text-muted">{t('devices.current')}</h3>
          <ul className={groupCard}>
            <DeviceRow session={current} />
          </ul>
        </div>
      )}
      {list.data && (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium text-muted">{t('devices.others')}</h3>
          {others.length === 0 ? (
            <p className="text-sm text-faint">{t('devices.none')}</p>
          ) : (
            <ul aria-label={t('devices.others')} className={groupCard}>
              {others.map((session) => (
                <DeviceRow key={session.id} session={session} onLogout={() => setConfirm(session)} />
              ))}
            </ul>
          )}
          {others.length > 0 && (
            <button type="button" className={`${dangerOutlineButton} self-start`} onClick={() => setConfirm('all')}>
              {t('devices.logoutAll')}
            </button>
          )}
        </div>
      )}
      <p className="text-xs text-faint">{t('devices.privacy')}</p>
      {confirm && (
        <ConfirmDialog
          onClose={() => setConfirm(null)}
          title={confirm === 'all' ? t('devices.logoutAllTitle') : t('devices.logoutOneTitle')}
          message={confirm === 'all' ? t('devices.logoutAllText') : t('devices.logoutOneText', { name: deviceName(confirm) })}
          confirmLabel={confirm === 'all' ? t('devices.logoutAll') : t('devices.logout')}
          onConfirm={() => logout.mutate(confirm)}
          pending={logout.isPending}
          error={logout.error?.message}
        />
      )}
    </Section>
  );
}

function maskEmail(email: string) {
  const at = email.lastIndexOf('@');
  const local = email.slice(0, at);
  return `${local.slice(0, 1)}${'•'.repeat(Math.max(local.length - 1, 3))}${email.slice(at)}`;
}

function AccountRow({ label, children, action }: { label: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className={`${groupRow} flex-wrap gap-y-1`}>
      <dt className="shrink-0 basis-full font-medium sm:basis-36">{label}</dt>
      <dd className="flex min-w-0 flex-1 items-center justify-between gap-3 sm:justify-end">
        <div className="flex min-w-0 flex-col text-muted sm:items-end sm:text-right">{children}</div>
        {action}
      </dd>
    </div>
  );
}

export function AccountSettings() {
  const { t } = useTranslation();
  const { t: security } = useTranslation('security');
  const me = useCurrentUser();
  const streamer = useStreamerMode();
  const emailEnabled = useAuthStatus().data?.emailEnabled;
  const [emailShown, setEmailShown] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [changingEmail, setChangingEmail] = useState(false);
  const [addingBirthYear, setAddingBirthYear] = useState(false);
  return (
    <Section title={t('settings.nav.account')}>
      <Section sub title={security('account.info')}>
        <dl className={groupCard}>
          <AccountRow
            label={t('auth.username')}
            action={
              <SettingsLink section="profile" className={secondaryButton}>
                {t('actions.edit')}
              </SettingsLink>
            }
          >
            <p className="truncate">{me.username}</p>
          </AccountRow>
          <AccountRow
            label={t('auth.email')}
            action={
              <div className="flex shrink-0 gap-1">
                <button
                  type="button"
                  className={ghostButton}
                  disabled={hidesPersonal(streamer)}
                  title={hidesPersonal(streamer) ? t('streamer.hiddenPersonal') : undefined}
                  onClick={() => setEmailShown((shown) => !shown)}
                >
                  {emailShown ? t('settings.hide') : t('settings.show')}
                </button>
                <button type="button" className={secondaryButton} aria-label={security('email.change')} onClick={() => setChangingEmail(true)}>
                  {t('actions.edit')}
                </button>
              </div>
            }
          >
            <div className="flex min-w-0 flex-col gap-1 sm:items-end">
              <p className="max-w-full truncate">{emailShown && !hidesPersonal(streamer) ? me.email : maskEmail(me.email)}</p>
              <EmailVerificationState />
              <PendingEmail />
            </div>
          </AccountRow>
          <AccountRow
            label={t('auth.birthYear')}
            action={
              me.birthYear === null && (
                <button type="button" className={secondaryButton} onClick={() => setAddingBirthYear(true)}>
                  {t('account.addBirthYear')}
                </button>
              )
            }
          >
            {me.birthYear === null ? <p className="text-muted">{t('account.noBirthYear')}</p> : <p>{hidesPersonal(streamer) ? '••••' : me.birthYear}</p>}
          </AccountRow>
          <AccountRow label={t('settings.role')}>
            <p>{me.isAdmin ? t('roles.admin') : t('roles.member')}</p>
          </AccountRow>
          <AccountRow label={t('settings.joined')}>
            <p>{formatDateTime(me.createdAt)}</p>
          </AccountRow>
        </dl>
      </Section>
      <Section sub title={security('account.access')} description={security('account.accessHint')}>
        <div className={groupCard}>
          <dl className="flex flex-col divide-y divide-field-border/30">
          <AccountRow
            label={t('auth.password')}
            action={
              <button type="button" className={secondaryButton} onClick={() => setChangingPassword(true)}>
                {t('actions.edit')}
              </button>
            }
          >
            <p aria-hidden className="text-muted">
              ••••••••
            </p>
          </AccountRow>
          <AccountRow
            label={security('account.sessions')}
            action={
              <SettingsLink section="devices" className={secondaryButton}>
                {security('account.sessionsOpen')}
              </SettingsLink>
            }
          >
            <p className="text-xs text-faint">{security('account.sessionsHint')}</p>
          </AccountRow>
          </dl>
          <TwoFactorSettings />
          <PasskeySettings />
          {emailEnabled && (
            <div className={switchRow}>
              <PreferenceSwitch field="emailNewLogin" label={security('account.emailNewLogin')} description={security('account.emailNewLoginHint')} />
            </div>
          )}
        </div>
      </Section>
      <Section sub title={security('account.data')}>
        <div className={groupCard}>
          <ExportData />
          <AuthorizedApps />
        </div>
      </Section>
      <Section sub title={security('account.danger')} description={security('account.dangerHint')}>
        <div className={groupCard}>
          <DeactivateAccount />
          <DeleteAccount />
        </div>
      </Section>
      {changingPassword && <ChangePasswordDialog onClose={() => setChangingPassword(false)} />}
      {changingEmail && <ChangeEmailDialog onClose={() => setChangingEmail(false)} />}
      {addingBirthYear && <BirthYearDialog onClose={() => setAddingBirthYear(false)} />}
    </Section>
  );
}

type BooleanPreference = { [K in keyof UserPreferences]: UserPreferences[K] extends boolean ? K : never }[keyof UserPreferences];

// Saved on its own; the switch shows the new value while the save is in flight.
export function PreferenceSwitch({ field, label, description, disabled }: { field: BooleanPreference; label: string; description?: string; disabled?: boolean }) {
  const me = useCurrentUser();
  const [pending, setPending] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-1">
      <Switch
        label={label}
        description={description}
        disabled={disabled}
        checked={pending ?? me.preferences[field]}
        onChange={(e) => {
          const value = e.target.checked;
          setPending(value);
          setError(null);
          updatePreferences({ [field]: value })
            .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
            .finally(() => setPending(null));
        }}
      />
      <FormError message={error} />
    </div>
  );
}

function BlockedUsers() {
  const { t } = useTranslation('security');
  const blocked = (useRelationships().data ?? []).filter((r) => r.type === 'BLOCKED');
  const { unblock } = useRelationshipActions();
  return (
    <div className="flex max-w-xl flex-col gap-2">
      {blocked.length === 0 ? (
        <p className="text-sm text-faint">{t('privacy.blockedNone')}</p>
      ) : (
        <ul aria-label={t('privacy.blocked')} className={groupCard}>
          {blocked.map(({ user }) => (
            <li key={user.id} className={groupRow}>
              <Avatar user={user} size="sm" />
              <p className="min-w-0 flex-1 truncate font-medium">{displayNameOf(user)}</p>
              <button type="button" className={secondaryButton} disabled={unblock.isPending} onClick={() => unblock.mutate(user.id)}>
                {t('privacy.unblock')}
              </button>
            </li>
          ))}
        </ul>
      )}
      <FormError message={unblock.error?.message} />
    </div>
  );
}

function RadioGroup<T extends string>({
  legend,
  hint,
  name,
  options,
  value,
  label,
  onChange,
}: {
  legend: string;
  hint?: string;
  name: string;
  options: readonly T[];
  value: T;
  label: (option: T) => string;
  onChange: (option: T) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="pb-1 text-sm font-medium text-muted">{legend}</legend>
      {hint && <p className="pb-1 text-xs text-faint">{hint}</p>}
      <div className="grid max-w-xl gap-2 sm:grid-cols-2">
        {options.map((option) => (
          <label key={option} className={optionCard}>
            <input type="radio" name={name} checked={value === option} onChange={() => onChange(option)} className="accent-accent" />
            {label(option)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function PrivacySettings() {
  const { t } = useTranslation('security');
  const me = useCurrentUser();
  const update = useUpdateProfile();
  // The choice being saved shows right away instead of the radio snapping back until the reply.
  const pending = update.isPending ? update.variables : undefined;
  return (
    <Section title={t('privacy.title')} description={t('privacy.description')}>
      <Section sub title={t('privacy.contact')}>
        <RadioGroup
          legend={t('privacy.friendRequests')}
          name="friendRequestPrivacy"
          options={friendRequestPrivacySchema.options}
          value={pending?.friendRequestPrivacy ?? me.friendRequestPrivacy}
          label={(option) => t(`privacy.friendRequestOptions.${option}`)}
          onChange={(friendRequestPrivacy) => update.mutate({ friendRequestPrivacy })}
        />
        <div className={groupCard}>
          <div className={switchRow}>
            <PreferenceSwitch field="allowGroupDms" label={t('privacy.allowGroupDms')} description={t('privacy.allowGroupDmsHint')} />
          </div>
          <div className={switchRow}>
            <PreferenceSwitch field="allowCalls" label={t('privacy.allowCalls')} description={t('privacy.allowCallsHint')} />
          </div>
          <div className={switchRow}>
            <PreferenceSwitch field="allowServerInvites" label={t('privacy.allowServerInvites')} description={t('privacy.allowServerInvitesHint')} />
          </div>
        </div>
      </Section>
      <Section sub title={t('privacy.visibility')}>
        <RadioGroup
          legend={t('privacy.profile')}
          hint={t('privacy.profileHint')}
          name="profileVisibility"
          options={profileVisibilitySchema.options}
          value={pending?.profileVisibility ?? me.profileVisibility}
          label={(option) => t(`privacy.profileOptions.${option}`)}
          onChange={(profileVisibility) => update.mutate({ profileVisibility })}
        />
        <div className={groupCard}>
          <div className={switchRow}>
            <PreferenceSwitch field="showVoiceStatus" label={t('privacy.showVoiceStatus')} description={t('privacy.showVoiceStatusHint')} />
          </div>
          <div className={switchRow}>
            <PreferenceSwitch field="sendTyping" label={t('privacy.sendTyping')} description={t('privacy.sendTypingHint')} />
          </div>
          <div className={switchRow}>
            <Switch
              label={t('privacy.allowClips')}
              description={t('privacy.allowClipsHint')}
              checked={pending?.allowClips ?? me.allowClips}
              onChange={(e) => update.mutate({ allowClips: e.target.checked })}
            />
          </div>
        </div>
        <FormError message={update.error?.message} />
      </Section>
      <Section sub title={t('privacy.blocked')} description={t('privacy.blockedHint')}>
        <BlockedUsers />
      </Section>
    </Section>
  );
}

const toTime = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const toMinutes = (time: string) => {
  const [hours = 0, minutes = 0] = time.split(':').map(Number);
  return hours * 60 + minutes;
};

export function DndScheduleSettings() {
  const { t } = useTranslation('security');
  const me = useCurrentUser();
  const update = useUpdateProfile();
  const schedule = me.dndSchedule;
  const [enabled, setEnabled] = useState(schedule !== null);
  const [start, setStart] = useState(toTime(schedule?.start ?? 23 * 60));
  const [end, setEnd] = useState(toTime(schedule?.end ?? 8 * 60));
  const zone = schedule?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const fieldError = update.error instanceof ApiError ? Object.values(update.error.fields ?? {})[0] : undefined;
  const save = (on: boolean) =>
    update.mutate({
      dndSchedule: on ? { start: toMinutes(start), end: toMinutes(end), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone } : null,
    });
  const savedStart = toTime(schedule?.start ?? 23 * 60);
  const savedEnd = toTime(schedule?.end ?? 8 * 60);
  // Turning the schedule on waits for the times to be saved; turning it off saves at once.
  const dirty = enabled && (schedule === null || start !== savedStart || end !== savedEnd);
  return (
    <section aria-labelledby="dnd-title" className="flex max-w-md flex-col gap-4 border-t border-border pt-6">
      <div className="flex flex-col gap-1">
        <h3 id="dnd-title" className="text-lg font-semibold">
          {t('dnd.title')}
        </h3>
        <p className="text-sm text-muted">{t('dnd.hint', { zone })}</p>
      </div>
      <Switch
        label={t('dnd.toggle')}
        checked={enabled}
        disabled={update.isPending}
        onChange={(e) => {
          setEnabled(e.target.checked);
          update.reset();
          if (!e.target.checked && schedule !== null) save(false);
        }}
      />
      {enabled && (
        <div className="flex gap-3">
          <Field label={t('dnd.from')} type="time" value={start} required onChange={(e) => setStart(e.target.value)} className="w-32 font-mono" />
          <Field label={t('dnd.to')} type="time" value={end} required onChange={(e) => setEnd(e.target.value)} className="w-32 font-mono" />
        </div>
      )}
      <SaveBar
        dirty={dirty && !!start && !!end}
        saved={update.isSuccess}
        pending={update.isPending}
        error={fieldError ?? update.error?.message}
        onReset={() => {
          update.reset();
          setStart(savedStart);
          setEnd(savedEnd);
          if (schedule === null) setEnabled(false);
        }}
        onSave={() => save(true)}
      />
    </section>
  );
}

// Why a profile shows less than usual.
export function ProfileNotices({ profile }: { profile: UserProfile }) {
  const { t } = useTranslation('security');
  if (!profile.deactivated && !profile.restricted) return null;
  return (
    <div className="flex flex-col gap-1 text-xs">
      {profile.deactivated && <p className="font-medium text-warning">{t('deactivate.badge')}</p>}
      {profile.restricted && <p className="text-muted">{t('privacy.hidden')}</p>}
    </div>
  );
}
