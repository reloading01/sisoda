import {
  displayNameOf,
  type PublicUser,
  type UserProfile,
} from "@sisoda/shared";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ProfileActivities } from "../pages/activity";
import { hidesPersonal, useStreamerMode } from "../streamer";
import { useNavigate } from "react-router";
import { useOpenSettings } from "../pages/settings";
import { api, queryClient } from "../api";
import { useServers } from "../servers";
import { useOpenDm, useRelationships } from "../social";
import { Avatar, Dialog, FormError, Menu, primaryButton, ServerIcon, tabListKeyDown } from '../ui';
import { CloseIcon, MoreIcon } from '../icons';
import {
  bannerColorOf,
  ProfileBadges,
  ProfileHeader,
  ProfileInfo,
  profileOverlayButton,
  profileThemeStyle,
  useProfileContext,
} from "./userCard";
import { useUserMenu } from "./userMenu";
import { ProfileNotices } from "../pages/security";

export type ProfileTab = "friends" | "servers";
const tabs: ProfileTab[] = ["friends", "servers"];

const rowButton =
  "flex h-12 w-full min-w-0 items-center gap-3 rounded-lg px-2.5 text-left transition-colors duration-(--sis-duration-fast) hover:bg-hover";

const NOTE_MAX = 256;

// Saved when the field loses focus or the profile closes while it is being edited.
export function NoteField({
  userId,
  note,
  autoFocus,
}: {
  userId: string;
  note: string | null;
  autoFocus: boolean;
}) {
  const { t } = useTranslation("profiles");
  const id = useId();
  const [value, setValue] = useState(note ?? "");
  const pending = useRef({ value: note ?? "", saved: note ?? "" });
  pending.current.value = value;
  const save = useMutation({
    mutationFn: (next: string) =>
      api<{ note: string | null }>(`/api/users/${userId}/note`, {
        method: "PUT",
        body: { note: next },
      }),
    onSuccess: ({ note: saved }) =>
      queryClient.setQueriesData<UserProfile>(
        { queryKey: ["profile", userId] },
        (profile) => profile && { ...profile, note: saved },
      ),
  });
  const { mutate } = save;
  const saveIfChanged = () => {
    const { value: next, saved } = pending.current;
    if (next.trim() === saved) return;
    pending.current.saved = next.trim();
    mutate(next);
  };
  const saveOnUnmount = useRef(saveIfChanged);
  saveOnUnmount.current = saveIfChanged;
  useEffect(() => () => saveOnUnmount.current(), []);
  return (
    <section className="flex flex-col gap-0.5">
      <label htmlFor={id} className="text-xs font-semibold text-faint">
        {t("note")}
      </label>
      <textarea
        id={id}
        rows={2}
        maxLength={NOTE_MAX}
        autoFocus={autoFocus}
        value={value}
        placeholder={t("notePlaceholder")}
        onChange={(e) => setValue(e.target.value)}
        onBlur={saveIfChanged}
        className="w-full resize-none rounded-md border border-transparent bg-transparent px-1.5 py-1 text-sm text-text placeholder:text-faint hover:border-border focus:border-field-border focus:bg-field"
      />
      <FormError message={save.error?.message} />
    </section>
  );
}

