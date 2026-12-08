import {
  changePasswordSchema,
  deleteAccountSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  setBirthYearSchema,
  twoFactorActionSchema,
  type ChangePasswordInput,
  type DeleteAccountInput,
  type TwoFactorActionInput,
  type TwoFactorBackupCodesResponse,
  type TwoFactorSetupResponse,
  type UserResponse,
  type OAuthAuthorizationsResponse,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { api, ApiError, meKey, queryClient, useAuthStatus, useCurrentUser, useLogout, useMe } from '../api';
import {
  Avatar,
  CheckboxField,
  dangerButton,
  dangerOutlineButton,
  Dialog,
  DialogActions,
  Field,
  FormError,
  groupRow,
  issuesToFields,
  primaryButton,
  secondaryButton,
  useCopy,
  type FieldErrors,
} from '../ui';
import { AuthForm, AuthFrame, AuthHeading, LegalConsent } from './auth';
import { settingRow } from './settings';

const linkClass = 'text-text underline decoration-faint underline-offset-2 hover:decoration-text';
const resendCooldownSeconds = 60;


function useResendVerification() {
  const [cooldown, setCooldown] = useState(0);
  const resend = useMutation({
    mutationFn: () => api<void>('/api/auth/resend-verification', { method: 'POST' }),
    onSuccess: () => setCooldown(resendCooldownSeconds),
  });
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);
  return { resend, cooldown };
}

export function ForgotPassword() {
  const { t } = useTranslation();
  const [error, setError] = useState<string | undefined>();
  const send = useMutation({
    mutationFn: (email: string) => api<void>('/api/auth/forgot-password', { method: 'POST', body: { email } }),
  });

  function submit(form: HTMLFormElement) {
    const parsed = forgotPasswordSchema.safeParse(Object.fromEntries(new FormData(form)));
    setError(parsed.success ? undefined : issuesToFields(parsed.error.issues).email);
    if (parsed.success) send.mutate(parsed.data.email);
  }

  return (
    <AuthForm title={t('account.forgotTitle')} subtitle={t('account.forgotHint')} onSubmit={submit} footer={<BackToLogin />}>
      {send.isSuccess ? (
        <p role="status" className="text-sm">
          {t('account.forgotSent')}
        </p>
      ) : (
        <>
          <Field label={t('auth.email')} name="email" type="email" autoComplete="email" autoFocus error={error} />
          <FormError message={send.error?.message} />
          <button type="submit" className={primaryButton} disabled={send.isPending}>
            {t('account.sendLink')}
          </button>
        </>
      )}
    </AuthForm>
  );
}

function BackToLogin() {
  const { t } = useTranslation();
  return (
    <Link to="/login" className={linkClass}>
      {t('account.backToLogin')}
    </Link>
  );
}

export function ResetPassword() {
  const { t } = useTranslation();
  const token = useSearchParams()[0].get('token') ?? '';
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const reset = useMutation({
    mutationFn: (password: string) =>
      api<void>('/api/auth/reset-password', { method: 'POST', body: { token, password } }),
  });

  function submit(form: HTMLFormElement) {
    reset.reset();
    const parsed = resetPasswordSchema.safeParse({ token, password: new FormData(form).get('password') });
    setFieldErrors(parsed.success ? {} : issuesToFields(parsed.error.issues));
    if (parsed.success) reset.mutate(parsed.data.password);
  }

  if (reset.isSuccess) {
    return (
      <div className="flex flex-col gap-4">
        <AuthHeading title={t('account.resetTitle')} />
        <p role="status" className="text-sm">
          {t('account.resetDone')}
        </p>
        <Link to="/login" className={primaryButton}>
          {t('auth.login')}
        </Link>
      </div>
    );
  }

  return (
    <AuthForm title={t('account.resetTitle')} subtitle={t('account.resetHint')} onSubmit={submit} footer={<BackToLogin />}>
      <Field
        label={t('account.newPassword')}
        name="password"
        type="password"
        autoComplete="new-password"
        autoFocus
        error={fieldErrors.password}
      />
      <FormError message={fieldErrors.token ? t('account.invalidLink') : reset.error?.message} />
      <button type="submit" className={primaryButton} disabled={reset.isPending}>
        {t('account.changePassword')}
      </button>
    </AuthForm>
  );
}

