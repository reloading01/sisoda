import {
  loginSchema,
  loginTwoFactorSchema,
  registerSchema,
  type LoginInput,
  type LoginResponse,
  type LoginTwoFactorInput,
  type RegisterInput,
  type TwoFactorChallenge,
  type UserResponse,
} from '@sisoda/shared';
import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, Navigate, Outlet, useSearchParams } from 'react-router';
import { api, ApiError, meKey, queryClient, useAuthStatus, useMe } from '../api';
import { adsMeasured, openCookiePreferences, trackSignup } from '../consent';
import { CheckboxField, Field, Fog, FormError, issuesToFields, primaryButton, secondaryButton, usePageTitle, type FieldErrors } from '../ui';
import { SignedOutInvite, useInvitePreview } from '../components/inviteCard';
import { PasskeySignIn, SuspensionNotice, usePasskeyTwoFactor } from './security';

// Only same-origin paths, so a crafted ?next= can't send users to another site after login.
function safeNext(next: string | null) {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return null;
  const url = new URL(next, window.location.origin);
  return url.origin === window.location.origin ? url.pathname + url.search : null;
}

function useNext() {
  return safeNext(useSearchParams()[0].get('next'));
}

// Signed-out visitors of /invite/:code arrive here with it as ?next=.
function inviteCodeOf(next: string | null) {
  return next?.match(/^\/invite\/([\w-]{1,64})$/)?.[1];
}

// The forms say "to join" only for an invite that can still be joined.
function useInviteValid(next: string | null) {
  return !!useInvitePreview(inviteCodeOf(next)).data;
}

function withNext(path: string, next: string | null) {
  return next ? `${path}?next=${encodeURIComponent(next)}` : path;
}

export function Brand({ className = '' }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <Link to="/" className={`flex items-center gap-2 text-text ${className}`}>
      <span aria-hidden className="sis-logo sis-logo-mark block size-7" />
      <span className="text-lg font-bold tracking-tight">{t('common.appName')}</span>
    </Link>
  );
}

// Wide screens get the night scene of the landing page beside the form.
export function AuthFrame({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-full bg-canvas">
      <aside className="sis-night relative hidden w-[42%] max-w-[38rem] shrink-0 flex-col justify-between overflow-hidden bg-sunken p-10 text-text lg:flex">
        <div aria-hidden="true" className="sis-specks absolute inset-x-0 top-0 h-2/3" />
        <div aria-hidden="true" className="absolute inset-0">
          <Fog lantern="top-[38%] right-[8%] size-[26rem] opacity-60" />
        </div>
        <Brand className="relative self-start" />
        <div className="relative max-w-md">
          <p className="text-[2.75rem] leading-[1] font-extrabold tracking-[-0.03em] text-balance">
            <Trans i18nKey="landing.headline" components={{ warm: <span className="text-accent" /> }} />
          </p>
          <p className="mt-5 leading-relaxed text-muted">{t('landing.lead')}</p>
        </div>
        <nav aria-label={t('landing.footer.label')} className="relative flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <Link to="/privacy" className="text-muted hover:text-text">
            {t('landing.footer.privacy')}
          </Link>
          <Link to="/terms" className="text-muted hover:text-text">
            {t('landing.footer.terms')}
          </Link>
          <Link to="/cookies" className="text-muted hover:text-text">
            {t('landing.footer.cookies')}
          </Link>
          <Link to="/guidelines" className="text-muted hover:text-text">
            {t('landing.footer.guidelines')}
          </Link>
          <Link to="/policies" className="text-muted hover:text-text">
            {t('landing.footer.policies')}
          </Link>
          {adsMeasured && (
            <button type="button" className="text-muted hover:text-text" onClick={openCookiePreferences}>
              {t('cookies.preferences')}
            </button>
          )}
        </nav>
      </aside>
      <main className="flex min-w-0 flex-1 flex-col items-center px-5 py-10 sm:justify-center sm:px-8">
        <div className="w-full max-w-sm">
          <Brand className="mb-10 lg:hidden" />
          <h1 className="sr-only">{t('common.appName')}</h1>
          {children}
        </div>
      </main>
    </div>
  );
}

