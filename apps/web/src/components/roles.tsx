import {
  ALL_PERMISSIONS,
  createRoleSchema,
  hasPermission,
  Permission,
  ROLE_COLOR_PRESETS,
  ROLE_ICON_MAX_BYTES,
  type PermissionName,
  type Role,
  type RoleResponse,
  type ServerDetail,
} from '@sisoda/shared';
import { closestCenter, DndContext, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors, type Announcements, type DragEndEvent } from '@dnd-kit/core';
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError, queryClient, useCurrentUser } from '../api';
import { byRoleRank, gradientText, readableColor, serverKeys, useHierarchy, useMembers } from '../servers';
import { ConfirmDialog, dangerOutlineButton, Field, FormError, groupCard, RoleIcon, SaveBar, secondaryButton, Switch } from '../ui';
import { GripIcon, PlusIcon } from '../icons';
import { Section, switchRow } from '../pages/settings';
import { issueMessage } from '../i18n';

export const permissionGroups: { key: 'general' | 'text' | 'voice' | 'moderation'; names: PermissionName[] }[] = [
  {
    key: 'general',
    names: [
      'VIEW_CHANNEL',
      'MANAGE_CHANNELS',
      'MANAGE_ROLES',
      'MANAGE_SERVER',
      'MANAGE_EMOJIS',
      'MANAGE_EVENTS',
      'MANAGE_WIKI',
      'MANAGE_WEBHOOKS',
      'VIEW_INSIGHTS',
      'CREATE_INVITE',
      'CHANGE_NICKNAME',
      'ADMINISTRATOR',
    ],
  },
  {
    key: 'text',
    names: ['SEND_MESSAGES', 'ADD_REACTIONS', 'ATTACH_FILES', 'MENTION_EVERYONE', 'CREATE_THREADS', 'SEND_TTS', 'MANAGE_MESSAGES'],
  },
  {
    key: 'voice',
    names: ['CONNECT', 'SPEAK', 'VIDEO', 'SET_VOICE_CHANNEL_STATUS', 'USE_ACTIVITIES', 'MUTE_MEMBERS', 'DEAFEN_MEMBERS', 'MOVE_MEMBERS'],
  },
  { key: 'moderation', names: ['KICK_MEMBERS', 'BAN_MEMBERS', 'MODERATE_MEMBERS', 'MANAGE_NICKNAMES', 'VIEW_AUDIT_LOG'] },
];


export function RoleDot({ color }: { color: string | null }) {
  return (
    <span
      aria-hidden
      className={`inline-block size-3 shrink-0 rounded-full ${color ? '' : 'border border-faint'}`}
      style={color ? { backgroundColor: color } : undefined}
    />
  );
}

function setRoles(serverId: string, update: (roles: Role[]) => Role[]) {
  queryClient.setQueryData<ServerDetail>(serverKeys.detail(serverId), (detail) => detail && { ...detail, roles: update(detail.roles) });
}

