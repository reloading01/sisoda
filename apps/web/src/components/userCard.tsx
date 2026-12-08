import {
  displayNameOf,
  updateProfileSchema,
  type Badge,
  type CustomStatus,
  type Presence,
  type ProfileLink,
  type ProfileTheme,
  type PublicUser,
  type Role,
  type UserProfile,
  type UserStatus,
} from "@sisoda/shared";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useMatch, useNavigate } from "react-router";
import { useCurrentUser } from "../api";
import { formatDate } from "../format";
import {
  activeCustomStatus,
  presenceOf,
  useProfile,
  useUpdateProfile,
} from "../profile";
import {
  byRoleRank,
  contrastRatio,
  displayName,
  mix,
  useMembers,
  useServer,
  useServers,
} from "../servers";
import { useOpenDm, useRelationshipActions, useRelationships } from "../social";
import { Avatar, BotBadge, Dialog, DialogActions, Field, groupCard, groupRow, issuesToFields, PresenceDot, primaryButton, secondaryButton, SelectField, ServerIcon, ServerTagBadge, FormError, Menu, tintOf, useCopy, type MenuItem } from '../ui';
import { BanIcon, ChevronIcon, ClockIcon, CloseIcon, CodeIcon, CrownIcon, IdIcon, PencilIcon, ShieldIcon, SmileIcon, SpeakerIcon, LinkIcon, MoreIcon, UserPlusIcon } from '../icons';
import { useVoice } from "../voice/connection";
import { useOpenSettings } from "../pages/settings";
import { FullProfileDialog, type ProfileTab } from "./fullProfile";
import { useUserMenu } from "./userMenu";
import { RoleDot } from "./roles";
import { ProfileNotices } from "../pages/security";
import { ProfileActivities } from "../pages/activity";
import { ProfileConnections } from "../pages/connections";
import { hidesPersonal, useStreamerMode } from "../streamer";
import { ProfileBirthday } from "../pages/rituals";
import { customDurations } from "../pages/profile";

const width = 300;

const badgeIcons: Record<Badge, ReactNode> = {
  STAFF: <ShieldIcon />,
  EARLY_MEMBER: <ClockIcon />,
  BOT_DEVELOPER: <CodeIcon />,
  SERVER_OWNER: <CrownIcon />,
  MODERATOR: <BanIcon />,
};

// Round buttons over a banner image or color, where the soft text fill of roundIconButton would vanish.
export const profileOverlayButton =
  "flex size-8 shrink-0 items-center justify-center rounded-full bg-sunken/70 text-text transition-colors duration-(--sis-duration-fast) hover:bg-sunken aria-expanded:bg-sunken disabled:opacity-60";

export function ProfileBanner({
  bannerUrl,
  color,
  seed,
}: {
  bannerUrl: string | null;
  color: string | null;
  // Without a banner color the strip takes the avatar's initials tint, toned down toward the surface.
  seed?: string;
}) {
  if (bannerUrl)
    return (
      <img
        src={bannerUrl}
        alt=""
        className="aspect-[5/2] max-h-40 w-full object-cover"
      />
    );
  return (
    <div
      aria-hidden
      className="h-24 w-full bg-raised"
      style={
        color
          ? { backgroundColor: color }
          : seed
            ? {
                backgroundColor: `color-mix(in oklab, ${tintOf(seed)} 55%, var(--sis-surface))`,
              }
            : undefined
      }
    />
  );
}