// Login, register and "forgot password": logged-in users go straight to the app.
export function AuthLayout() {
  const next = useNext();
  if (useMe().data) return <Navigate to={next ?? '/app'} replace />;
  const inviteCode = inviteCodeOf(next);
  return (
    <AuthFrame>
      {inviteCode && (
        <div className="mb-8">
          <SignedOutInvite code={inviteCode} />
        </div>
      )}
      <Outlet />
    </AuthFrame>
  );
}

// Links from emails work whether or not this browser is logged in.
export function PublicAuthLayout() {
  return (
    <AuthFrame>
      <Outlet />
    </AuthFrame>
  );
}

export function AuthHeading({ title, subtitle }: { title: string; subtitle?: string }) {
  const { t } = useTranslation();
  usePageTitle(t('seo.page', { page: title }));
  return (
    <div className="mb-2">
      <h2 className="text-2xl font-bold tracking-tight">{title}</h2>
      {subtitle && <p className="mt-1 text-muted">{subtitle}</p>}
    </div>
  );
}

export function AuthForm({
  title,
  subtitle,
  onSubmit,
  children,
  footer,
}: {
  title: string;
  subtitle: string;
  onSubmit: (form: HTMLFormElement) => void;
  children: ReactNode;
  footer: ReactNode;
}) {
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        onSubmit(e.currentTarget);
      }}
    >
      <AuthHeading title={title} subtitle={subtitle} />
      {children}
      <p className="mt-2 text-sm text-muted">{footer}</p>
    </form>
  );
}

const linkClass = 'text-text underline decoration-faint underline-offset-2 hover:decoration-text';

function formValues(form: HTMLFormElement) {
  return Object.fromEntries(new FormData(form)) as Record<string, string>;
}

// Second login step: the password was right and the API handed out a ticket for the code.
function TwoFactorLogin({ ticket, passkey, onBack }: { ticket: string; passkey: boolean; onBack: (message: string | null) => void }) {
  const { t } = useTranslation();
  const [backup, setBackup] = useState(false);
  const [codeError, setCodeError] = useState<string | undefined>();
  const key = usePasskeyTwoFactor(ticket);
  const verify = useMutation({
    mutationFn: (input: LoginTwoFactorInput) => api<UserResponse>('/api/auth/login/2fa', { method: 'POST', body: input }),
    onSuccess: ({ user }) => queryClient.setQueryData(meKey, user),
    onError: (err) => {
      // 401: the ticket expired or too many wrong codes used it up; only the password step can issue another.
      if (err instanceof ApiError && err.status === 401) onBack(err.message);
      else setCodeError(err instanceof ApiError ? err.fields?.code : undefined);
    },
  });

  function submit(form: HTMLFormElement) {
    verify.reset();
    const parsed = loginTwoFactorSchema.safeParse({ ticket, code: formValues(form).code });
    setCodeError(parsed.success ? undefined : issuesToFields(parsed.error.issues).code);
    if (parsed.success) verify.mutate(parsed.data);
  }

  return (
    <AuthForm
      title={t('twoFactor.title')}
      subtitle={backup ? t('twoFactor.loginBackupSubtitle') : t('twoFactor.loginSubtitle')}
      onSubmit={submit}
      footer={
        <button type="button" className={linkClass} onClick={() => onBack(null)}>
          {t('account.backToLogin')}
        </button>
      }
    >
      <Field
        key={backup ? 'backup' : 'app'}
        label={backup ? t('twoFactor.backupCode') : t('twoFactor.code')}
        name="code"
        autoFocus
        autoComplete={backup ? 'off' : 'one-time-code'}
        inputMode={backup ? 'text' : 'numeric'}
        maxLength={backup ? 11 : 6}
        autoCapitalize="none"
        spellCheck={false}
        className="font-mono"
        error={codeError}
      />
      <button
        type="button"
        className={`${linkClass} -mt-2 self-start text-sm`}
        onClick={() => {
          setBackup((on) => !on);
          setCodeError(undefined);
          verify.reset();
        }}
      >
        {backup ? t('twoFactor.useApp') : t('twoFactor.useBackup')}
      </button>
      <FormError message={verify.error && !codeError ? verify.error.message : null} />
      <button type="submit" className={primaryButton} disabled={verify.isPending}>
        {verify.isPending ? t('twoFactor.verifying') : t('twoFactor.verify')}
      </button>
      {passkey && (
        <>
          <button
            type="button"
            className={secondaryButton}
            disabled={key.mutation.isPending}
            onClick={() =>
              key.mutation.mutate(undefined, {
                onError: (err) => {
                  if (err instanceof ApiError && err.status === 401 && err.code === 'UNAUTHORIZED') onBack(err.message);
                },
              })
            }
          >
            {key.label}
          </button>
          <FormError message={key.error} />
        </>
      )}
    </AuthForm>
  );
}