export function FullProfileDialog({
  user: initialUser,
  serverId,
  initialTab = "friends",
  focusNote = false,
  onClose,
}: {
  user: PublicUser;
  serverId: string | undefined;
  initialTab?: ProfileTab;
  // Opened from "Add note": the note field takes focus.
  focusNote?: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { t: tp } = useTranslation("profiles");
  const navigate = useNavigate();
  const openSettings = useOpenSettings();
  const streamer = useStreamerMode();
  const [user, setUser] = useState(initialUser);
  const [tab, setTab] = useState<ProfileTab>(initialTab);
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
  const menu = useUserMenu(user, serverId, { onViewProfile: null });
  const openDm = useOpenDm();
  const tabId = (key: ProfileTab) => `profile-tab-${key}`;
  // On your own profile the tabs list all your friends and servers instead of the shared ones.
  const ownFriends = useRelationships()
    .data?.filter((r) => r.type === "FRIEND")
    .map((r) => r.user);
  const ownServers = useServers().data;
  const friends = self ? ownFriends : profile?.mutualFriends;
  const servers = self ? ownServers : profile?.mutualServers;

  return (
    <Dialog sheet title={name} onClose={onClose}>
      <div
        className="flex h-full flex-col overflow-y-auto sm:grid sm:grid-cols-[20rem_minmax(0,1fr)] sm:overflow-hidden"
        style={profileThemeStyle(profile?.theme ?? null)}
      >
        <div className="flex flex-col border-border sm:overflow-y-auto sm:border-r">
          <ProfileHeader
            user={shownUser}
            name={name}
            pronouns={profile?.pronouns}
            presence={member?.presence ?? relationship?.presence?.presence}
            bannerUrl={profile?.bannerUrl ?? null}
            bannerColor={bannerColorOf(profile)}
            customStatus={customStatus}
            actions={
              <>
                <Menu
                  label={tp("options", { name })}
                  items={menu.items()}
                  buttonClassName={profileOverlayButton}
                >
                  <MoreIcon />
                </Menu>
                <button
                  type="button"
                  className={profileOverlayButton}
                  aria-label={tp("close")}
                  title={tp("close")}
                  onClick={onClose}
                >
                  <CloseIcon />
                </button>
              </>
            }
          />
          <div className="flex flex-col gap-3 px-3 pt-4 pb-4">
            {self && (
              <button
                type="button"
                className={`${primaryButton} w-full`}
                onClick={() => {
                  onClose();
                  openSettings("profile");
                }}
              >
                {tp("editProfile")}
              </button>
            )}
            {!self && relationship?.type === "FRIEND" && (
              <button
                type="button"
                className={`${primaryButton} w-full`}
                disabled={openDm.isPending}
                onClick={() => openDm.mutate([user.id], { onSuccess: onClose })}
              >
                {t("friends.message")}
              </button>
            )}
            {profile && <ProfileNotices profile={profile} />}
            {profile && <ProfileBadges badges={profile.badges} />}
            <ProfileActivities activities={activities} />
            <ProfileInfo
              profile={profile}
              about={about}
              roles={roles}
              joinedAt={joinedAt}
            >
              {profile && !self && !hidesPersonal(streamer) && (
                <NoteField
                  key={user.id}
                  userId={user.id}
                  note={profile.note}
                  autoFocus={focusNote}
                />
              )}
            </ProfileInfo>
            <FormError
              message={context.profile.error?.message ?? openDm.error?.message}
            />
          </div>
        </div>
        <div className="flex min-h-0 flex-col border-t border-border sm:border-t-0">
          <div
            role="tablist"
            aria-label={name}
            onKeyDown={(e) => tabListKeyDown(e, tabs, tab, setTab, tabId)}
            className="flex h-14 shrink-0 items-center gap-1.5 border-b border-border px-4"
          >
            {tabs.map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                id={tabId(key)}
                aria-selected={tab === key}
                aria-controls="profile-panel"
                tabIndex={tab === key ? 0 : -1}
                onClick={() => setTab(key)}
                className={`flex h-8 items-center gap-1.5 rounded-lg px-3 text-sm font-medium whitespace-nowrap transition-colors duration-(--sis-duration-fast) ${
                  tab === key
                    ? "bg-text/12 text-text"
                    : "text-muted hover:bg-hover hover:text-text"
                }`}
              >
                {tp(self ? `ownTabs.${key}` : `tabs.${key}`)}
                <span className="text-xs text-muted tabular-nums">
                  {(key === "friends" ? friends : servers)?.length}
                </span>
              </button>
            ))}
          </div>
          <div
            id="profile-panel"
            role="tabpanel"
            aria-labelledby={tabId(tab)}
            className="min-h-0 flex-1 p-3 sm:overflow-y-auto"
          >
            {friends && tab === "friends" && (
              <ul className="flex flex-col">
                {friends.map((friend) => (
                  <li key={friend.id}>
                    <button
                      type="button"
                      className={rowButton}
                      onClick={() => setUser(friend)}
                    >
                      <Avatar user={friend} />
                      <span className="min-w-0 truncate font-medium">
                        {displayNameOf(friend)}
                      </span>
                    </button>
                  </li>
                ))}
                {friends.length === 0 && (
                  <li className="px-2 py-3 text-sm text-muted">
                    {tp(self ? "emptyOwnFriends" : "emptyFriends")}
                  </li>
                )}
              </ul>
            )}
            {servers && tab === "servers" && (
              <ul className="flex flex-col">
                {servers.map((server) => (
                  <li key={server.id}>
                    <button
                      type="button"
                      className={rowButton}
                      onClick={() => {
                        onClose();
                        navigate(`/app/servers/${server.id}`);
                      }}
                    >
                      <span className="text-muted">
                        <ServerIcon server={server} small />
                      </span>
                      <span className="min-w-0 truncate font-medium">
                        {server.name}
                      </span>
                    </button>
                  </li>
                ))}
                {servers.length === 0 && (
                  <li className="px-2 py-3 text-sm text-muted">
                    {tp(self ? "emptyOwnServers" : "emptyServers")}
                  </li>
                )}
              </ul>
            )}
          </div>
        </div>
      </div>
      {menu.dialogs}
    </Dialog>
  );
}
