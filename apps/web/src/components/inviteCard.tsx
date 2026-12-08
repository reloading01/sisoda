import { isTextChannelType } from "@sisoda/shared";
import type {
  InvitePreview,
  InvitePreviewResponse,
  ServerResponse,
} from "@sisoda/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router";
import { api, ApiError, queryClient } from "../api";
import { upsertServer } from "../servers";
import { FormError, PresenceDot, primaryButton, secondaryButton, ServerIcon } from '../ui';
import { HashIcon, SpeakerIcon } from '../icons';

const maxCards = 3;

function parseUrl(raw: string) {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

export function isOwnSiteUrl(raw: string) {
  return parseUrl(raw)?.origin === location.origin;
}

export function inviteCodeOf(raw: string) {
  const url = parseUrl(raw);
  return url?.origin === location.origin
    ? /^\/(?:invite|davet)\/([\w-]{1,64})\/?$/
        .exec(url.pathname)?.[1]
        ?.toLowerCase()
    : undefined;
}

// Invite links to this site, in order and without repeats; code is shown literally, so it's skipped.
function inviteCodes(content: string) {
  const text = content
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ");
  const codes: string[] = [];
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    const code = inviteCodeOf(match[0]);
    if (!code || codes.includes(code)) continue;
    codes.push(code);
    if (codes.length === maxCards) break;
  }
  return codes;
}

export function useInvitePreview(code: string | undefined) {
  return useQuery({
    queryKey: ["invite", code],
    queryFn: async () =>
      (
        await api<InvitePreviewResponse>(
          `/api/invites/${encodeURIComponent(code ?? "")}`,
        )
      ).invite,
    enabled: !!code,
    // Lookups are rate limited per IP; a channel full of the same links shouldn't refetch them.
    staleTime: 5 * 60_000,
  });
}

const isInvalidInvite = (error: Error | null) =>
  error instanceof ApiError && [400, 404].includes(error.status);

// Above the login and register forms of a signed-out visitor: the server being joined is the subject.
export function SignedOutInvite({ code }: { code: string }) {
  const { t } = useTranslation("messageView");
  const invite = useInvitePreview(code);
  const server = invite.data?.server;
  if (invite.isPending)
    return (
      <p className="text-center text-sm text-muted">{t("invite.loading")}</p>
    );
  if (isInvalidInvite(invite.error)) {
    return (
      <div
        role="status"
        className="flex flex-col items-center gap-1 rounded-lg border border-border bg-surface px-4 py-4 text-center"
      >
        <p className="font-semibold">{t("invite.invalidTitle")}</p>
        <p className="text-sm text-muted">{t("invite.invalid")}</p>
      </div>
    );
  }
  if (!server) return <FormError message={invite.error?.message} />;
  return (
    <section
      aria-label={t("invite.label", { name: server.name })}
      className="flex flex-col items-center gap-3 text-center"
    >
      <ServerIcon server={server} large />
      <div className="flex flex-col items-center gap-1">
        <p className="text-sm text-muted">{t("invite.waiting")}</p>
        <h2 className="text-2xl font-semibold break-words">{server.name}</h2>
        <p className="flex items-center gap-1.5 text-sm text-muted">
          <PresenceDot presence="ONLINE" />
          {t("invite.counts", {
            online: server.onlineCount,
            count: server.memberCount,
          })}
        </p>
      </div>
    </section>
  );
}

function InviteCard({ code }: { code: string }) {
  const { t } = useTranslation("messageView");
  const navigate = useNavigate();
  const invite = useInvitePreview(code);
  const accept = useMutation({
    mutationFn: () =>
      api<ServerResponse>(`/api/invites/${encodeURIComponent(code)}/accept`, {
        method: "POST",
      }),
    onSuccess: ({ server }) => {
      upsertServer(server);
      queryClient.setQueryData<InvitePreview>(
        ["invite", code],
        (data) => data && { ...data, alreadyMember: true },
      );
      const channel = queryClient.getQueryData<InvitePreview>([
        "invite",
        code,
      ])?.channel;
      navigate(`/app/servers/${server.id}${channel ? `/${channel.id}` : ""}`);
    },
  });
  const invalid = isInvalidInvite(invite.error);
  const server = invite.data?.server;
  const channel = invite.data?.channel;
  const textChannel = !!channel && isTextChannelType(channel.type);

  return (
    <section
      aria-label={
        server ? t("invite.label", { name: server.name }) : t("invite.title")
      }
      className="flex w-full max-w-md min-w-0 flex-col gap-2 overflow-hidden rounded-md border border-border bg-surface px-3 py-2"
    >
      {server?.bannerUrl && (
        <img
          src={server.bannerUrl}
          alt=""
          className="-mx-3 -mt-2 h-20 w-[calc(100%+1.5rem)] max-w-none object-cover"
        />
      )}
      {channel ? (
        <p className="flex min-w-0 items-center gap-1 text-xs font-semibold text-muted">
          <span className="shrink-0 text-faint [&_svg]:size-3.5">
            {textChannel ? <HashIcon /> : <SpeakerIcon />}
          </span>
          <span className="truncate">
            {t(
              textChannel
                ? "invite.textChannelTitle"
                : "invite.voiceChannelTitle",
              { name: channel.name },
            )}
          </span>
        </p>
      ) : (
        <p className="text-xs font-semibold text-faint">{t("invite.title")}</p>
      )}
      {invite.isPending && (
        <p className="text-sm text-muted">{t("invite.loading")}</p>
      )}
      {invalid && <p className="text-sm text-muted">{t("invite.invalid")}</p>}
      {invite.isError && !invalid && (
        <FormError message={invite.error.message} />
      )}
      {invite.data && server && (
        <div className="flex flex-wrap items-center gap-3">
          <ServerIcon server={server} />
          {/* The minimum width makes the button wrap below the name on narrow screens instead of squeezing it. */}
          <div className="min-w-40 flex-1">
            <p className="truncate font-semibold">{server.name}</p>
            <p className="flex items-center gap-1.5 text-xs whitespace-nowrap text-muted">
              <PresenceDot presence="ONLINE" />
              {t("invite.counts", {
                online: server.onlineCount,
                count: server.memberCount,
              })}
            </p>
            {server.description && (
              <p className="mt-1 line-clamp-2 text-sm text-muted">
                {server.description}
              </p>
            )}
          </div>
          {invite.data.alreadyMember ? (
            <span className="flex items-center gap-2">
              <span className="text-sm text-muted">{t("invite.joined")}</span>
              <Link
                to={`/app/servers/${server.id}${channel ? `/${channel.id}` : ""}`}
                className={secondaryButton}
              >
                {channel ? t("invite.goToChannel") : t("invite.goToServer")}
              </Link>
            </span>
          ) : (
            <button
              type="button"
              className={primaryButton}
              disabled={accept.isPending}
              onClick={() => accept.mutate()}
            >
              {t("invite.join")}
            </button>
          )}
        </div>
      )}
      <FormError message={accept.error?.message} />
    </section>
  );
}

export function InviteCards({ content }: { content: string }) {
  const codes = inviteCodes(content);
  if (codes.length === 0) return null;
  return (
    <div className="mt-1 flex flex-col items-start gap-1.5">
      {codes.map((code) => (
        <InviteCard key={code} code={code} />
      ))}
    </div>
  );
}