export function Login() {
  const { t } = useTranslation();
  const next = useNext();
  const inviteValid = useInviteValid(next);
  const emailEnabled = useAuthStatus().data?.emailEnabled;
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [email, setEmail] = useState('');
  const [challenge, setChallenge] = useState<TwoFactorChallenge | null>(null);
  const [ticketError, setTicketError] = useState<string | null>(null);
  const login = useMutation({
    mutationFn: (input: LoginInput) => api<LoginResponse>('/api/auth/login', { method: 'POST', body: input }),
    onSuccess: (res) => {
      if ('ticket' in res) setChallenge(res);
      else queryClient.setQueryData(meKey, res.user);
    },
    onError: (err) => setFieldErrors((err instanceof ApiError && err.fields) || {}),
  });

  function submit(form: HTMLFormElement) {
    login.reset();
    setTicketError(null);
    const parsed = loginSchema.safeParse(formValues(form));
    if (!parsed.success) {
      setFieldErrors(issuesToFields(parsed.error.issues));
      return;
    }
    setFieldErrors({});
    setEmail(parsed.data.email);
    login.mutate(parsed.data);
  }

  if (challenge) {
    return (
      <TwoFactorLogin
        ticket={challenge.ticket}
        passkey={challenge.passkey}
        onBack={(message) => {
          login.reset();
          setChallenge(null);
          setTicketError(message);
        }}
      />
    );
  }

  const shownOnField = login.error instanceof ApiError && (login.error.fields?.email || login.error.fields?.password);
  const suspended = login.error instanceof ApiError && login.error.code === 'ACCOUNT_SUSPENDED' ? login.error : null;
  const generalError = ticketError ?? (login.error && !shownOnField && !suspended ? login.error.message : null);

  return (
    <AuthForm
      title={t('auth.login')}
      subtitle={t(inviteValid ? 'auth.loginInviteSubtitle' : 'auth.loginSubtitle')}
      onSubmit={submit}
      footer={
        <>
          {t('auth.noAccount')}{' '}
          <Link to={withNext('/register', next)} className={linkClass}>
            {t('auth.register')}
          </Link>
        </>
      }
    >
      <Field
        label={t('auth.emailOrUsername')}
        name="email"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        autoFocus
        defaultValue={email}
        error={fieldErrors.email}
      />
      <Field
        label={t('auth.password')}
        name="password"
        type="password"
        autoComplete="current-password"
        error={fieldErrors.password}
      />
      {emailEnabled && (
        <Link to="/forgot-password" className={`${linkClass} -mt-2 self-start text-sm`}>
          {t('auth.forgotPassword')}
        </Link>
      )}
      <FormError message={generalError} />
      {suspended && <SuspensionNotice error={suspended} />}
      <button type="submit" className={primaryButton} disabled={login.isPending}>
        {login.isPending ? t('auth.loggingIn') : t('auth.login')}
      </button>
      <PasskeySignIn />
    </AuthForm>
  );
}

const fieldForErrorCode: Partial<Record<string, keyof RegisterInput>> = {
  EMAIL_TAKEN: 'email',
  USERNAME_TAKEN: 'username',
  INVALID_INVITE: 'inviteCode',
};

const registerFields: string[] = ['email', 'username', 'password', 'birthYear', 'inviteCode', 'acceptTerms'];

