import {
  CHANNEL_PERMISSIONS,
  hasPermission,
  Permission,
  type Category,
  type ChannelOverwrite,
  type OverwritesResponse,
  type PublicUser,
  type ServerDetail,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api, queryClient, useCurrentUser } from '../api';
import { byRoleRank, displayName, serverKeys, useHierarchy, useMembers } from '../servers';
import { Avatar, Dialog, FormError, ghostButton, groupCard, inputClass, SaveBar, Switch } from '../ui';
import { CloseIcon, PlusIcon } from '../icons';
import { permissionGroups, RoleDot } from './roles';
import { Section, switchRow } from '../pages/settings';

type OverwriteScope = { kind: 'channel'; id: string; category: Category | null } | { kind: 'category'; id: string };

const pathOf = (kind: OverwriteScope['kind'], id: string) =>
  `/api/${kind === 'channel' ? 'channels' : 'categories'}/${id}/overwrites`;

function useOverwrites(path: string | null) {
  return useQuery({
    queryKey: ['overwrites', path],
    queryFn: () => api<OverwritesResponse>(path!),
    enabled: path !== null,
  });
}

interface Bits {
  allow: bigint;
  deny: bigint;
}
// A removed draft deletes the saved overwrite on save.
type Draft = Bits & { removed?: boolean };

type TargetKey = `role:${string}` | `user:${string}`;
const keyOf = (o: ChannelOverwrite): TargetKey => (o.roleId ? `role:${o.roleId}` : `user:${o.userId ?? ''}`);
const parseKey = (key: TargetKey) => {
  const [kind, id = ''] = key.split(':') as ['role' | 'user', string];
  return { kind, id };
};
const bitsOf = (o: ChannelOverwrite | undefined): Bits => ({ allow: BigInt(o?.allow ?? 0), deny: BigInt(o?.deny ?? 0) });

const scopeGroups = permissionGroups
  .map((group) => ({ ...group, names: group.names.filter((name) => (Permission[name] & CHANNEL_PERMISSIONS) !== 0n) }))
  .filter((group) => group.names.length > 0);

type TriState = 'deny' | 'inherit' | 'allow';
const states: TriState[] = ['deny', 'inherit', 'allow'];

const stateOf = (bits: Bits, bit: bigint): TriState =>
  hasPermission(bits.allow, bit) ? 'allow' : hasPermission(bits.deny, bit) ? 'deny' : 'inherit';

function withState(bits: Bits, bit: bigint, state: TriState): Bits {
  return {
    allow: state === 'allow' ? bits.allow | bit : bits.allow & ~bit,
    deny: state === 'deny' ? bits.deny | bit : bits.deny & ~bit,
  };
}

function StateIcon({ state }: { state: TriState }) {
  const path = { deny: 'M6 6l12 12M18 6 6 18', inherit: 'M16 5 8 19', allow: 'm5 12.5 4.5 4.5L19 7' }[state];
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={path} />
    </svg>
  );
}

const stateTone: Record<TriState, string> = {
  deny: 'has-checked:bg-danger has-checked:text-accent-fg',
  inherit: 'has-checked:bg-hover has-checked:text-text',
  allow: 'has-checked:bg-success has-checked:text-accent-fg',
};