function RoleRow({
  role,
  selected,
  draggable,
  memberCount,
  onSelect,
}: {
  role: Role;
  selected: boolean;
  draggable: boolean;
  memberCount: number;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  const sortable = useSortable({ id: role.id, disabled: !draggable });
  return (
    <li
      ref={sortable.setNodeRef}
      style={{ transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition }}
      className={`flex h-9 items-center gap-1 rounded-md pointer-coarse:h-11 ${sortable.isDragging ? 'opacity-40' : ''} ${
        selected ? 'bg-accent-soft' : 'hover:bg-hover'
      }`}
    >
      {draggable ? (
        <button
          type="button"
          ref={sortable.setActivatorNodeRef}
          {...sortable.attributes}
          {...sortable.listeners}
          aria-label={t('roleSettings.move', { name: role.name })}
          title={t('channels.dragHint')}
          className="flex h-full w-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-sm text-faint hover:text-text pointer-coarse:w-9"
        >
          <GripIcon />
        </button>
      ) : (
        <span className="w-6 shrink-0 pointer-coarse:w-9" />
      )}
      <button
        type="button"
        aria-current={selected || undefined}
        onClick={onSelect}
        className="flex h-full min-w-0 flex-1 items-center gap-2 pr-2 text-left"
      >
        <RoleDot color={role.color} />
        <span className="min-w-0 flex-1 truncate">{role.isDefault ? t('roleSettings.everyone') : role.name}</span>
        {!role.isDefault && <span className="shrink-0 text-xs text-faint">{t('roleSettings.members', { count: memberCount })}</span>}
      </button>
    </li>
  );
}

function ToggleRow({
  label,
  hint,
  checked,
  disabled,
  title,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  title?: string | undefined;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className={switchRow} title={title}>
      <Switch label={label} description={hint} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </div>
  );
}

export function ColorPicker({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: string | null;
  disabled: boolean;
  onChange: (color: string | null) => void;
}) {
  const { t } = useTranslation();
  const swatch = 'flex size-7 items-center justify-center rounded-md border aria-pressed:outline-2 aria-pressed:outline-offset-1 aria-pressed:outline-text disabled:opacity-50';
  return (
    <fieldset className="flex flex-col gap-1.5" disabled={disabled}>
      <legend className="pb-1.5 text-sm font-medium text-muted">{label}</legend>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-pressed={value === null}
          aria-label={t('roleSettings.noColor')}
          title={t('roleSettings.noColor')}
          onClick={() => onChange(null)}
          className={`${swatch} border-faint text-faint`}
        >
          <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
            <path d="M5 19 19 5" />
          </svg>
        </button>
        {ROLE_COLOR_PRESETS.map((color) => (
          <button
            key={color}
            type="button"
            aria-pressed={value === color}
            aria-label={t('roleSettings.presetColor', { color })}
            title={color}
            onClick={() => onChange(color)}
            className={`${swatch} border-transparent`}
            style={{ backgroundColor: color }}
          />
        ))}
        <label className="flex h-7 items-center gap-2 text-sm text-muted">
          <input
            type="color"
            value={value ?? '#7d8894'}
            onChange={(e) => onChange(e.target.value)}
            className="h-7 w-10 cursor-pointer rounded-md border border-field-border bg-field p-0.5"
          />
          {t('roleSettings.customColor')}
        </label>
      </div>
    </fieldset>
  );
}

// An uploaded image wins over the emoji; both are shown next to members' names.
function RoleIconEditor({
  server,
  role,
  editable,
  emoji,
  onEmoji,
}: {
  server: ServerDetail;
  role: Role;
  editable: boolean;
  emoji: string;
  onEmoji: (emoji: string) => void;
}) {
  const { t } = useTranslation('serverAdmin');
  const [fileError, setFileError] = useState<string | null>(null);
  const done = ({ role: updated }: RoleResponse) => setRoles(server.id, (roles) => roles.map((r) => (r.id === updated.id ? updated : r)));
  const uploadIcon = useMutation({
    mutationFn: (file: File) => {
      const body = new FormData();
      body.append('icon', file);
      return api<RoleResponse>(`/api/servers/${server.id}/roles/${role.id}/icon`, { method: 'PUT', body });
    },
    onSuccess: done,
  });
  const removeIcon = useMutation({
    mutationFn: () => api<RoleResponse>(`/api/servers/${server.id}/roles/${role.id}/icon`, { method: 'DELETE' }),
    onSuccess: done,
  });
  return (
    <fieldset className="flex flex-col gap-2" disabled={!editable}>
      <legend className="pb-1.5 text-sm font-medium text-muted">{t('roleLooks.icon')}</legend>
      <div className="flex flex-wrap items-center gap-2">
        {role.iconUrl ? (
          <>
            <img src={role.iconUrl} alt="" className="size-7 rounded-sm bg-raised object-contain p-0.5" />
            <button type="button" className={secondaryButton} disabled={removeIcon.isPending} onClick={() => removeIcon.mutate()}>
              {t('roleLooks.removeImage')}
            </button>
          </>
        ) : (
          <>
            <input
              aria-label={t('roleLooks.emoji')}
              value={emoji}
              maxLength={16}
              onChange={(e) => onEmoji(e.target.value)}
              className="h-9 w-16 rounded-md border border-field-border bg-field px-2 text-center text-lg"
            />
            <label className={`${secondaryButton} cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-focus`}>
              {uploadIcon.isPending ? t('roleLooks.uploading') : t('roleLooks.uploadImage')}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  if (file.size > ROLE_ICON_MAX_BYTES) return setFileError(t('roleLooks.tooLarge'));
                  setFileError(null);
                  uploadIcon.mutate(file);
                }}
              />
            </label>
          </>
        )}
      </div>
      <p className="text-xs text-faint">{t('roleLooks.iconHint')}</p>
      <FormError message={fileError ?? uploadIcon.error?.message ?? removeIcon.error?.message} />
    </fieldset>
  );
}