export function Register() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const next = useNext();
  const inviteValid = useInviteValid(next);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const status = useAuthStatus();
  const register = useMutation({
    mutationFn: (input: RegisterInput) => api<UserResponse>('/api/auth/register', { method: 'POST', body: input }),
    onSuccess: ({ user }) => {
      trackSignup(user.id);
      queryClient.setQueryData(meKey, user);
    },
    onError: (err) => {
      const field = err instanceof ApiError ? fieldForErrorCode[err.code] : undefined;
      if (err instanceof ApiError && err.fields) setFieldErrors(err.fields);
      else setFieldErrors(field ? { [field]: err.message } : {});
    },
  });

  const footer = (
    <>
      {t('auth.haveAccount')}{' '}
      <Link to={withNext('/login', next)} className={linkClass}>
        {t('auth.login')}
      </Link>
    </>
  );

  if (status.isPending) {
    return <p className="text-sm text-muted">{t('common.loading')}</p>;
  }
  if (status.isError) {
    return (
      <div className="flex flex-col items-start gap-3">
        <FormError message={status.error.message} />
        <button type="button" className={secondaryButton} onClick={() => status.refetch()}>
          {t('actions.retry')}
        </button>
      </div>
    );
  }

  const needsSetup = status.data.needsSetup;
  // With open registration the code field only shows when a link carried one in.
  const askCode = needsSetup || !status.data.registrationOpen || searchParams.has('code');

  function submit(form: HTMLFormElement) {
    register.reset();
    const { inviteCode, acceptTerms, birthYear, ...values } = formValues(form);
    const code = inviteCode?.trim();
    const year = birthYear?.trim();
    const parsed = registerSchema.safeParse({
      ...values,
      inviteCode: code || undefined,
      birthYear: year ? Number(year) : undefined,
      acceptTerms: acceptTerms === 'on',
    });
    const errors = parsed.success ? {} : issuesToFields(parsed.error.issues);
    // Optional in the API for older clients; the form always asks.
    if (!year) errors.birthYear = t('auth.birthYearRequired');
    if (!code && askCode) errors.inviteCode = needsSetup ? t('auth.setupCodeRequired') : t('auth.registrationCodeRequired');
    setFieldErrors(errors);
    if (parsed.success && Object.keys(errors).length === 0) register.mutate(parsed.data);
  }

  const err = register.error;
  const shownOnField =
    err instanceof ApiError &&
    (fieldForErrorCode[err.code] || Object.keys(err.fields ?? {}).some((key) => registerFields.includes(key)));
  const generalError = err && !shownOnField ? err.message : null;

  return (
    <AuthForm
      title={t('auth.register')}
      subtitle={t(inviteValid ? 'auth.registerInviteSubtitle' : 'auth.registerSubtitle')}
      onSubmit={submit}
      footer={footer}
    >
      {needsSetup && (
        <p className="text-sm text-muted">
          <Trans i18nKey="auth.setupHint" components={{ code: <code className="font-mono text-text" /> }} />
        </p>
      )}
      <Field label={t('auth.email')} name="email" type="email" autoComplete="email" autoFocus error={fieldErrors.email} />
      <Field
        label={t('auth.username')}
        name="username"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        error={fieldErrors.username}
      />
      <Field
        label={t('auth.password')}
        name="password"
        type="password"
        autoComplete="new-password"
        error={fieldErrors.password}
      />
      <Field
        label={t('auth.birthYear')}
        name="birthYear"
        type="number"
        inputMode="numeric"
        autoComplete="bday-year"
        min={1900}
        max={new Date().getFullYear()}
        className="w-28"
        hint={t('auth.birthYearHint')}
        error={fieldErrors.birthYear}
      />
      {askCode && (
        <Field
          label={needsSetup ? t('auth.setupCode') : t('auth.registrationCode')}
          name="inviteCode"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          defaultValue={searchParams.get('code') ?? ''}
          className="font-mono"
          error={fieldErrors.inviteCode}
        />
      )}
      <CheckboxField name="acceptTerms" label={<LegalConsent />} error={fieldErrors.acceptTerms} />
      <FormError message={generalError} />
      <button type="submit" className={primaryButton} disabled={register.isPending}>
        {register.isPending ? t('auth.creatingAccount') : t('auth.createAccount')}
      </button>
    </AuthForm>
  );
}

// Checkbox label with the legal documents, opened in a new tab so the form keeps its input.
export function LegalConsent() {
  return (
    <Trans
      i18nKey="legal.consent"
      components={{
        privacy: <a href="/privacy" target="_blank" rel="noopener" className={linkClass} />,
        terms: <a href="/terms" target="_blank" rel="noopener" className={linkClass} />,
        guidelines: <a href="/guidelines" target="_blank" rel="noopener" className={linkClass} />,
      }}
    />
  );
}