// Tints the card's surface with the profile theme, top to bottom, only as strongly as every text
// token on it keeps a 4.5:1 contrast in the current light or dark theme.
export function profileThemeStyle(
  theme: ProfileTheme | null,
): CSSProperties | undefined {
  if (!theme) return undefined;
  const css = getComputedStyle(document.documentElement);
  const [surface = "", ...texts] = ["surface", "text", "muted", "faint"].map(
    (name) => css.getPropertyValue(`--sis-${name}`).trim(),
  );
  if (![surface, ...texts].every((color) => /^#[0-9a-f]{6}$/i.test(color)))
    return undefined;
  for (let weight = 0.3; weight > 0.01; weight -= 0.02) {
    const [top, bottom] = [
      mix(surface, theme.primary, weight),
      mix(surface, theme.accent, weight),
    ];
    const readable = [top, bottom, mix(top, bottom, 0.5)].every((bg) =>
      texts.every((text) => contrastRatio(text, bg) >= 4.5),
    );
    if (readable)
      return { backgroundImage: `linear-gradient(${top}, ${bottom})` };
  }
  return undefined;
}

// The banner strip falls back to the theme's primary color when no banner color is chosen.
export const bannerColorOf = (
  profile:
    { bannerColor: string | null; theme: ProfileTheme | null } | undefined,
) => profile?.bannerColor ?? profile?.theme?.primary ?? null;

// Banner with the avatar overlapping its lower edge, then the names; shared by the card, the
// full profile and the profile settings preview.
export function ProfileHeader({
  user,
  name,
  pronouns,
  presence,
  bannerUrl,
  bannerColor,
  customStatus,
  actions,
  onAvatarClick,
}: {
  user: {
    username: string;
    avatarUrl: string | null;
    bot?: boolean;
    tag?: PublicUser["tag"];
  };
  name: string;
  pronouns: string | null | undefined;
  presence?: Presence | undefined;
  bannerUrl: string | null;
  bannerColor: string | null;
  customStatus?: CustomStatus | null | undefined;
  actions?: ReactNode;
  onAvatarClick?: () => void;
}) {
  const { t } = useTranslation("profiles");
  const streamerMode = useStreamerMode();
  const showUsername = name !== user.username && !hidesPersonal(streamerMode);
  const avatar = (
    <Avatar user={user} size="lg" presence={presence} ring="surface" />
  );
  return (
    <div className="flex flex-col">
      <div className="relative">
        <ProfileBanner
          bannerUrl={bannerUrl}
          color={bannerColor}
          seed={user.username}
        />
        {actions && (
          <div className="absolute top-2.5 right-2.5 flex gap-1.5">
            {actions}
          </div>
        )}
        <div className="absolute -bottom-11 left-3 flex rounded-full bg-surface p-1.5">
          {onAvatarClick ? (
            <button
              type="button"
              className="flex rounded-full"
              aria-label={t("viewFull")}
              title={t("viewFull")}
              onClick={onAvatarClick}
            >
              {avatar}
            </button>
          ) : (
            avatar
          )}
        </div>
        {customStatus && (
          <p className="absolute top-full right-3 left-28 mt-1.5 flex">
            <span className="line-clamp-2 rounded-xl rounded-tl-sm bg-raised px-2.5 py-1.5 text-xs leading-4 break-words">
              {customStatus.text}
            </span>
          </p>
        )}
      </div>
      <div className="flex flex-col gap-2 px-4 pt-14">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-xl leading-tight font-bold">
            <span className="truncate">{name}</span>
            {user.bot && <BotBadge />}
            <ServerTagBadge tag={user.tag ?? null} />
          </p>
          {(showUsername || pronouns) && (
            <p className="mt-0.5 flex min-w-0 gap-1.5 text-sm text-muted">
              {showUsername && (
                <span className="truncate">{user.username}</span>
              )}
              {showUsername && pronouns && <span aria-hidden>·</span>}
              {pronouns && (
                <span className="truncate" title={t("pronouns")}>
                  <span className="sr-only">{t("pronouns")}: </span>
                  {pronouns}
                </span>
              )}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

// With onShowAll the text is cut to a few lines, and a link to the rest appears when it overflows.
export function ProfileAbout({
  about,
  onShowAll,
}: {
  about: string;
  onShowAll?: () => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLParagraphElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    setCut(!!onShowAll && !!el && el.scrollHeight > el.clientHeight + 1);
  }, [about, onShowAll]);
  return (
    <section className="flex flex-col gap-0.5">
      <h3 className="text-xs font-semibold text-faint">
        {t("profileCard.about")}
      </h3>
      <p
        ref={ref}
        className={`text-sm break-words whitespace-pre-wrap ${onShowAll ? "line-clamp-5" : ""}`}
      >
        {about}
      </p>
      {cut && (
        <button
          type="button"
          className="self-start text-sm font-medium text-text hover:underline"
          onClick={onShowAll}
        >
          {t("profileCard.fullAbout")}
        </button>
      )}
    </section>
  );
}

export function ProfileLinks({ links }: { links: ProfileLink[] }) {
  const { t } = useTranslation("profiles");
  if (links.length === 0) return null;
  return (
    <section className="flex flex-col gap-0.5">
      <h3 className="text-xs font-semibold text-faint">{t("links")}</h3>
      <ul className="flex flex-col">
        {links.map((link, i) => (
          <li key={i}>
            <a
              href={link.url}
              target="_blank"
              rel="noopener noreferrer nofollow"
              className="flex h-7 min-w-0 items-center gap-2 rounded-sm text-sm hover:underline"
            >
              <span className="shrink-0 text-muted">
                <LinkIcon />
              </span>
              <span className="truncate font-medium">{link.label}</span>
              <span className="min-w-0 truncate text-xs text-faint">
                {new URL(link.url).hostname}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ProfileBadges({ badges }: { badges: Badge[] }) {
  const { t } = useTranslation("looks");
  if (badges.length === 0) return null;
  return (
    <ul aria-label={t("badges.title")} className="flex flex-wrap gap-1">
      {badges.map((badge) => (
        <li
          key={badge}
          className="flex h-6 items-center gap-1.5 rounded-md bg-text/7 px-1.5 text-xs text-muted"
        >
          <span aria-hidden className="text-faint [&_svg]:size-3.5">
            {badgeIcons[badge]}
          </span>
          {t(`badges.${badge}`)}
        </li>
      ))}
    </ul>
  );
}

function ProfileRoles({ roles }: { roles: Role[] }) {
  const { t } = useTranslation();
  if (roles.length === 0) return null;
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-xs font-semibold text-faint">
        {t("profileCard.roles")}
      </h3>
      <ul className="flex flex-wrap gap-1">
        {roles.map((role) => (
          <li
            key={role.id}
            className="flex h-6 items-center gap-1.5 rounded-md bg-text/7 px-1.5 text-xs"
          >
            <RoleDot color={role.color} />
            {role.name}
          </li>
        ))}
      </ul>
    </section>
  );
}

// About, links, roles and dates as one grouped card; `children` adds sections of its own (the note).
export function ProfileInfo({
  profile,
  about,
  roles,
  joinedAt,
  onShowAll,
  children,
}: {
  profile: UserProfile | undefined;
  about: string | null;
  roles: Role[];
  joinedAt?: string | undefined;
  onShowAll?: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const { t: tp } = useTranslation("profiles");
  return (
    <div className={`${groupCard} [&>*]:px-3 [&>*]:py-2.5`}>
      {about && <ProfileAbout about={about} onShowAll={onShowAll} />}
      {profile && <ProfileLinks links={profile.links} />}
      {profile && <ProfileConnections connections={profile.connections} />}
      <ProfileRoles roles={roles} />
      {profile && (
        <div className="flex flex-col gap-0.5 text-xs text-muted">
          <ProfileBirthday birthday={profile.birthday} />
          <p>
            {t("profileCard.memberSince", {
              date: formatDate(profile.createdAt),
            })}
          </p>
          {joinedAt && (
            <p>
              {t("profileCard.joinedServer", { date: formatDate(joinedAt) })}
            </p>
          )}
          {profile.friendSince && (
            <p>
              {tp("friendsSince", { date: formatDate(profile.friendSince) })}
            </p>
          )}
        </div>
      )}
      {children}
    </div>
  );
}

// What the card and the full profile know about a user in the current server, if any.
export function useProfileContext(
  user: PublicUser,
  serverId: string | undefined,
) {
  const member = useMembers(serverId ?? "", !!serverId).data?.find(
    (m) => m.user.id === user.id,
  );
  const profile = useProfile(user.id, serverId);
  const roles = useServer(serverId ?? "", !!serverId).data?.roles ?? [];
  const relationship = useRelationships().data?.find(
    (r) => r.user.id === user.id,
  );
  const me = useCurrentUser();
  const data = profile.data;
  const roleIds = member?.roleIds ?? data?.member?.roleIds ?? [];
  const self = user.id === me.id;
  const serverAvatar = member?.avatarUrl ?? data?.member?.avatarUrl ?? null;
  return {
    profile,
    member,
    relationship,
    self,
    roles: roles.filter((r) => roleIds.includes(r.id)).sort(byRoleRank),
    name: member
      ? displayName(member)
      : (data?.member?.nickname ??
        relationship?.nickname ??
        displayNameOf(data?.user ?? user)),
    // The server avatar stands in for the user's own one inside that server.
    shownUser: serverAvatar ? { ...user, avatarUrl: serverAvatar } : user,
    about: data?.member?.about ?? data?.about ?? null,
    joinedAt: member?.joinedAt ?? data?.member?.joinedAt,
    customStatus: activeCustomStatus(
      self
        ? me.customStatus
        : (member?.customStatus ?? relationship?.presence?.customStatus),
    ),
    activities:
      member?.activities ??
      relationship?.presence?.activities ??
      data?.activities ??
      [],
  };
}

// The "N mutual friends • M mutual servers" line; each half opens the full profile on its tab.
function MutualLine({
  profile,
  onOpen,
}: {
  profile: UserProfile;
  onOpen: (tab: ProfileTab) => void;
}) {
  const { t } = useTranslation("profiles");
  const friends = profile.mutualFriends.length;
  const servers = profile.mutualServers.length;
  if (friends === 0 && servers === 0)
    return <p className="text-xs text-muted">{t("noMutual")}</p>;
  const link =
    "flex items-center gap-1.5 rounded-sm hover:text-text hover:underline";
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted">
      {friends > 0 && (
        <button
          type="button"
          className={link}
          onClick={() => onOpen("friends")}
        >
          <span className="flex -space-x-1.5">
            {profile.mutualFriends.slice(0, 3).map((friend) => (
              <Avatar key={friend.id} user={friend} size="sm" />
            ))}
          </span>
          {t("mutualFriends", { count: friends })}
        </button>
      )}
      {friends > 0 && servers > 0 && <span aria-hidden>•</span>}
      {servers > 0 && (
        <button
          type="button"
          className={link}
          onClick={() => onOpen("servers")}
        >
          {t("mutualServers", { count: servers })}
        </button>
      )}
    </p>
  );
}

// Popout for a user (member list, chat author, mention pill, voice row). Portalled to the body
// so sidebars and video tiles can't clip or cover it.
export function UserCard({
  user,
  presence,
  anchor,
  onClose,
  side = "left",
}: {
  user: PublicUser;
  presence?: Presence | undefined;
  anchor: HTMLElement;
  onClose: () => void;
  // Where it opens when there is room: beside a member list it covers the chat, in the chat it opens past the name,
  // above the user panel it rises from the panel.
  side?: "left" | "right" | "up";
}) {
  const { t } = useTranslation();
  const { t: tp } = useTranslation("profiles");
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: -9999, top: -9999 });
  const serverId = useMatch("/app/servers/:serverId/*")?.params.serverId;
  const me = useCurrentUser();
  const context = useProfileContext(user, serverId);
  const {
    member,
    relationship,
    self,
    roles,
    name,
    joinedAt,
    customStatus,
    shownUser,
    about,
    activities,
  } = context;
  const profile = context.profile.data;
  // The full profile replaces the card; closing it closes both.
  const [full, setFull] = useState<ProfileTab | null>(null);
  const showFullProfile = useCallback(() => setFull("friends"), []);
  const menu = useUserMenu(user, serverId, { onViewProfile: showFullProfile });
  const openDm = useOpenDm();
  const { request, accept } = useRelationshipActions();
  const error = (openDm.error ?? request.error ?? accept.error)?.message;
  const type = relationship?.type;

  useLayoutEffect(() => {
    const rect = anchor.getBoundingClientRect();
    const height = ref.current?.offsetHeight ?? 160;
    if (side === "up") {
      setPosition({
        left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
        top: Math.max(8, rect.top - height - 8),
      });
      return;
    }
    const leftFits = rect.left - width - 8 >= 8;
    const rightFits = rect.right + 8 + width <= window.innerWidth - 8;
    const left = (side === "right" ? rightFits || !leftFits : !leftFits)
      ? Math.min(rect.right + 8, window.innerWidth - width - 8)
      : rect.left - width - 8;
    const top = Math.max(
      8,
      Math.min(rect.top, window.innerHeight - height - 8),
    );
    setPosition({ left: Math.max(8, left), top });
  }, [anchor, profile, side]);

  useEffect(() => {
    if (full) return;
    (ref.current?.querySelector<HTMLElement>("button") ?? ref.current)?.focus();
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node;
      if (!ref.current?.contains(target) && !anchor.contains(target)) onClose();
    }
    function onKeyDown(e: KeyboardEvent) {
      // A dialog opened from the card handles its own Esc.
      if (e.key !== "Escape" || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      onClose();
      anchor.focus();
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [anchor, onClose, full]);

  const friendAction =
    self ||
    user.bot ||
    type === "FRIEND" ||
    type === "BLOCKED" ? null : type === "INCOMING" ? (
      <button
        type="button"
        className={profileOverlayButton}
        aria-label={t("friends.accept")}
        title={t("friends.accept")}
        disabled={accept.isPending}
        onClick={() => accept.mutate(user.id)}
      >
        <UserPlusIcon />
      </button>
    ) : (
      <button
        type="button"
        className={profileOverlayButton}
        aria-label={t(
          type === "OUTGOING" ? "friends.requestSent" : "friends.addFriend",
        )}
        title={t(
          type === "OUTGOING" ? "friends.requestSent" : "friends.addFriend",
        )}
        disabled={type === "OUTGOING" || request.isPending}
        onClick={() => request.mutate(user.username)}
      >
        <UserPlusIcon />
      </button>
    );

  if (full)
    return (
      <FullProfileDialog
        user={user}
        serverId={serverId}
        initialTab={full}
        onClose={onClose}
      />
    );

  // Below sm the card is a sheet along the bottom edge over a dimmed page, not a popout beside the anchor.
  return createPortal(
    <>
      <div
        aria-hidden
        className="sis-backdrop-in fixed inset-0 z-40 bg-sunken/70 sm:hidden"
      />
      <div
        ref={ref}
        role="dialog"
        aria-label={user.username}
        tabIndex={-1}
        className="sis-pop-in fixed z-40 flex max-h-[calc(100dvh-1rem)] flex-col overflow-x-hidden overflow-y-auto rounded-xl border border-border bg-surface shadow-pop max-sm:inset-x-0! max-sm:top-auto! max-sm:bottom-0! max-sm:max-h-[85dvh] max-sm:w-auto! max-sm:rounded-b-none max-sm:border-x-0 max-sm:border-b-0 max-sm:pb-[env(safe-area-inset-bottom)]"
        style={{
          ...position,
          width,
          ...profileThemeStyle(profile?.theme ?? null),
        }}
        onBlur={(e) => {
          const next = e.relatedTarget as Node | null;
          if (next && !e.currentTarget.contains(next) && !anchor.contains(next))
            onClose();
        }}
      >
        <ProfileHeader
          user={shownUser}
          name={name}
          pronouns={profile?.pronouns}
          presence={
            presence ?? member?.presence ?? (self ? presenceOf(me.status) : undefined)
          }
          bannerUrl={profile?.bannerUrl ?? null}
          bannerColor={bannerColorOf(profile)}
          customStatus={customStatus}
          onAvatarClick={() => setFull("friends")}
          actions={
            <>
              {friendAction}
              <Menu
                label={tp("options", { name })}
                items={menu.items()}
                buttonClassName={profileOverlayButton}
              >
                <MoreIcon />
              </Menu>
            </>
          }
        />
        <div className="flex flex-col gap-2.5 px-3 pt-3 pb-3">
          {profile && <ProfileNotices profile={profile} />}
          {profile && <ProfileBadges badges={profile.badges} />}
          {self && <OwnVoiceCard onOpen={onClose} />}
          <ProfileActivities activities={activities} />
          <ProfileInfo
            profile={profile}
            about={about}
            roles={roles}
            joinedAt={joinedAt}
            onShowAll={showFullProfile}
          />
          {profile && !self && !profile.restricted && (
            <MutualLine profile={profile} onOpen={setFull} />
          )}
          {self && <OwnMenu onClose={onClose} />}
          {!self && type === "FRIEND" && (
            <button
              type="button"
              className="flex h-10 w-full items-center rounded-lg border border-field-border bg-field px-3 text-left text-sm text-faint transition-colors duration-(--sis-duration-fast) hover:border-muted hover:text-muted"
              disabled={openDm.isPending}
              onClick={() => openDm.mutate([user.id])}
            >
              <span className="truncate">{t("dm.placeholder", { name })}</span>
            </button>
          )}
          <FormError message={error} />
        </div>
        {menu.dialogs}
      </div>
    </>,
    document.body,
  );
}

// Your own card: where you are talking, if anywhere, with a way back into the room.
function OwnVoiceCard({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation("profiles");
  const navigate = useNavigate();
  const voice = useVoice();
  const server = useServers().data?.find((s) => s.id === voice.serverId);
  const channel = useServer(voice.serverId ?? "", !!voice.serverId).data?.channels.find(
    (c) => c.id === voice.channelId,
  );
  if (voice.status === "idle" || !voice.channelId) return null;
  const to = voice.serverId
    ? `/app/servers/${voice.serverId}/${voice.channelId}`
    : `/app/dm/${voice.channelId}`;
  return (
    <section className="flex flex-col gap-2.5 rounded-lg bg-raised p-3">
      <h3 className="text-xs font-semibold text-muted">{t("inVoice")}</h3>
      <div className="flex min-w-0 items-center gap-2.5">
        {server ? (
          <ServerIcon server={server} />
        ) : (
          <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-text/7 text-success">
            <SpeakerIcon />
          </span>
        )}
        <span className="min-w-0">
          <span className="flex min-w-0 items-center gap-1 text-sm font-semibold">
            <span className="shrink-0 text-success [&_svg]:size-4">
              <SpeakerIcon />
            </span>
            <span className="truncate">
              {channel?.name ?? voice.callName ?? ""}
            </span>
          </span>
          {server && (
            <span className="block truncate text-xs text-muted">
              {server.name}
            </span>
          )}
        </span>
      </div>
      <button
        type="button"
        className={`${secondaryButton} w-full`}
        onClick={() => {
          onOpen();
          navigate(to);
        }}
      >
        {t("openVoice")}
      </button>
    </section>
  );
}

export const userStatuses: UserStatus[] = ["ONLINE", "IDLE", "DND", "INVISIBLE"];

export function CustomStatusDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const update = useUpdateProfile();
  const current = activeCustomStatus(me.customStatus);
  const [error, setError] = useState<string | undefined>();

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const text = String(form.get("text") ?? "");
    const minutes = customDurations[Number(form.get("duration"))]?.minutes ?? null;
    const parsed = updateProfileSchema.safeParse({ customStatus: text.trim() ? { text, expiresInMinutes: minutes } : null });
    setError(parsed.success ? undefined : issuesToFields(parsed.error.issues).customStatus);
    if (parsed.success) update.mutate(parsed.data, { onSuccess: onClose });
  }

  return (
    <Dialog onClose={onClose} title={t("status.setCustom")}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        <Field
          label={t("profile.customStatus")}
          name="text"
          autoComplete="off"
          maxLength={128}
          placeholder={t("status.customPlaceholder")}
          defaultValue={current?.text ?? ""}
          autoFocus
          error={error}
        />
        <SelectField label={t("profile.duration")} name="duration" defaultValue="0">
          {customDurations.map((d, i) => (
            <option key={d.key} value={i}>
              {t(`durations.${d.key}`)}
            </option>
          ))}
        </SelectField>
        <FormError message={update.error?.message} />
        <DialogActions>
          {current && (
            <button
              type="button"
              className={`${secondaryButton} mr-auto`}
              disabled={update.isPending}
              onClick={() => update.mutate({ customStatus: null }, { onSuccess: onClose })}
            >
              {t("profile.clear")}
            </button>
          )}
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t("actions.cancel")}
          </button>
          <button type="submit" className={primaryButton} disabled={update.isPending}>
            {t("actions.save")}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function OwnMenu({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { t: tp } = useTranslation("profiles");
  const me = useCurrentUser();
  const openSettings = useOpenSettings();
  const update = useUpdateProfile();
  const clipboard = useCopy();
  const [customOpen, setCustomOpen] = useState(false);
  const customStatus = activeCustomStatus(me.customStatus);
  const row = `${groupRow} hover:bg-hover`;
  const statusItems: MenuItem[] = [
    ...userStatuses.map((status) => ({
      label: t(`status.${status}`),
      icon: <PresenceDot presence={presenceOf(status)} />,
      checked: me.status === status,
      onSelect: () => update.mutate({ status }),
    })),
    {
      label: customStatus ? t("status.editCustom") : t("status.setCustom"),
      icon: <SmileIcon />,
      separatorBefore: true,
      onSelect: () => setCustomOpen(true),
    },
    ...(customStatus
      ? [
          {
            label: t("status.clearCustom"),
            icon: <CloseIcon />,
            onSelect: () => update.mutate({ customStatus: null }),
          },
        ]
      : []),
  ];
  return (
    <>
      <div className={groupCard}>
        <button
          type="button"
          className={row}
          onClick={() => {
            onClose();
            openSettings("profile");
          }}
        >
          <span aria-hidden className="text-muted">
            <PencilIcon />
          </span>
          {t("status.editProfile")}
        </button>
        <Menu
          label={t("status.menu")}
          buttonClassName={`${row} aria-expanded:bg-hover`}
          items={statusItems}
        >
          <span aria-hidden className="flex size-[18px] items-center justify-center">
            <PresenceDot presence={presenceOf(me.status)} />
          </span>
          <span className="flex-1">{t(`status.${me.status}`)}</span>
          <span aria-hidden className="text-faint">
            <ChevronIcon open={false} />
          </span>
        </Menu>
        <button
          type="button"
          className={row}
          onClick={() => void clipboard.copy("id", me.id)}
        >
          <span aria-hidden className="text-muted">
            <IdIcon />
          </span>
          {clipboard.copied === "id" ? t("actions.copied") : tp("copyId")}
        </button>
      </div>
      <FormError message={update.error?.message ?? clipboard.error} />
      {customOpen && <CustomStatusDialog onClose={() => setCustomOpen(false)} />}
    </>
  );
}