export function VerifyEmail() {
  const { t } = useTranslation();
  const token = useSearchParams()[0].get('token') ?? '';
  const loggedIn = !!useMe().data;
  const verify = useMutation({
    mutationFn: () => api<void>('/api/auth/verify-email', { method: 'POST', body: { token } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: meKey }),
  });
  const { mutate } = verify;

  useEffect(() => {
    if (token) mutate();
  }, [token, mutate]);

  return (
    <div className="flex flex-col gap-4">
      <AuthHeading title={t('account.verifyTitle')} />
      {!token && <FormError message={t('account.invalidLink')} />}
      {verify.isPending && <p className="text-sm text-muted">{t('common.loading')}</p>}
      <FormError message={verify.error?.message} />
      {verify.isSuccess && (
        <p role="status" className="text-sm">
          {t('account.verifyDone')}
        </p>
      )}
      {(verify.isSuccess || verify.isError || !token) && (
        <Link to={loggedIn ? '/app' : '/login'} className={primaryButton}>
          {loggedIn ? t('account.continue') : t('auth.login')}
        </Link>
      )}
    </div>
  );
}

function GateFooter() {
  const { t } = useTranslation();
  const logout = useLogout();
  return (
    <>
      <FormError message={logout.error?.message} />
      <button type="button" className={`${secondaryButton} self-center`} disabled={logout.isPending} onClick={() => logout.mutate()}>
        {t('actions.logout')}
      </button>
    </>
  );
}

export function VerifyEmailGate() {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const { resend, cooldown } = useResendVerification();
  return (
    <AuthFrame>
      <div className="flex flex-col gap-4">
        <h2 className="text-lg font-semibold">{t('account.verifyGateTitle')}</h2>
        <p className="text-sm text-muted">
          {t('account.verifyGateText', { email: me.email })}
        </p>
        {resend.isSuccess && (
          <p role="status" className="text-sm">
            {t('account.verificationSent')}
          </p>
        )}
        <FormError message={resend.error?.message} />
        <button
          type="button"
          className={primaryButton}
          disabled={resend.isPending || cooldown > 0}
          onClick={() => resend.mutate()}
        >
          {cooldown > 0 ? t('account.resendIn', { seconds: cooldown }) : t('account.resend')}
        </button>
        <button
          type="button"
          className={secondaryButton}
          onClick={() => void queryClient.invalidateQueries({ queryKey: meKey })}
        >
          {t('account.verifiedContinue')}
        </button>
        <GateFooter />
      </div>
    </AuthFrame>
  );
}

export function TermsGate() {
  const { t } = useTranslation();
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const accept = useMutation({
    mutationFn: () => api<UserResponse | undefined>('/api/users/me/accept-terms', { method: 'POST' }),
    onSuccess: (response) => {
      if (response?.user) queryClient.setQueryData(meKey, response.user);
      else void queryClient.invalidateQueries({ queryKey: meKey });
    },
  });
  return (
    <AuthFrame>
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!accepted) return setError(t('account.termsRequired'));
          setError(undefined);
          accept.mutate();
        }}
      >
        <h2 className="text-lg font-semibold">{t('account.termsGateTitle')}</h2>
        <p className="text-sm text-muted">{t('account.termsGateText')}</p>
        <ul className="flex flex-col gap-1 text-sm">
          <li>
            <a href="/privacy" target="_blank" rel="noopener" className={linkClass}>
              {t('legal.privacyTitle')}
            </a>
          </li>
          <li>
            <a href="/terms" target="_blank" rel="noopener" className={linkClass}>
              {t('legal.termsTitle')}
            </a>
          </li>
        </ul>
        <CheckboxField
          label={<LegalConsent />}
          checked={accepted}
          onChange={(e) => setAccepted(e.target.checked)}
          error={error}
        />
        <FormError message={accept.error?.message} />
        <button type="submit" className={primaryButton} disabled={accept.isPending}>
          {t('account.continue')}
        </button>
        <GateFooter />
      </form>
    </AuthFrame>
  );
}