function TriStateRow({
  label,
  hint,
  inherited,
  value,
  disabledReason,
  onChange,
}: {
  label: string;
  hint: string;
  inherited: string | null;
  value: TriState;
  disabledReason: string | null;
  onChange: (value: TriState) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const disabled = disabledReason !== null;
  return (
    <div
      role="radiogroup"
      aria-labelledby={`${id}-label`}
      aria-describedby={`${id}-hint`}
      title={disabledReason ?? undefined}
      className="flex items-start gap-3 px-4 py-3"
    >
      <div className="min-w-0 flex-1">
        <p id={`${id}-label`} className="text-sm font-medium">
          {label}
        </p>
        <div id={`${id}-hint`}>
          <p className="text-xs text-faint">{hint}</p>
          {inherited && <p className="pt-0.5 text-xs text-faint">{inherited}</p>}
        </div>
      </div>
      <div className={`flex shrink-0 overflow-hidden rounded-md border border-border bg-canvas ${disabled ? 'opacity-50' : ''}`}>
        {states.map((state) => (
          <label
            key={state}
            title={disabledReason ?? t(`overwrites.${state}`)}
            className={`flex size-8 cursor-pointer items-center justify-center text-faint not-has-checked:hover:bg-hover not-has-checked:hover:text-text has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-focus has-disabled:cursor-not-allowed has-disabled:hover:bg-transparent pointer-coarse:size-10 ${stateTone[state]} ${
              state !== 'allow' ? 'border-r border-border' : ''
            }`}
          >
            <input type="radio" name={id} className="sr-only" checked={value === state} disabled={disabled} onChange={() => onChange(state)} />
            <span className="sr-only">{t(`overwrites.${state}`)}</span>
            <StateIcon state={state} />
          </label>
        ))}
      </div>
    </div>
  );
}

interface TargetOption {
  key: TargetKey;
  label: string;
  detail?: string | undefined;
  user?: PublicUser | undefined;
  color?: string | null;
  lockedReason: string | null;
}

function TargetIcon({ option }: { option: Pick<TargetOption, 'user' | 'color'> }) {
  return option.user ? <Avatar user={option.user} size="sm" /> : <RoleDot color={option.color ?? null} />;
}

function AddTargetDialog({ options, onPick, onClose }: { options: TargetOption[]; onPick: (key: TargetKey) => void; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState('');
  const q = query.trim().toLocaleLowerCase(i18n.language);
  const matches = options.filter((o) => !q || `${o.label} ${o.detail ?? ''}`.toLocaleLowerCase(i18n.language).includes(q));
  const groups = [
    { label: t('overwrites.rolesGroup'), items: matches.filter((o) => o.key.startsWith('role:')) },
    { label: t('overwrites.membersGroup'), items: matches.filter((o) => o.key.startsWith('user:')).slice(0, 50) },
  ].filter((g) => g.items.length > 0);
  return (
    <Dialog onClose={onClose} title={t('overwrites.add')}>
      <input
        type="search"
        autoFocus
        aria-label={t('overwrites.search')}
        placeholder={t('overwrites.search')}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        className={inputClass}
      />
      <div className="-mx-2 max-h-[50dvh] overflow-y-auto">
        {groups.length === 0 && <p className="px-2 py-3 text-sm text-muted">{t('overwrites.noResults')}</p>}
        {groups.map((group) => (
          <div key={group.label} role="group" aria-label={group.label} className="pb-2">
            <p aria-hidden className="px-2 pt-1 pb-1 text-xs font-semibold text-faint">
              {group.label}
            </p>
            {group.items.map((option) => (
              <button
                key={option.key}
                type="button"
                disabled={option.lockedReason !== null}
                title={option.lockedReason ?? undefined}
                onClick={() => onPick(option.key)}
                className="flex h-9 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent pointer-coarse:h-11"
              >
                <TargetIcon option={option} />
                <span className="min-w-0 truncate">{option.label}</span>
                {option.detail && <span className="min-w-0 truncate text-sm text-faint">{option.detail}</span>}
              </button>
            ))}
          </div>
        ))}
      </div>
    </Dialog>
  );
}

export function PermissionSettings({ server, scope }: { server: ServerDetail; scope: OverwriteScope }) {
  const { t, i18n } = useTranslation();
  const me = useCurrentUser();
  const members = useMembers(server.id).data;
  const { outranksRole, outranksMember } = useHierarchy(server, me.id);
  const [drafts, setDrafts] = useState<Partial<Record<TargetKey, Draft>>>({});
  const [selected, setSelected] = useState<TargetKey | null>(null);
  const [picking, setPicking] = useState<'rule' | 'access' | null>(null);
  const [filter, setFilter] = useState('');
  const query = filter.trim().toLocaleLowerCase('tr-TR');
  const shownGroups = scopeGroups
    .map((group) => ({
      ...group,
      names: group.names.filter((name) =>
        `${t(`permissions.${name}.label`)} ${t(`permissions.${name}.hint`)}`.toLocaleLowerCase('tr-TR').includes(query),
      ),
    }))
    .filter((group) => group.names.length > 0);

  const path = pathOf(scope.kind, scope.id);
  const category = scope.kind === 'channel' ? scope.category : null;
  const own = useOverwrites(path);
  const parent = useOverwrites(category ? pathOf('category', category.id) : null);

  const save = useMutation({
    mutationFn: (changes: { key: TargetKey; bits: Bits; savedId: string | undefined }[]) =>
      Promise.all(
        changes.map(({ key, bits, savedId }) => {
          if (bits.allow === 0n && bits.deny === 0n) {
            return savedId ? api<void>(`${path}/${savedId}`, { method: 'DELETE' }) : null;
          }
          const { kind, id } = parseKey(key);
          return api<unknown>(path, {
            method: 'PUT',
            body: { ...(kind === 'role' ? { roleId: id } : { userId: id }), allow: bits.allow.toString(), deny: bits.deny.toString() },
          });
        }),
      ),
    onSuccess: () => {
      setDrafts({});
      setSelected(null);
    },
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['overwrites', path] }),
        queryClient.invalidateQueries({ queryKey: serverKeys.detail(server.id) }),
      ]),
  });

  const everyone = server.roles.find((r) => r.isDefault);
  if (own.isPending || !everyone) return <p className="text-sm text-muted">{t('common.loading')}</p>;
  if (own.isError) return <FormError message={own.error.message} />;

  const viewerPermissions = BigInt(own.data.permissions);
  const everyoneKey: TargetKey = `role:${everyone.id}`;
  const saved = new Map(own.data.overwrites.map((o) => [keyOf(o), o]));
  const inheritedFrom = new Map((parent.data?.overwrites ?? []).map((o) => [keyOf(o), bitsOf(o)]));
  const rolesById = new Map(server.roles.map((r) => [r.id, r]));
  const membersById = new Map((members ?? []).map((m) => [m.user.id, m]));

  const current = (key: TargetKey): Bits => drafts[key] ?? bitsOf(saved.get(key));
  const isDirty = (key: TargetKey) => {
    const draft = drafts[key];
    if (!draft) return false;
    if (draft.removed) return saved.has(key);
    const before = bitsOf(saved.get(key));
    return draft.allow !== before.allow || draft.deny !== before.deny;
  };
  const listed = new Set<TargetKey>([everyoneKey, ...saved.keys(), ...(Object.keys(drafts) as TargetKey[])]);
  const keys = [...listed].filter((key) => !drafts[key]?.removed);
  const dirty = (Object.keys(drafts) as TargetKey[]).filter(isDirty);

  function option(key: TargetKey): TargetOption {
    const { kind, id } = parseKey(key);
    if (kind === 'role') {
      const role = rolesById.get(id);
      return {
        key,
        label: role?.isDefault ? t('roleSettings.everyone') : (role?.name ?? t('audit.someone')),
        color: role?.isDefault ? null : (role?.color ?? null),
        lockedReason: role && (role.isDefault || outranksRole(role)) ? null : t('overwrites.lockedTarget'),
      };
    }
    const member = membersById.get(id);
    return {
      key,
      label: member ? displayName(member) : t('audit.someone'),
      detail: member && displayName(member) !== member.user.username ? member.user.username : undefined,
      user: member?.user,
      lockedReason: member && outranksMember(member) ? null : t('overwrites.lockedTarget'),
    };
  }

  const rank = (key: TargetKey) => {
    const { kind, id } = parseKey(key);
    return kind === 'role' ? -(rolesById.get(id)?.position ?? 0) : 0;
  };
  const ordered = keys
    .map(option)
    .sort((a, b) => {
      const kindOrder = Number(a.key.startsWith('user:')) - Number(b.key.startsWith('user:'));
      return kindOrder || rank(a.key) - rank(b.key) || a.label.localeCompare(b.label, i18n.language);
    });
  const active = ordered.find((o) => o.key === selected) ?? ordered[0];

  const addable = [
    ...server.roles
      .filter((r) => !r.isDefault)
      .sort(byRoleRank)
      .map((r) => option(`role:${r.id}`)),
    ...(members ?? [])
      .map((m) => option(`user:${m.user.id}`))
      .sort((a, b) => a.label.localeCompare(b.label, i18n.language)),
  ];

  function update(key: TargetKey, bits: Bits) {
    setDrafts((d) => ({ ...d, [key]: bits }));
  }

  function setBit(key: TargetKey, bit: bigint, state: TriState) {
    update(key, withState(current(key), bit, state));
  }

  function pick(key: TargetKey) {
    const bits = drafts[key]?.removed ? { allow: 0n, deny: 0n } : current(key);
    update(key, picking === 'access' ? withState(bits, Permission.VIEW_CHANNEL, 'allow') : bits);
    if (picking === 'rule') setSelected(key);
    setPicking(null);
  }

  function removeTarget(key: TargetKey) {
    setDrafts(({ [key]: _dropped, ...rest }) => (saved.has(key) ? { ...rest, [key]: { allow: 0n, deny: 0n, removed: true } } : rest));
    setSelected(null);
  }

  const canView = hasPermission(viewerPermissions, Permission.VIEW_CHANNEL);
  const missingBit = t('roleSettings.missingBit');
  const isPrivate = hasPermission(current(everyoneKey).deny, Permission.VIEW_CHANNEL);
  const parentPrivate = hasPermission(inheritedFrom.get(everyoneKey)?.deny ?? 0n, Permission.VIEW_CHANNEL);
  const access = ordered.filter((o) => o.key !== everyoneKey && hasPermission(current(o.key).allow, Permission.VIEW_CHANNEL));
  const isChannel = scope.kind === 'channel';

  return (
    <Section title={t('channelSettings.permissions')} description={t(isChannel ? 'overwrites.channelDescription' : 'overwrites.categoryDescription')}>
      {category && (
        <p className="rounded-lg bg-raised px-4 py-3 text-sm text-muted">
          {t('overwrites.inheritsNote', { category: category.name })}
          {hasPermission(server.permissions, Permission.MANAGE_CHANNELS) && (
            <>
              {' '}
              <Link to={`/app/servers/${server.id}/categories/${category.id}/settings/permissions`} className="text-text underline underline-offset-2">
                {t('overwrites.categoryLink')}
              </Link>
            </>
          )}
        </p>
      )}

      <div className={groupCard}>
        <div className={switchRow}>
          <Switch
            label={t(isChannel ? 'overwrites.privateChannel' : 'overwrites.privateCategory')}
            description={
              <>
                <p>{t(isChannel ? 'overwrites.privateChannelHint' : 'overwrites.privateCategoryHint')}</p>
                {!isPrivate && parentPrivate && <p className="pt-1">{t('overwrites.privateFromCategory')}</p>}
              </>
            }
            checked={isPrivate}
            disabled={!canView}
            title={canView ? undefined : missingBit}
            onChange={(e) => setBit(everyoneKey, Permission.VIEW_CHANNEL, e.target.checked ? 'deny' : 'inherit')}
          />
        </div>
        {isPrivate && (
          <div className="flex flex-col gap-2 px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-muted">{t('overwrites.access')}</h3>
              <button type="button" className={ghostButton} disabled={!canView} onClick={() => setPicking('access')}>
                <PlusIcon />
                <span className="pl-1">{t('overwrites.add')}</span>
              </button>
            </div>
            {access.length === 0 ? (
              <p className="text-sm text-faint">{t('overwrites.accessEmpty')}</p>
            ) : (
              <ul aria-label={t('overwrites.access')} className="flex flex-wrap gap-1.5">
                {access.map((o) => (
                  <li key={o.key} className="flex h-8 items-center gap-1.5 rounded-md border border-border bg-canvas pr-1 pl-2 text-sm">
                    <TargetIcon option={o} />
                    <span className="max-w-40 truncate">{o.label}</span>
                    <button
                      type="button"
                      aria-label={t('overwrites.removeAccess', { name: o.label })}
                      title={o.lockedReason ?? t('overwrites.removeAccess', { name: o.label })}
                      disabled={o.lockedReason !== null || !canView}
                      onClick={() => setBit(o.key, Permission.VIEW_CHANNEL, 'inherit')}
                      className="flex size-6 items-center justify-center rounded-sm text-faint hover:bg-hover hover:text-text disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:size-8"
                    >
                      <CloseIcon />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-3">
        <h3 className="font-semibold">{t('overwrites.advanced')}</h3>
        <div className="grid gap-4 @xl:grid-cols-[13rem_minmax(0,1fr)] @xl:gap-6">
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex h-8 items-center justify-between gap-2">
              <p className="text-xs font-semibold text-faint">{t('overwrites.targets')}</p>
              <button
                type="button"
                aria-label={t('overwrites.add')}
                title={t('overwrites.add')}
                onClick={() => setPicking('rule')}
                className="flex size-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-text pointer-coarse:size-9"
              >
                <PlusIcon />
              </button>
            </div>
            <ul aria-label={t('overwrites.targets')} className="flex flex-wrap gap-1 @xl:flex-col @xl:flex-nowrap">
              {ordered.map((o) => (
                <li key={o.key} className="min-w-0">
                  <button
                    type="button"
                    aria-current={o.key === active?.key || undefined}
                    onClick={() => setSelected(o.key)}
                    className="flex h-8 w-full min-w-0 items-center gap-2 rounded-md border border-border px-2 text-left text-sm text-muted hover:bg-hover hover:text-text aria-current:border-transparent aria-current:bg-accent-soft aria-current:text-text @xl:border-transparent pointer-coarse:h-10"
                  >
                    <TargetIcon option={o} />
                    <span className="min-w-0 truncate">{o.label}</span>
                    {isDirty(o.key) && <span aria-hidden className="ml-auto size-1.5 shrink-0 rounded-full bg-accent" />}
                  </button>
                </li>
              ))}
            </ul>
          </div>
          {active && (
            <div className="flex min-w-0 flex-col">
              <div className="flex min-h-8 items-center justify-between gap-2">
                <h4 className="flex min-w-0 items-center gap-2 font-semibold">
                  <TargetIcon option={active} />
                  <span className="truncate">{active.label}</span>
                </h4>
                {active.key !== everyoneKey && (
                  <RemoveRule
                    bits={bitsOf(saved.get(active.key))}
                    viewerPermissions={viewerPermissions}
                    lockedReason={active.lockedReason}
                    onRemove={() => removeTarget(active.key)}
                  />
                )}
              </div>
              <input
                type="search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={t('overwrites.searchPermissions')}
                aria-label={t('overwrites.searchPermissions')}
                className={`${inputClass} mt-3`}
              />
              {shownGroups.length === 0 && <p className="pt-3 text-sm text-muted">{t('overwrites.noResults')}</p>}
              {shownGroups.map((group) => (
                <fieldset key={group.key} className="mt-4">
                  <legend className="pb-2 text-xs font-semibold text-faint">{t(`permissions.groups.${group.key}`)}</legend>
                  <div className={groupCard}>
                    {group.names.map((permission) => {
                      const bit = Permission[permission];
                      const value = stateOf(current(active.key), bit);
                      const fromParent = category && value === 'inherit' ? stateOf(inheritedFrom.get(active.key) ?? { allow: 0n, deny: 0n }, bit) : 'inherit';
                      return (
                        <TriStateRow
                          key={permission}
                          label={t(`permissions.${permission}.label`)}
                          hint={t(`permissions.${permission}.hint`)}
                          inherited={fromParent === 'inherit' ? null : t(`overwrites.fromCategory.${fromParent}`)}
                          value={value}
                          disabledReason={active.lockedReason ?? (hasPermission(viewerPermissions, bit) ? null : missingBit)}
                          onChange={(state) => setBit(active.key, bit, state)}
                        />
                      );
                    })}
                  </div>
                </fieldset>
              ))}
            </div>
          )}
        </div>
      </div>

      <SaveBar
        dirty={dirty.length > 0}
        saved={false}
        pending={save.isPending}
        error={save.error?.message}
        onReset={() => {
          save.reset();
          setDrafts({});
        }}
        onSave={() => save.mutate(dirty.map((key) => ({ key, bits: current(key), savedId: saved.get(key)?.id })))}
      />

      {picking && (
        <AddTargetDialog
          options={picking === 'rule' ? addable.filter((o) => !keys.includes(o.key)) : addable.filter((o) => !access.some((a) => a.key === o.key))}
          onPick={pick}
          onClose={() => setPicking(null)}
        />
      )}
    </Section>
  );
}

function RemoveRule({ bits, viewerPermissions, lockedReason, onRemove }: { bits: Bits; viewerPermissions: bigint; lockedReason: string | null; onRemove: () => void }) {
  const { t } = useTranslation();
  // Deleting a rule changes every bit it sets, so the viewer must hold all of them.
  const reason = lockedReason ?? (((bits.allow | bits.deny) & ~viewerPermissions) !== 0n ? t('overwrites.removeLocked') : null);
  return (
    <button type="button" className={ghostButton} disabled={reason !== null} title={reason ?? undefined} onClick={onRemove}>
      {t('overwrites.remove')}
    </button>
  );
}