function RoleEditor({ server, role, editable, onDeleted }: { server: ServerDetail; role: Role; editable: boolean; onDeleted: () => void }) {
  const { t } = useTranslation();
  const { t: tAdmin } = useTranslation('serverAdmin');
  const [name, setName] = useState(role.name);
  const [color, setColor] = useState(role.color);
  const [color2, setColor2] = useState(role.color2);
  const [iconEmoji, setIconEmoji] = useState(role.iconEmoji ?? '');
  const [hoist, setHoist] = useState(role.hoist);
  const [mentionable, setMentionable] = useState(role.mentionable);
  const [greeter, setGreeter] = useState(role.greeter);
  const [permissions, setPermissions] = useState(BigInt(role.permissions));
  const [nameError, setNameError] = useState<string | undefined>();
  const [saved, setSaved] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const viewerPermissions = BigInt(server.permissions);
  const dirty =
    permissions.toString() !== role.permissions ||
    (!role.isDefault &&
      (name !== role.name ||
        color !== role.color ||
        (color ? color2 : null) !== role.color2 ||
        (iconEmoji.trim() || null) !== role.iconEmoji ||
        hoist !== role.hoist ||
        mentionable !== role.mentionable ||
        greeter !== role.greeter));

  const save = useMutation({
    mutationFn: (body: Partial<Pick<Role, 'name' | 'color' | 'color2' | 'iconEmoji' | 'hoist' | 'mentionable' | 'greeter' | 'permissions'>>) =>
      api<RoleResponse>(`/api/servers/${server.id}/roles/${role.id}`, { method: 'PATCH', body }),
    onSuccess: ({ role: updated }) => {
      setRoles(server.id, (roles) => roles.map((r) => (r.id === updated.id ? updated : r)));
      setSaved(true);
    },
    onError: (err) => setNameError(err instanceof ApiError ? err.fields?.name : undefined),
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`/api/servers/${server.id}/roles/${role.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setRoles(server.id, (roles) => roles.filter((r) => r.id !== role.id));
      setDeleting(false);
      onDeleted();
    },
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    save.reset();
    setSaved(false);
    const body: Partial<Pick<Role, 'name' | 'color' | 'color2' | 'iconEmoji' | 'hoist' | 'mentionable' | 'greeter' | 'permissions'>> = {};
    if (!role.isDefault) {
      const parsed = createRoleSchema.shape.name.safeParse(name);
      setNameError(parsed.success ? undefined : issueMessage(parsed.error.issues[0]?.message));
      if (!parsed.success) return;
      if (parsed.data !== role.name) body.name = parsed.data;
      if (color !== role.color) body.color = color;
      if ((color ? color2 : null) !== role.color2) body.color2 = color ? color2 : null;
      if ((iconEmoji.trim() || null) !== role.iconEmoji) body.iconEmoji = iconEmoji.trim() || null;
      if (hoist !== role.hoist) body.hoist = hoist;
      if (mentionable !== role.mentionable) body.mentionable = mentionable;
      if (greeter !== role.greeter) body.greeter = greeter;
    }
    if (permissions.toString() !== role.permissions) body.permissions = permissions.toString();
    if (Object.keys(body).length === 0) return setSaved(true);
    save.mutate(body);
  }

  function toggle(bit: bigint, on: boolean) {
    setSaved(false);
    setPermissions((current) => (on ? current | bit : current & ~bit & ALL_PERMISSIONS));
  }

  return (
    <form noValidate onSubmit={submit} className="flex min-w-0 flex-col gap-4">
      <h3 className="flex items-center gap-2 font-semibold">
        <RoleDot color={role.isDefault ? null : color} />
        <span
          className="min-w-0 truncate"
          style={!role.isDefault && color && color2 ? gradientText([readableColor(color) ?? color, readableColor(color2) ?? color2]) : undefined}
        >
          {role.isDefault ? t('roleSettings.everyone') : role.name}
        </span>
        {!role.isDefault && <RoleIcon icon={{ name: role.name, iconUrl: role.iconUrl, iconEmoji: iconEmoji.trim() || null }} />}
        {editable && !role.isDefault && !role.botId && (
          <button
            type="button"
            className={`${dangerOutlineButton} ml-auto shrink-0`}
            onClick={() => {
              remove.reset();
              setDeleting(true);
            }}
          >
            {t('roleSettings.delete')}
          </button>
        )}
      </h3>
      {role.isDefault && <p className="-mt-2 text-sm text-muted">{t('roleSettings.everyoneHint')}</p>}
      {!editable && <p className="-mt-2 text-sm text-muted">{t('roleSettings.locked')}</p>}
      {role.botId && <p className="-mt-2 text-sm text-muted">{t('roles.botRole', { ns: 'developers' })}</p>}
      {!role.isDefault && (
        <>
          <Field
            label={t('roleSettings.name')}
            autoComplete="off"
            maxLength={64}
            value={name}
            disabled={!editable}
            onChange={(e) => {
              setSaved(false);
              setName(e.target.value);
            }}
            error={nameError}
          />
          <ColorPicker
            label={t('roleSettings.color')}
            value={color}
            disabled={!editable}
            onChange={(next) => {
              setSaved(false);
              setColor(next);
            }}
          />
          {color && (
            <div className={groupCard}>
              <ToggleRow
                label={tAdmin('roleLooks.gradient')}
                hint={tAdmin('roleLooks.gradientHint')}
                checked={color2 !== null}
                disabled={!editable}
                onChange={(on) => {
                  setSaved(false);
                  setColor2(on ? (ROLE_COLOR_PRESETS.find((c) => c !== color) ?? '#7d8894') : null);
                }}
              />
            </div>
          )}
          {color && color2 !== null && (
            <ColorPicker
              label={tAdmin('roleLooks.secondColor')}
              value={color2}
              disabled={!editable}
              onChange={(next) => {
                setSaved(false);
                setColor2(next ?? null);
              }}
            />
          )}
          <RoleIconEditor
            server={server}
            role={role}
            editable={editable}
            emoji={iconEmoji}
            onEmoji={(next) => {
              setSaved(false);
              setIconEmoji(next);
            }}
          />
          <div className={groupCard}>
            <ToggleRow
              label={t('roleSettings.hoist')}
              hint={t('roleSettings.hoistHint')}
              checked={hoist}
              disabled={!editable}
              onChange={(next) => {
                setSaved(false);
                setHoist(next);
              }}
            />
            <ToggleRow
              label={t('roleSettings.mentionable')}
              hint={t('roleSettings.mentionableHint')}
              checked={mentionable}
              disabled={!editable}
              onChange={(next) => {
                setSaved(false);
                setMentionable(next);
              }}
            />
            <ToggleRow
              label={t('roles.greeter', { ns: 'rituals' })}
              hint={t('roles.greeterHint', { ns: 'rituals' })}
              checked={greeter}
              disabled={!editable}
              onChange={(next) => {
                setSaved(false);
                setGreeter(next);
              }}
            />
          </div>
        </>
      )}
      <div className="flex flex-col gap-5 border-t border-border pt-5">
        <h4 className="font-semibold">{t('roleSettings.permissions')}</h4>
        {permissionGroups.map((group) => (
          <fieldset key={group.key} className="flex flex-col">
            <legend className="pb-2 text-xs font-semibold text-faint">{t(`permissions.groups.${group.key}`)}</legend>
            <div className={groupCard}>
              {group.names.map((name) => {
                const bit = Permission[name];
                const granted = hasPermission(viewerPermissions, bit);
                return (
                  <ToggleRow
                    key={name}
                    label={t(`permissions.${name}.label`)}
                    hint={t(`permissions.${name}.hint`)}
                    checked={hasPermission(permissions, bit)}
                    disabled={!editable || (!granted && !hasPermission(permissions, bit))}
                    title={editable && !granted ? t('roleSettings.missingBit') : undefined}
                    onChange={(on) => toggle(bit, on)}
                  />
                );
              })}
            </div>
          </fieldset>
        ))}
      </div>
      {editable && (
        <SaveBar
          dirty={dirty}
          saved={saved}
          pending={save.isPending}
          error={save.error && !nameError ? save.error.message : null}
          onReset={() => {
            save.reset();
            setNameError(undefined);
            setName(role.name);
            setColor(role.color);
            setColor2(role.color2);
            setIconEmoji(role.iconEmoji ?? '');
            setHoist(role.hoist);
            setMentionable(role.mentionable);
            setGreeter(role.greeter);
            setPermissions(BigInt(role.permissions));
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={t('roleSettings.delete')}
          message={t('roleSettings.deleteMessage', { name: role.name })}
          confirmLabel={t('actions.delete')}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate()}
          onClose={() => setDeleting(false)}
        />
      )}
    </form>
  );
}

export function RoleSettings({ server }: { server: ServerDetail }) {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const members = useMembers(server.id).data;
  const { outranksRole, myTop } = useHierarchy(server, me.id);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const ranked = server.roles.filter((r) => !r.isDefault).sort(byRoleRank);
  const everyone = server.roles.find((r) => r.isDefault);
  const selected = server.roles.find((r) => r.id === selectedId) ?? ranked[0] ?? everyone;

  const create = useMutation({
    mutationFn: () => api<RoleResponse>(`/api/servers/${server.id}/roles`, { method: 'POST', body: { name: t('roleSettings.newRole') } }),
    onSuccess: ({ role }) => {
      setRoles(server.id, (roles) => (roles.some((r) => r.id === role.id) ? roles : [...roles, role]));
      setSelectedId(role.id);
    },
  });
  const reorder = useMutation({
    mutationFn: ({ roleIds }: { roleIds: string[]; previous: Role[] }) =>
      api<void>(`/api/servers/${server.id}/roles/order`, { method: 'PUT', body: { roleIds } }),
    onError: (_err, { previous }) => {
      setRoles(server.id, () => previous);
      void queryClient.invalidateQueries({ queryKey: serverKeys.detail(server.id) });
    },
  });

  const nameOf = (id: string | number) => t('roleSettings.dndItem', { name: ranked.find((r) => r.id === id)?.name ?? '' });
  const announcements: Announcements = {
    onDragStart: ({ active }) => t('channels.dnd.start', { item: nameOf(active.id) }),
    onDragOver: ({ active, over }) => (over ? t('channels.dnd.over', { item: nameOf(active.id), target: nameOf(over.id) }) : undefined),
    onDragEnd: ({ active, over }) =>
      over ? t('channels.dnd.dropped', { item: nameOf(active.id) }) : t('channels.dnd.stayed', { item: nameOf(active.id) }),
    onDragCancel: ({ active }) => t('channels.dnd.cancelled', { item: nameOf(active.id) }),
  };

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    const ids = ranked.map((r) => r.id);
    const next = arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id)));
    const lowestFirst = [...next].reverse();
    const previous = server.roles;
    setRoles(server.id, (roles) =>
      roles.map((r) => (r.isDefault ? r : { ...r, position: lowestFirst.indexOf(r.id) + 1 })),
    );
    reorder.mutate({ roleIds: lowestFirst, previous });
  }

  return (
    <Section title={t('serverSettings.roles')} description={t('roleSettings.description')}>
      <div className="grid gap-6 @xl:grid-cols-[15rem_minmax(0,1fr)]">
        <div className="flex flex-col gap-2">
          <button type="button" className={`${secondaryButton} gap-1.5 self-start`} disabled={create.isPending} onClick={() => create.mutate()}>
            <PlusIcon />
            {t('roleSettings.create')}
          </button>
          <FormError message={create.error?.message ?? reorder.error?.message} />
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            accessibility={{ announcements, screenReaderInstructions: { draggable: t('channels.dnd.instructions') } }}
            onDragStart={() => reorder.reset()}
            onDragEnd={onDragEnd}
          >
            <SortableContext items={ranked.map((r) => r.id)} strategy={verticalListSortingStrategy}>
              <ul aria-label={t('serverSettings.roles')} className="flex flex-col gap-px">
                {ranked.map((role) => (
                  <RoleRow
                    key={role.id}
                    role={role}
                    selected={role.id === selected?.id}
                    draggable={role.position < myTop}
                    memberCount={members?.filter((m) => m.roleIds.includes(role.id)).length ?? 0}
                    onSelect={() => setSelectedId(role.id)}
                  />
                ))}
              </ul>
            </SortableContext>
          </DndContext>
          {everyone && (
            <ul className="border-t border-border pt-1">
              <RoleRowStatic selected={everyone.id === selected?.id} onSelect={() => setSelectedId(everyone.id)} />
            </ul>
          )}
        </div>
        <div className="min-w-0">
          {selected ? (
            <RoleEditor
              key={selected.id}
              server={server}
              role={selected}
              editable={selected.isDefault || outranksRole(selected)}
              onDeleted={() => setSelectedId(null)}
            />
          ) : (
            <p className="text-sm text-muted">{t('roleSettings.pick')}</p>
          )}
        </div>
      </div>
    </Section>
  );
}

function RoleRowStatic({ selected, onSelect }: { selected: boolean; onSelect: () => void }) {
  const { t } = useTranslation();
  return (
    <li className={`flex h-9 items-center rounded-md pointer-coarse:h-11 ${selected ? 'bg-accent-soft' : 'hover:bg-hover'}`}>
      <button type="button" aria-current={selected || undefined} onClick={onSelect} className="flex h-full min-w-0 flex-1 items-center gap-2 pr-2 pl-7 text-left pointer-coarse:pl-10">
        <RoleDot color={null} />
        <span className="truncate">{t('roleSettings.everyone')}</span>
      </button>
    </li>
  );
}