export function EmailVerificationState() {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const emailEnabled = useAuthStatus().data?.emailEnabled;
  const { resend, cooldown } = useResendVerification();
  if (!emailEnabled) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <span className={me.emailVerified ? 'text-success' : 'text-warning'}>
        {me.emailVerified ? t('account.emailVerified') : t('account.emailNotVerified')}
      </span>
      {!me.emailVerified && (
        <button
          type="button"
          className={secondaryButton}
          disabled={resend.isPending || cooldown > 0}
          onClick={() => resend.mutate()}
        >
          {cooldown > 0 ? t('account.resendIn', { seconds: cooldown }) : t('account.resend')}
        </button>
      )}
      <FormError message={resend.error?.message} />
    </div>
  );
}

export function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const change = useMutation({
    mutationFn: (input: ChangePasswordInput) =>
      api<void>('/api/users/me/password', { method: 'PATCH', body: input }),
    onError: (err) => setFieldErrors((err instanceof ApiError && err.fields) || {}),
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    change.reset();
    const form = e.currentTarget;
    const parsed = changePasswordSchema.safeParse(Object.fromEntries(new FormData(form)));
    setFieldErrors(parsed.success ? {} : issuesToFields(parsed.error.issues));
    if (parsed.success) change.mutate(parsed.data, { onSuccess: () => form.reset() });
  }

  const onField = change.error instanceof ApiError && change.error.fields;
  return (
    <Dialog onClose={onClose} title={t('account.changePassword')}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        <Field
          label={t('account.currentPassword')}
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          autoFocus
          error={fieldErrors.currentPassword}
        />
        <Field
          label={t('account.newPassword')}
          name="newPassword"
          type="password"
          autoComplete="new-password"
          error={fieldErrors.newPassword}
        />
        {me.twoFactorEnabled && <TwoFactorCodeField error={fieldErrors.code} />}
        <FormError message={change.error && !onField ? change.error.message : null} />
        {change.isSuccess && (
          <p role="status" className="text-sm text-success">
            {t('account.passwordChanged')}
          </p>
        )}
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {change.isSuccess ? t('actions.close') : t('actions.cancel')}
          </button>
          <button type="submit" className={primaryButton} disabled={change.isPending}>
            {t('account.changePassword')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

// Accounts from before the question add their year once; the API refuses a second change.
export function BirthYearDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [error, setError] = useState<string | undefined>();
  const save = useMutation({
    mutationFn: (birthYear: number) => api<UserResponse>('/api/users/me/birth-year', { method: 'PUT', body: { birthYear } }),
    onSuccess: ({ user }) => {
      queryClient.setQueryData(meKey, user);
      onClose();
    },
    onError: (err) => setError(err instanceof ApiError ? err.fields?.birthYear : undefined),
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    save.reset();
    const value = String(new FormData(e.currentTarget).get('birthYear') ?? '').trim();
    const parsed = setBirthYearSchema.safeParse({ birthYear: value ? Number(value) : undefined });
    setError(value ? (parsed.success ? undefined : issuesToFields(parsed.error.issues).birthYear) : t('auth.birthYearRequired'));
    if (parsed.success) save.mutate(parsed.data.birthYear);
  }

  return (
    <Dialog onClose={onClose} title={t('account.addBirthYear')}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        <p className="text-sm text-muted">{t('account.birthYearOnce')}</p>
        <Field
          label={t('auth.birthYear')}
          name="birthYear"
          type="number"
          inputMode="numeric"
          autoComplete="bday-year"
          min={1900}
          max={new Date().getFullYear()}
          className="w-28"
          autoFocus
          hint={t('auth.birthYearHint')}
          error={error}
        />
        <FormError message={save.error && !error ? save.error.message : null} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('actions.cancel')}
          </button>
          <button type="submit" className={primaryButton} disabled={save.isPending}>
            {t('actions.save')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function saveFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function ExportData() {
  const { t } = useTranslation();
  const exportData = useMutation({
    mutationFn: () => api<unknown>('/api/users/me/export'),
    onSuccess: (data) =>
      saveFile(
        new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
        `sisoda-verilerim-${new Date().toISOString().slice(0, 10)}.json`,
      ),
  });
  return (
    <section className={settingRow}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h3 className="font-medium">{t('account.exportTitle')}</h3>
        <p className="text-xs text-faint">{t('account.exportHint')}</p>
        <FormError message={exportData.error?.message} />
      </div>
      <button
        type="button"
        className={`${secondaryButton} self-start sm:self-center`}
        disabled={exportData.isPending}
        onClick={() => exportData.mutate()}
      >
        {exportData.isPending ? t('common.loading') : t('account.export')}
      </button>
    </section>
  );
}

// Applications the person let read their account through OAuth2; removing one ends its access.
export function AuthorizedApps() {
  const { t } = useTranslation('developers');
  const key = ['oauth2', 'authorizations'];
  const list = useQuery({ queryKey: key, queryFn: async () => (await api<OAuthAuthorizationsResponse>('/api/oauth2/authorizations')).authorizations });
  const revoke = useMutation({
    mutationFn: (applicationId: string) => api<void>(`/api/oauth2/authorizations/${applicationId}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  if (!list.data?.length) return null;
  return (
    <section aria-labelledby="authorized-title" className="flex flex-col divide-y divide-field-border/30">
      <div className={settingRow}>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 id="authorized-title" className="font-medium">
            {t('authorized.title')}
          </h3>
          <p className="text-xs text-faint">{t('authorized.hint')}</p>
          <FormError message={revoke.error?.message} />
        </div>
      </div>
      <ul className="flex flex-col divide-y divide-field-border/30">
        {list.data.map(({ application, scopes }) => (
          <li key={application.id} className={`${groupRow} pl-8`}>
            <Avatar user={application} size="sm" />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{application.username}</p>
              <p className="truncate text-xs text-faint">{scopes.join(', ')}</p>
            </div>
            <button type="button" className={secondaryButton} disabled={revoke.isPending} onClick={() => revoke.mutate(application.id)}>
              {t('authorized.revoke')}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function DeleteAccountDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const remove = useMutation({
    mutationFn: (input: DeleteAccountInput) => api<void>('/api/users/me', { method: 'DELETE', body: input }),
    onSuccess: () => {
      queryClient.setQueryData(meKey, null);
      queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== meKey[0] });
    },
    onError: (err) => setFieldErrors((err instanceof ApiError && err.fields) || {}),
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    remove.reset();
    const parsed = deleteAccountSchema.safeParse(Object.fromEntries(new FormData(e.currentTarget)));
    setFieldErrors(parsed.success ? {} : issuesToFields(parsed.error.issues));
    if (parsed.success) remove.mutate(parsed.data);
  }

  const onField = remove.error instanceof ApiError && remove.error.fields;

  return (
    <Dialog onClose={onClose} title={t('account.deleteTitle')}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        <p className="text-sm text-muted">{t('account.deleteText')}</p>
        <PasswordField error={fieldErrors.password} autoFocus />
        {me.twoFactorEnabled && <TwoFactorCodeField error={fieldErrors.code} />}
        <FormError message={remove.error && !onField ? remove.error.message : null} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('actions.cancel')}
          </button>
          <button type="submit" className={dangerButton} disabled={remove.isPending}>
            {t('account.deleteConfirm')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

export function DeleteAccount() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <section className={settingRow}>
      <div className="min-w-0 flex-1">
        <h3 className="font-medium text-danger">{t('account.deleteTitle')}</h3>
        <p className="text-xs text-faint">{t('account.deleteHint')}</p>
      </div>
      <button type="button" className={`${dangerOutlineButton} self-start sm:self-center`} onClick={() => setOpen(true)}>
        {t('account.deleteTitle')}
      </button>
      {open && <DeleteAccountDialog onClose={() => setOpen(false)} />}
    </section>
  );
}

export function TwoFactorCodeField({ error }: { error: string | undefined }) {
  const { t } = useTranslation();
  return (
    <Field
      label={t('twoFactor.codeOrBackup')}
      name="code"
      autoComplete="one-time-code"
      autoCapitalize="none"
      spellCheck={false}
      maxLength={11}
      className="font-mono"
      error={error}
    />
  );
}

export function PasswordField({ error, autoFocus }: { error: string | undefined; autoFocus?: boolean }) {
  const { t } = useTranslation();
  return (
    <Field
      label={t('auth.password')}
      name="password"
      type="password"
      autoComplete="current-password"
      autoFocus={autoFocus}
      error={error}
    />
  );
}

// Shown once, right after they are made; the API keeps only their hashes.
function BackupCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const { copied, error, copy } = useCopy();
  const [saved, setSaved] = useState(false);
  const text = codes.join('\n');
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted">{t('twoFactor.backupHint')}</p>
      <ul
        aria-label={t('twoFactor.backupTitle')}
        className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-md border border-border bg-sunken px-4 py-3 font-mono text-sm"
      >
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondaryButton} onClick={() => copy('codes', text)}>
          {copied ? t('actions.copied') : t('actions.copy')}
        </button>
        <button
          type="button"
          className={secondaryButton}
          onClick={() =>
            saveFile(
              new Blob([`${t('twoFactor.fileHeader', { username: me.username })}\n\n${text}\n`], { type: 'text/plain' }),
              'sisoda-yedek-kodlar.txt',
            )
          }
        >
          {t('twoFactor.download')}
        </button>
      </div>
      <FormError message={error} />
      <CheckboxField label={t('twoFactor.saved')} checked={saved} onChange={(e) => setSaved(e.target.checked)} />
      <DialogActions>
        <button type="button" className={primaryButton} disabled={!saved} onClick={onDone}>
          {t('twoFactor.done')}
        </button>
      </DialogActions>
    </div>
  );
}

// The password-plus-code form behind turning 2FA on, new backup codes and turning it off.
function useTwoFactorAction<T>(path: string, method: 'POST' | 'DELETE', onSuccess: (data: T) => void) {
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const mutation = useMutation({
    mutationFn: (input: TwoFactorActionInput) => api<T>(path, { method, body: input }),
    onSuccess: async (data) => {
      onSuccess(data);
      await queryClient.invalidateQueries({ queryKey: meKey });
    },
    onError: (err) => setFieldErrors((err instanceof ApiError && err.fields) || {}),
  });
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    mutation.reset();
    const parsed = twoFactorActionSchema.safeParse(Object.fromEntries(new FormData(e.currentTarget)));
    setFieldErrors(parsed.success ? {} : issuesToFields(parsed.error.issues));
    if (parsed.success) mutation.mutate(parsed.data);
  }
  const onField = mutation.error instanceof ApiError && mutation.error.fields;
  return { mutation, fieldErrors, submit, generalError: mutation.error && !onField ? mutation.error.message : null };
}

function EnableTwoFactorDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { copied, error: copyError, copy } = useCopy();
  const [codes, setCodes] = useState<string[] | null>(null);
  // A query rather than a mutation so StrictMode's double effects don't start two setups with different secrets.
  const setup = useQuery({
    queryKey: ['two-factor-setup'],
    queryFn: () => api<TwoFactorSetupResponse>('/api/users/me/two-factor/setup', { method: 'POST' }),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const enable = useTwoFactorAction<TwoFactorBackupCodesResponse>('/api/users/me/two-factor', 'POST', (data) =>
    setCodes(data.backupCodes),
  );

  return (
    <Dialog onClose={onClose} title={codes ? t('twoFactor.backupTitle') : t('twoFactor.enableTitle')}>
      {codes ? (
        <BackupCodes codes={codes} onDone={onClose} />
      ) : setup.isPending ? (
        <p className="text-sm text-muted">{t('common.loading')}</p>
      ) : setup.isError ? (
        <FormError message={setup.error.message} />
      ) : (
        <form noValidate onSubmit={enable.submit} className="flex flex-col gap-3">
          <p className="text-sm text-muted">{t('twoFactor.scan')}</p>
          <img src={setup.data.qr} alt={t('twoFactor.qrAlt')} className="size-44 self-center rounded-md bg-white" />
          <div className="flex flex-col gap-1.5">
            <p className="text-sm font-medium text-muted">{t('twoFactor.manualKey')}</p>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 rounded-md border border-border bg-sunken px-3 py-2 font-mono text-sm break-all">
                {setup.data.secret.match(/.{1,4}/g)?.join(' ')}
              </code>
              <button type="button" className={secondaryButton} onClick={() => copy('secret', setup.data.secret)}>
                {copied ? t('actions.copied') : t('actions.copy')}
              </button>
            </div>
            <FormError message={copyError} />
          </div>
          <Field
            label={t('twoFactor.code')}
            name="code"
            autoComplete="one-time-code"
            inputMode="numeric"
            maxLength={6}
            className="font-mono"
            error={enable.fieldErrors.code}
          />
          <PasswordField error={enable.fieldErrors.password} />
          <FormError message={enable.generalError} />
          <DialogActions>
            <button type="button" className={secondaryButton} onClick={onClose}>
              {t('actions.cancel')}
            </button>
            <button type="submit" className={primaryButton} disabled={enable.mutation.isPending}>
              {t('twoFactor.confirmEnable')}
            </button>
          </DialogActions>
        </form>
      )}
    </Dialog>
  );
}

function RegenerateCodesDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [codes, setCodes] = useState<string[] | null>(null);
  const regenerate = useTwoFactorAction<TwoFactorBackupCodesResponse>('/api/users/me/two-factor/backup-codes', 'POST', (data) =>
    setCodes(data.backupCodes),
  );
  return (
    <Dialog onClose={onClose} title={codes ? t('twoFactor.backupTitle') : t('twoFactor.regenerate')}>
      {codes ? (
        <BackupCodes codes={codes} onDone={onClose} />
      ) : (
        <form noValidate onSubmit={regenerate.submit} className="flex flex-col gap-3">
          <p className="text-sm text-muted">{t('twoFactor.regenerateText')}</p>
          <PasswordField error={regenerate.fieldErrors.password} autoFocus />
          <TwoFactorCodeField error={regenerate.fieldErrors.code} />
          <FormError message={regenerate.generalError} />
          <DialogActions>
            <button type="button" className={secondaryButton} onClick={onClose}>
              {t('actions.cancel')}
            </button>
            <button type="submit" className={primaryButton} disabled={regenerate.mutation.isPending}>
              {t('twoFactor.regenerate')}
            </button>
          </DialogActions>
        </form>
      )}
    </Dialog>
  );
}

function DisableTwoFactorDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const disable = useTwoFactorAction<void>('/api/users/me/two-factor', 'DELETE', onClose);
  return (
    <Dialog onClose={onClose} title={t('twoFactor.disableTitle')}>
      <form noValidate onSubmit={disable.submit} className="flex flex-col gap-3">
        <p className="text-sm text-muted">{t('twoFactor.disableText')}</p>
        <PasswordField error={disable.fieldErrors.password} autoFocus />
        <TwoFactorCodeField error={disable.fieldErrors.code} />
        <FormError message={disable.generalError} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('actions.cancel')}
          </button>
          <button type="submit" className={dangerButton} disabled={disable.mutation.isPending}>
            {t('twoFactor.disableConfirm')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

export function TwoFactorSettings() {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const available = useAuthStatus().data?.twoFactorAvailable;
  const [dialog, setDialog] = useState<'enable' | 'regenerate' | 'disable' | null>(null);
  if (!available && !me.twoFactorEnabled) return null;
  const close = () => setDialog(null);
  return (
    <section className={settingRow}>
      <div className="min-w-0 flex-1">
        <h3 className="flex flex-wrap items-baseline gap-x-2 font-medium">
          {t('twoFactor.title')}
          <span className={`text-xs font-normal ${me.twoFactorEnabled ? 'text-success' : 'text-muted'}`}>
            {me.twoFactorEnabled ? t('twoFactor.on') : t('twoFactor.off')}
          </span>
        </h3>
        <p className="text-xs text-faint">{me.twoFactorEnabled ? t('twoFactor.hintOn') : t('twoFactor.hintOff')}</p>
      </div>
      <div className="flex flex-wrap gap-2 self-start sm:self-center">
        {me.twoFactorEnabled ? (
          <>
            <button type="button" className={secondaryButton} onClick={() => setDialog('regenerate')}>
              {t('twoFactor.regenerate')}
            </button>
            <button type="button" className={dangerOutlineButton} onClick={() => setDialog('disable')}>
              {t('twoFactor.disable')}
            </button>
          </>
        ) : (
          <button type="button" className={secondaryButton} onClick={() => setDialog('enable')}>
            {t('twoFactor.enable')}
          </button>
        )}
      </div>
      {dialog === 'enable' && <EnableTwoFactorDialog onClose={close} />}
      {dialog === 'regenerate' && <RegenerateCodesDialog onClose={close} />}
      {dialog === 'disable' && <DisableTwoFactorDialog onClose={close} />}
    </section>
  );
}
