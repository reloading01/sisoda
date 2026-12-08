import type {
  Connection,
  ConnectionProvider,
  ConnectionsResponse,
  ConnectionStartResponse,
} from "@sisoda/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router";
import { api, queryClient } from "../api";
import { ConfirmDialog, FormError, ghostButton, groupCard, inputClass, primaryButton, secondaryButton, Switch } from '../ui';
import { LinkIcon } from '../icons';
import { Section, SettingsLink, type SettingsState } from "./settings";
import { hidesPersonal, useStreamerMode } from "../streamer";

const connectionsKey = ["connections"];

export function ProfileConnections({
  connections,
}: {
  connections: Connection[];
}) {
  const { t } = useTranslation("looks");
  const hidden = hidesPersonal(useStreamerMode());
  if (connections.length === 0 || hidden) return null;
  return (
    <section className="flex flex-col gap-0.5">
      <h3 className="text-xs font-semibold text-faint">
        {t("connections.section")}
      </h3>
      <ul className="flex flex-col">
        {connections.map((connection) => {
          const body = (
            <>
              <span className="w-16 shrink-0 text-xs text-faint">
                {t(`connections.providers.${connection.provider}`)}
              </span>
              <span className="truncate font-medium">{connection.name}</span>
            </>
          );
          return (
            <li key={connection.provider}>
              {connection.url ? (
                <a
                  href={connection.url}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="flex h-7 min-w-0 items-center gap-2 text-sm hover:underline"
                >
                  {body}
                </a>
              ) : (
                <span className="flex h-7 min-w-0 items-center gap-2 text-sm">
                  {body}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function useConnections() {
  return useQuery({
    queryKey: connectionsKey,
    queryFn: () => api<ConnectionsResponse>("/api/connections"),
  });
}

function ConnectionRow({ connection }: { connection: Connection }) {
  const { t } = useTranslation("looks");
  const provider = t(`connections.providers.${connection.provider}`);
  const [removing, setRemoving] = useState(false);
  type Change = Partial<Pick<Connection, "visible" | "showActivity">>;
  // Shown from the click on: the mutation's own pending state lands a render late and the switch would flip back.
  const [draft, setDraft] = useState<Change>({});
  const update = useMutation({
    mutationFn: (change: Change) =>
      api<{ connection: Connection }>(
        `/api/connections/${connection.provider.toLowerCase()}`,
        { method: "PATCH", body: change },
      ),
    onSuccess: ({ connection: next }) =>
      queryClient.setQueryData<ConnectionsResponse>(
        connectionsKey,
        (data) =>
          data && {
            ...data,
            connections: data.connections.map((c) =>
              c.provider === next.provider ? next : c,
            ),
          },
      ),
    onSettled: () => setDraft({}),
  });
  const change = (value: Change) => {
    setDraft((d) => ({ ...d, ...value }));
    update.mutate(value);
  };
  const remove = useMutation({
    mutationFn: () =>
      api<void>(`/api/connections/${connection.provider.toLowerCase()}`, {
        method: "DELETE",
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: connectionsKey });
      setRemoving(false);
    },
  });
  return (
    <li className="flex flex-col gap-3 py-3.5">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs text-faint">{provider}</p>
          <p className="truncate font-semibold">{connection.name}</p>
        </div>
        <button
          type="button"
          className={secondaryButton}
          aria-label={`${provider}: ${t("connections.remove")}`}
          onClick={() => setRemoving(true)}
        >
          {t("connections.remove")}
        </button>
      </div>
      <Switch
        label={t("connections.visible")}
        checked={draft.visible ?? connection.visible}
        onChange={(e) => change({ visible: e.target.checked })}
      />
      {(connection.provider === "SPOTIFY" ||
        connection.provider === "LASTFM") && (
        <Switch
          label={t("connections.showActivity")}
          checked={draft.showActivity ?? connection.showActivity}
          onChange={(e) => change({ showActivity: e.target.checked })}
        />
      )}
      <FormError message={update.error?.message} />
      {removing && (
        <ConfirmDialog
          title={t("connections.removeTitle", { provider })}
          message={t("connections.removeMessage", { name: connection.name })}
          confirmLabel={t("connections.remove")}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate()}
          onClose={() => setRemoving(false)}
        />
      )}
    </li>
  );
}

// Last.fm links by name; Spotify passes what it plays to Last.fm once the user connects them there.
function LastfmForm({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation("looks");
  const inputId = useId();
  const link = useMutation({
    mutationFn: (username: string) =>
      api<{ connection: Connection }>("/api/connections/lastfm", {
        method: "POST",
        body: { username },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: connectionsKey });
      onClose();
    },
  });
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    link.mutate(
      String(new FormData(e.currentTarget).get("username") ?? "").trim(),
    );
  }
  return (
    <form
      onSubmit={submit}
      aria-label={t("connections.lastfm.title")}
      className="flex max-w-md flex-col gap-3 rounded-lg bg-raised p-4"
    >
      <label htmlFor={inputId} className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">
          {t("connections.lastfm.username")}
        </span>
        <input
          id={inputId}
          name="username"
          required
          minLength={2}
          maxLength={15}
          autoComplete="off"
          spellCheck={false}
          className={inputClass}
        />
      </label>
      <p className="text-xs text-faint">{t("connections.lastfm.hint")}</p>
      <div className="flex flex-col gap-1 text-xs text-muted">
        <p className="font-medium text-text">
          {t("connections.lastfm.howTitle")}
        </p>
        <p>{t("connections.lastfm.howSteps")}</p>
        <p className="text-faint">{t("connections.lastfm.howNote")}</p>
      </div>
      <FormError message={link.error?.message} />
      <div className="flex gap-2">
        <button
          type="submit"
          className={primaryButton}
          disabled={link.isPending}
        >
          {t("connections.connect")}
        </button>
        <button type="button" className={ghostButton} onClick={onClose}>
          {t("connections.cancel")}
        </button>
      </div>
    </form>
  );
}

// The provider's sign-in runs in a popup, like Discord, so the app (and a call in it) stays open. The
// callback tells the settings page over a channel (window.opener may not survive the provider's pages);
// the page's answer lets the popup close itself.
const connectWindow = "sisoda-connect";
const connectChannel = "sisoda-connections";
type ConnectMessage =
  { type: "linked"; provider: ConnectionProvider } | { type: "ack" };

export function ConnectionSettings() {
  const { t } = useTranslation("looks");
  const connections = useConnections();
  const { state } = useLocation();
  const [linkedHere, setLinkedHere] = useState<ConnectionProvider | null>(null);
  const linked =
    linkedHere ??
    (new URLSearchParams((state as SettingsState | null)?.settingsQuery).get(
      "linked",
    ) as ConnectionProvider | null);
  const [lastfmOpen, setLastfmOpen] = useState(false);
  const start = useMutation({
    mutationFn: ({
      provider,
    }: {
      provider: ConnectionProvider;
      popup: Window | null;
    }) =>
      api<ConnectionStartResponse>(
        `/api/connections/${provider.toLowerCase()}/start`,
        { method: "POST" },
      ),
    onSuccess: ({ url }, { popup }) => {
      if (popup) popup.location.href = url;
      else window.location.assign(url);
    },
    onError: (_err, { popup }) => popup?.close(),
  });

  useEffect(() => {
    const channel = new BroadcastChannel(connectChannel);
    channel.onmessage = (e: MessageEvent<ConnectMessage>) => {
      if (e.data.type !== "linked") return;
      setLinkedHere(e.data.provider);
      void queryClient.invalidateQueries({ queryKey: connectionsKey });
      channel.postMessage({ type: "ack" } satisfies ConnectMessage);
    };
    return () => channel.close();
  }, []);
  const data = connections.data;
  return (
    <Section
      title={t("nav.connections")}
      description={t("connections.description")}
    >
      {linked && data?.connections.some((c) => c.provider === linked) && (
        <p
          role="status"
          className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
        >
          {t("connections.linked", {
            provider: t(`connections.providers.${linked}`),
          })}
        </p>
      )}
      <FormError message={connections.error?.message} />
      {data && (
        <>
          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium text-muted">
              {t("connections.add")}
            </p>
            <div className="flex flex-wrap gap-2">
              {data.available.map((provider) => (
                <button
                  key={provider}
                  type="button"
                  className={`${secondaryButton} gap-2`}
                  disabled={start.isPending}
                  aria-expanded={provider === "LASTFM" ? lastfmOpen : undefined}
                  onClick={() =>
                    provider === "LASTFM"
                      ? setLastfmOpen((open) => !open)
                      : // Opened in the click itself; a window opened after the request would be blocked.
                        start.mutate({
                          provider,
                          popup: window.open(
                            "",
                            connectWindow,
                            "popup,width=520,height=720",
                          ),
                        })
                  }
                >
                  <LinkIcon />
                  {t(`connections.providers.${provider}`)}
                </button>
              ))}
            </div>
            <FormError message={start.error?.message} />
            {lastfmOpen && <LastfmForm onClose={() => setLastfmOpen(false)} />}
          </div>
          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium text-muted">
              {t("connections.connected")}
            </p>
            {data.connections.length === 0 ? (
              <p className="text-sm text-faint">{t("connections.none")}</p>
            ) : (
              <ul className={`${groupCard} px-4`}>
                {data.connections.map((connection) => (
                  <ConnectionRow
                    key={connection.provider}
                    connection={connection}
                  />
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </Section>
  );
}

// The provider sends the browser here; the answer goes to the API with this session's cookie.
export function ConnectionCallback() {
  const { t } = useTranslation("looks");
  const { provider = "" } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    const params = Object.fromEntries(searchParams);
    if (params.error || (!params.code && !params["openid.mode"])) {
      setError(t("connections.failed"));
      return;
    }
    api<{ connection: Connection }>(
      `/api/connections/${encodeURIComponent(provider)}/finish`,
      { method: "POST", body: { params } },
    ).then(
      async ({ connection }) => {
        await queryClient.invalidateQueries({ queryKey: connectionsKey });
        const channel = new BroadcastChannel(connectChannel);
        const fallback = setTimeout(() => {
          channel.close();
          navigate(`/app/settings/connections?linked=${connection.provider}`, {
            replace: true,
          });
        }, 1500);
        channel.onmessage = (e: MessageEvent<ConnectMessage>) => {
          if (e.data.type !== "ack") return;
          clearTimeout(fallback);
          channel.close();
          window.close();
          // Still here when the browser refused to close it.
          setTimeout(
            () =>
              navigate(
                `/app/settings/connections?linked=${connection.provider}`,
                { replace: true },
              ),
            300,
          );
        };
        channel.postMessage({
          type: "linked",
          provider: connection.provider,
        } satisfies ConnectMessage);
      },
      (err: unknown) =>
        setError(err instanceof Error ? err.message : t("connections.failed")),
    );
  }, [provider, searchParams, navigate, t]);
  return (
    <Section title={t("nav.connections")}>
      {error ? (
        <>
          <FormError message={error} />
          {window.opener ? (
            <button
              type="button"
              className={`${secondaryButton} self-start`}
              onClick={() => window.close()}
            >
              {t("connections.closeWindow")}
            </button>
          ) : (
            <SettingsLink
              section="connections"
              className={`${secondaryButton} self-start`}
            >
              {t("connections.back")}
            </SettingsLink>
          )}
        </>
      ) : (
        <p role="status" className="text-sm text-muted">
          {t("connections.linking")}
        </p>
      )}
    </Section>
  );
}
