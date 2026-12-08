import {
  CUSTOM_EMOJI_PATTERN,
  displayNameOf,
  emoticonsToEmoji,
  isSpoilerAttachment,
  MENTION_PATTERN,
  playableEmbedOf,
  relativeRefreshMs,
  ROLE_MENTION_PATTERN,
  SPOILER_MASK,
  TEXT_PREVIEW_COLLAPSED_LINES,
  TEXT_PREVIEW_MAX_BYTES,
  TEXT_PREVIEW_MAX_LINES,
  textPreviewLanguage,
  TIMESTAMP_PATTERN,
  timestampMs,
  WIKI_LINK_PATTERN,
  ATTACHMENT_DESCRIPTION_MAX,
  type TimestampStyle,
  type Attachment,
  type AttachmentResponse,
  type EmbedImage,
  type LinkEmbed,
  type MessageEmbed,
  type PublicUser,
  type Role,
  type ServerEmoji,
} from "@sisoda/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  createContext,
  lazy,
  Suspense,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, meKey, queryClient, useCurrentUser } from "../api";
import { formatBytes, formatFullDateTime, formatTimestamp } from "../format";
import { useAppearance, useLowData, useMediaAppearance } from "../appearance";
import { Link } from "react-router";
import {
  readableColor,
  useMembers,
  useServer,
  useServers,
  type RoleLook,
} from "../servers";
import { AnimatedImage, Avatar, CheckboxField, Dialog, DialogActions, FormError, primaryButton, secondaryButton, TextareaField, useCopy } from '../ui';
import { ChannelTypeIcon, CloseIcon } from '../icons';
import { findWikiPage, useWikiPages, wikiPath } from "../wiki";
import { hidesInvites, useStreamerMode } from "../streamer";
import { inviteCodeOf, isOwnSiteUrl } from "./inviteCard";
import { UserCard } from "./userCard";
import { UserContextMenu } from "./userMenu";
import { VideoPlayer } from "./videoPlayer";
import { VoiceMessagePlayer } from "./voiceMessage";

export interface ChatContextValue {
  meId: string;
  // Null in DMs.
  serverId: string | null;
  // People who can be mentioned: server members, or the recipients of a DM.
  users: Map<string, PublicUser>;
  // Names to show: server nicknames, falling back to usernames.
  names: Map<string, string>;
  // The server's custom emoji; empty in DMs.
  emojis: ServerEmoji[];
  // Name colors from server roles, already checked for contrast.
  colors: Map<string, string>;
  // Gradient names and role icons.
  looks: Map<string, RoleLook>;
  // The server's roles, highest first; empty in DMs.
  roles: Role[];
  // The viewer's own non-default roles here.
  myRoleIds: string[];
  // Whether a message's images start blurred: the server's media filter and age-restricted channels.
  blurMedia: (authorId: string | null) => boolean;
  // Delete anyone's message.
  canModerate: boolean;
  canPin: boolean;
  canReact: boolean;
  canAttach: boolean;
  canMentionEveryone: boolean;
  canCreateThreads: boolean;
  // Read-only for everyone: no replies, edits or own deletes (moderators still delete).
  archived: boolean;
  // The viewer's permission bits in this channel; "0" in DMs.
  permissions: string;
}

export const nameOf = (
  context: Pick<ChatContextValue, "names">,
  user: PublicUser,
) => context.names.get(user.id) ?? displayNameOf(user);

// Roles the viewer can ping from the composer: mentionable ones, or all of them with MENTION_EVERYONE.
export const mentionableRoles = (
  context: Pick<ChatContextValue, "roles" | "canMentionEveryone">,
) =>
  context.roles.filter(
    (role) =>
      !role.isDefault && (role.mentionable || context.canMentionEveryone),
  );

export const ChatContext = createContext<ChatContextValue | null>(null);

export function useChat() {
  const value = use(ChatContext);
  if (!value) throw new Error("useChat is only valid inside a MessagePane");
  return value;
}

// Minimal mdast shape; only what the plugin below touches.
interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  data?: { hName?: string; hProperties?: Record<string, string> };
  position?: {
    start: { offset?: number; line: number };
    end: { line: number };
  };
}

const inlineToken = new RegExp(
  `${MENTION_PATTERN.source}|\\|\\|([\\s\\S]+?)\\|\\||${CUSTOM_EMOJI_PATTERN.source}|${TIMESTAMP_PATTERN.source}|${ROLE_MENTION_PATTERN.source}|${WIKI_LINK_PATTERN.source}|\\n|(@everyone|@here)\\b`,
  "g",
);

function splitText(value: string): MdNode[] {
  const nodes: MdNode[] = [];
  let last = 0;
  for (const match of value.matchAll(inlineToken)) {
    if (match.index > last)
      nodes.push({ type: "text", value: value.slice(last, match.index) });
    if (match[1]) {
      nodes.push({
        type: "mention",
        data: { hName: "span", hProperties: { dataMention: match[1] } },
      });
    } else if (match[2] !== undefined) {
      nodes.push({
        type: "spoiler",
        data: { hName: "span", hProperties: { dataSpoiler: "" } },
        children: splitText(match[2]),
      });
    } else if (match[5]) {
      nodes.push({
        type: "emoji",
        data: {
          hName: "span",
          hProperties: { dataEmoji: match[5], dataEmojiName: match[4]! },
        },
      });
    } else if (match[8]) {
      nodes.push({
        type: "roleMention",
        data: { hName: "span", hProperties: { dataRoleMention: match[8] } },
      });
    } else if (match[10]) {
      nodes.push({
        type: "everyone",
        data: { hName: "span", hProperties: { dataEveryone: match[10] } },
      });
    } else if (match[9]) {
      nodes.push({
        type: "wikiLink",
        data: { hName: "span", hProperties: { dataWikiLink: match[9] } },
      });
    } else if (match[6] !== undefined) {
      nodes.push(
        timestampMs(match[6]) === null
          ? { type: "text", value: match[0] }
          : {
              type: "timestamp",
              data: {
                hName: "span",
                hProperties: {
                  dataTimestamp: match[6],
                  dataTimestampStyle: match[7] ?? "f",
                },
              },
            },
      );
    } else {
      nodes.push({ type: "break" });
    }
    last = match.index + match[0].length;
  }
  if (last < value.length)
    nodes.push({ type: "text", value: value.slice(last) });
  return nodes;
}

const startsSubtext = (line: MdNode[]) =>
  line[0]?.type === "text" && !!line[0].value?.startsWith("-# ");

// Lines of a paragraph starting with "-# " become subtext; such a line is a block of its own, so
// no line break is kept next to it.
function markSubtext(paragraph: MdNode) {
  const lines: MdNode[][] = [[]];
  for (const child of paragraph.children ?? []) {
    if (child.type !== "text" || !child.value?.includes("\n")) {
      lines.at(-1)!.push(child);
      continue;
    }
    child.value.split("\n").forEach((part, i) => {
      if (i > 0) lines.push([]);
      if (part) lines.at(-1)!.push({ type: "text", value: part });
    });
  }
  if (!lines.some(startsSubtext)) return;
  paragraph.children = lines.flatMap((line, i) => {
    const subtext = startsSubtext(line);
    const nodes: MdNode[] = subtext
      ? [
          {
            type: "subtext",
            data: { hName: "span", hProperties: { dataSubtext: "" } },
            children: [
              { type: "text", value: line[0]!.value!.slice(3) },
              ...line.slice(1),
            ],
          },
        ]
      : line;
    return i > 0 && !subtext && !startsSubtext(lines[i - 1]!)
      ? [{ type: "text", value: "\n" }, ...nodes]
      : nodes;
  });
}

function transform(node: MdNode, source: string, everyone: boolean, emoticons: boolean) {
  if (!node.children) return;
  if (node.type === "paragraph") markSubtext(node);
  // "__text__" underlines, as in Discord; "**text**" stays bold.
  if (
    node.type === "strong" &&
    source.startsWith("__", node.position?.start.offset ?? -1)
  )
    node.data = { hName: "u" };
  node.children = node.children.flatMap((child) => {
    // Raw HTML is shown as the literal text the user typed, never parsed.
    if ((child.type === "text" || child.type === "html") && child.value) {
      // @everyone and @here stay plain text unless the author was allowed to ping everyone.
      const value = emoticons && child.type === "text" && node.type !== "link" ? emoticonsToEmoji(child.value) : child.value;
      return splitText(value).flatMap((n) =>
        n.type === "everyone" && !everyone
          ? [{ type: "text", value: n.data!.hProperties!.dataEveryone! }]
          : [n],
      );
    }
    transform(child, source, everyone, emoticons);
    return [child];
  });
}

// Mentions (<@id>, <@&roleId>), spoilers (||text||), timestamps (<t:unix:style>), [[wiki page]] links, "-# " subtext, "__underline__",
// single newlines as line breaks and raw HTML as text.
function remarkChat({
  blankLines = false,
  everyone = false,
  emoticons = false,
}: { blankLines?: boolean; everyone?: boolean; emoticons?: boolean } = {}) {
  return (tree: MdNode, file: { value: unknown }) => {
    transform(tree, String(file.value), everyone, emoticons);
    if (blankLines) keepBlankLines(tree);
  };
}

// Blank lines between blocks show as empty lines, as on Discord and in the phone app; markdown alone collapses them.
function keepBlankLines(tree: MdNode) {
  const blocks = tree.children ?? [];
  blocks.forEach((block, i) => {
    const previous = blocks[i - 1]?.position;
    if (!previous || !block.position) return;
    const blank = block.position.start.line - previous.end.line - 1;
    if (blank > 0)
      block.data = {
        ...block.data,
        hProperties: {
          ...block.data?.hProperties,
          style: `margin-top: ${Math.min(blank, 4)}lh`,
        },
      };
  });
}

const allowedElements = [
  "p",
  "strong",
  "em",
  "u",
  "del",
  "code",
  "pre",
  "a",
  "br",
  "blockquote",
  "span",
  "ol",
  "ul",
  "li",
  "h1",
  "h2",
  "h3",
];
// Wiki pages are documents, so they also get smaller headings, rules and GFM tables.
const wikiElements = [
  ...allowedElements,
  "h4",
  "hr",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
];

function MentionPill({ userId }: { userId: string }) {
  const { t } = useTranslation();
  const chat = useChat();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const user = chat.users.get(userId);
  const className =
    "rounded-sm bg-accent-soft px-0.5 font-medium text-text transition-colors duration-(--sis-duration-fast) ease-sis";
  if (!user) return <span className={className}>@{t("chat.unknownUser")}</span>;
  return (
    <UserContextMenu user={user} serverId={chat.serverId ?? undefined}>
      <button
        type="button"
        aria-expanded={!!anchor}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
        className={`${className} hover:bg-accent/30`}
        style={{ color: chat.colors.get(user.id) }}
      >
        @{nameOf(chat, user)}
      </button>
      {anchor && (
        <UserCard
          user={user}
          anchor={anchor}
          side="right"
          onClose={() => setAnchor(null)}
        />
      )}
    </UserContextMenu>
  );
}

const animatedTypes = new Set([
  "image/gif",
  "image/webp",
  "image/apng",
  "image/png",
]);

// The pill takes the role's color; the card lists who has the role.
function RoleMentionPill({ roleId }: { roleId: string }) {
  const { t } = useTranslation();
  const chat = useChat();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const role = chat.roles.find((r) => r.id === roleId);
  if (!role)
    return (
      <span className="rounded-sm bg-hover px-0.5 font-medium text-muted">
        @{t("chat.deletedRole")}
      </span>
    );
  const color = readableColor(role.color);
  return (
    <>
      <button
        type="button"
        aria-expanded={!!anchor}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
        className={`rounded-sm px-0.5 font-medium hover:underline ${color ? "" : "bg-accent-soft text-text"}`}
        style={
          color
            ? {
                color,
                backgroundColor: `color-mix(in srgb, ${color} 16%, transparent)`,
              }
            : undefined
        }
      >
        @{role.name}
      </button>
      {anchor && (
        <RoleCard
          role={role}
          color={color}
          anchor={anchor}
          onClose={() => setAnchor(null)}
        />
      )}
    </>
  );
}

const roleCardWidth = 260;

function RoleCard({
  role,
  color,
  anchor,
  onClose,
}: {
  role: Role;
  color: string | undefined;
  anchor: HTMLElement;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const chat = useChat();
  const members = useMembers(chat.serverId ?? "", !!chat.serverId).data;
  const holders = (members ?? []).filter((m) => m.roleIds.includes(role.id));
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: -9999, top: -9999 });

  useLayoutEffect(() => {
    const rect = anchor.getBoundingClientRect();
    const height = ref.current?.offsetHeight ?? 200;
    const left = Math.min(
      Math.max(8, rect.left),
      window.innerWidth - roleCardWidth - 8,
    );
    const below = rect.bottom + 6;
    setPosition({
      left,
      top:
        below + height <= window.innerHeight - 8
          ? below
          : Math.max(8, rect.top - height - 6),
    });
  }, [anchor, members]);

  useEffect(() => {
    ref.current?.focus();
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node;
      if (!ref.current?.contains(target) && !anchor.contains(target)) onClose();
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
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
  }, [anchor, onClose]);

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={role.name}
      tabIndex={-1}
      className="fixed z-40 flex max-h-80 flex-col rounded-lg border border-border bg-surface shadow-pop outline-none"
      style={{ ...position, width: roleCardWidth }}
    >
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <span
          aria-hidden
          className="size-3 shrink-0 rounded-full bg-faint"
          style={color ? { background: color } : undefined}
        />
        <span className="min-w-0 flex-1 truncate font-semibold">
          {role.name}
        </span>
        <span className="shrink-0 text-xs text-faint">
          {t("chat.roleMembers", { count: holders.length })}
        </span>
      </div>
      <ul className="min-h-0 overflow-y-auto p-1">
        {holders.map((member) => (
          <li
            key={member.user.id}
            className="flex h-8 items-center gap-2 rounded-sm px-2 text-sm"
          >
            <Avatar user={member.user} size="sm" />
            <span
              className="truncate"
              style={{ color: chat.colors.get(member.user.id) }}
            >
              {nameOf(chat, member.user)}
            </span>
          </li>
        ))}
        {members && holders.length === 0 && (
          <li className="px-2 py-1.5 text-sm text-faint">
            {t("chat.roleNoMembers")}
          </li>
        )}
      </ul>
    </div>,
    document.body,
  );
}

// Custom emoji from this server render as images; others (another server's) stay as :name: text.
// Emoji of other servers load by id; a deleted one (or its server) falls back to :name:.
export function CustomEmoji({
  id,
  name,
  small,
}: {
  id: string;
  name: string;
  small?: boolean;
}) {
  const { emojis } = useChat();
  const [missing, setMissing] = useState(false);
  const emoji = emojis.find((e) => e.id === id);
  const still = !useMediaAppearance().autoplayEmoji;
  if (missing) return <span>:{name}:</span>;
  return (
    <AnimatedImage
      still={still && emoji?.animated !== false}
      src={emoji?.url ?? `/api/emojis/${id}/image`}
      alt={`:${emoji?.name ?? name}:`}
      title={`:${emoji?.name ?? name}:`}
      data-emoji={`<:${emoji?.name ?? name}:${id}>`}
      loading="lazy"
      onError={() => setMissing(true)}
      className={`inline-block ${small ? "size-4" : "size-6"} object-contain align-[-0.3em]`}
    />
  );
}

function Spoiler({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [revealed, setRevealed] = useState(false);
  const always = useAppearance().spoilers === "always";
  if (revealed || always)
    return <span className="rounded-sm bg-hover px-0.5">{children}</span>;
  return (
    <button
      type="button"
      aria-label={t("chat.spoiler")}
      title={t("chat.spoilerHint")}
      onClick={() => setRevealed(true)}
      className="rounded-sm bg-faint px-0.5 text-transparent select-none hover:bg-muted"
    >
      <span aria-hidden>{children}</span>
    </button>
  );
}

// Shown in the viewer's own time; hovering, focusing or tapping shows the full date.
function Timestamp({
  seconds,
  style,
}: {
  seconds: string;
  style: TimestampStyle;
}) {
  const ms = Number(seconds) * 1000;
  const [now, setNow] = useState(Date.now);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (style !== "R") return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      relativeRefreshMs(ms, now),
    );
    return () => clearTimeout(timer);
  }, [style, ms, now]);
  const full = formatTimestamp(ms, "F");
  return (
    <span className="group/time relative inline-block">
      <time
        dateTime={new Date(ms).toISOString()}
        tabIndex={0}
        aria-label={
          style === "F"
            ? undefined
            : `${formatTimestamp(ms, style, now)} (${full})`
        }
        onClick={() => setOpen((o) => !o)}
        onBlur={() => setOpen(false)}
        className="cursor-default rounded-sm bg-hover px-0.5"
      >
        {formatTimestamp(ms, style, now)}
      </time>
      <span
        aria-hidden
        className={`pointer-events-none absolute bottom-full left-1/2 z-20 mb-1 -translate-x-1/2 rounded-md border border-border bg-raised px-2 py-1 text-xs whitespace-nowrap text-text shadow-pop group-hover/time:block group-has-[:focus-visible]/time:block ${open ? "block" : "hidden"}`}
      >
        {full}
      </span>
    </span>
  );
}

// Loaded with the first code block that names a language.
const HighlightedCode = lazy(() => import("./codeHighlight"));

function CodeBlock({
  code,
  language,
}: {
  code: string;
  language: string | null;
}) {
  const { t } = useTranslation("messageView");
  const clipboard = useCopy();
  return (
    <div className="my-1 max-w-full overflow-hidden rounded-md border border-border bg-sunken">
      <div className="flex h-7 items-center gap-2 border-b border-border pr-1 pl-2 text-xs text-faint">
        <span className="min-w-0 flex-1 truncate font-mono">{language}</span>
        <button
          type="button"
          onClick={() => void clipboard.copy("code", code)}
          className="flex h-6 items-center rounded-sm px-1.5 text-muted hover:bg-hover hover:text-text pointer-coarse:h-8"
        >
          {clipboard.copied ? t("code.copied") : t("code.copy")}
        </button>
      </div>
      <pre className="overflow-x-auto p-2 font-mono text-sm">
        <code>
          {language ? (
            <Suspense fallback={code}>
              <HighlightedCode code={code} language={language} />
            </Suspense>
          ) : (
            code
          )}
        </code>
      </pre>
      {clipboard.error && (
        <p
          role="alert"
          className="line-clamp-2 border-t border-border px-2 py-1 text-xs text-danger"
        >
          {clipboard.error}
        </p>
      )}
    </div>
  );
}

const chipClass =
  "inline-flex items-baseline gap-0.5 rounded-sm bg-accent-soft px-0.5 font-medium text-text hover:underline [&_svg]:size-3.5 [&_svg]:self-center";

// A pasted link to a channel or message here reads as "#name" (or "#name › message") and opens in place.
function ChannelLink({ href }: { href: string }) {
  const { t } = useTranslation();
  const url = new URL(href);
  const [, serverId = "", channelId = ""] =
    /^\/app\/servers\/([\w-]+)\/([\w-]+)\/?$/.exec(url.pathname) ?? [];
  const member = !!useServers().data?.some((server) => server.id === serverId);
  const channel = useServer(serverId, member).data?.channels.find(
    (c) => c.id === channelId,
  );
  const messageLink = url.searchParams.has("message");
  return (
    <Link to={url.pathname + url.search} className={chipClass}>
      {channel && channel.type !== "TEXT" && (
        <ChannelTypeIcon type={channel.type} />
      )}
      {channel
        ? `${channel.type === "TEXT" ? "#" : ""}${channel.name}`
        : t("chat.unknownChannel")}
      {messageLink && ` › ${t("chat.messageLinkSuffix")}`}
    </Link>
  );
}

const ownChannelPath = /^\/app\/servers\/[\w-]+\/[\w-]+\/?$/;
const ownWikiPath = /^\/app\/servers\/([\w-]+)\/wiki\/([a-z0-9-]+)\/?$/;

export function BookIcon() {
  return (
    <svg
      viewBox="0 0 20 20"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    >
      <path d="M4 4.5A1.5 1.5 0 0 1 5.5 3H15v11.5H5.5A1.5 1.5 0 0 0 4 16zM4 16a1.5 1.5 0 0 0 1.5 1.5H15V14.5" />
    </svg>
  );
}

// [[Title]] or a pasted page address: a chip when the page exists in this server, else left as typed.
function WikiChip({
  serverId,
  page,
}: {
  serverId: string;
  page: { slug: string; title: string };
}) {
  return (
    <Link to={wikiPath(serverId, page.slug)} className={chipClass}>
      <BookIcon />
      {page.title}
    </Link>
  );
}

function WikiLink({ title }: { title: string }) {
  const { serverId } = useChat();
  const page = findWikiPage(useWikiPages(serverId).data?.pages, title);
  if (!serverId || !page) return <>{`[[${title}]]`}</>;
  return <WikiChip serverId={serverId} page={page} />;
}

function WikiUrl({
  serverId,
  slug,
  fallback,
}: {
  serverId: string;
  slug: string;
  fallback: ReactNode;
}) {
  const chat = useChat();
  const page = useWikiPages(
    chat.serverId === serverId ? serverId : null,
  ).data?.pages.find((p) => p.slug === slug);
  return page ? <WikiChip serverId={serverId} page={page} /> : fallback;
}

const bareAddress = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/$/, "");

// A [label](url) link whose label isn't the address itself or its domain could hide where it goes.
function isMaskedLink(label: string, url: URL) {
  const shown = bareAddress(label);
  return (
    shown !== bareAddress(url.href) &&
    shown !== url.hostname.replace(/^www\./, "")
  );
}

function LeavingDialog({
  href,
  onClose,
}: {
  href: string;
  onClose: () => void;
}) {
  const { t } = useTranslation("messageView");
  const domain = new URL(href).hostname;
  const [trust, setTrust] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  async function visit() {
    if (trust) {
      setPending(true);
      try {
        const { user } = await api<{ user: unknown }>(
          "/api/users/me/trusted-domains",
          { method: "POST", body: { domain } },
        );
        queryClient.setQueryData(meKey, user);
      } catch (err) {
        setPending(false);
        setError(err instanceof Error ? err.message : String(err));
        return;
      }
    }
    window.open(href, "_blank", "noopener,noreferrer");
    onClose();
  }
  return (
    <Dialog onClose={onClose} title={t("leaving.title")}>
      <p className="text-muted">{t("leaving.text")}</p>
      <p className="rounded-md border border-border bg-sunken px-3 py-2 font-mono text-sm break-all text-text">
        {href}
      </p>
      <CheckboxField
        label={t("leaving.trust", { domain })}
        checked={trust}
        onChange={(e) => setTrust(e.target.checked)}
      />
      <FormError message={error} />
      <DialogActions>
        <button type="button" className={secondaryButton} onClick={onClose}>
          {t("leaving.back")}
        </button>
        <button
          type="button"
          autoFocus
          className={primaryButton}
          disabled={pending}
          onClick={() => void visit()}
        >
          {t("leaving.visit")}
        </button>
      </DialogActions>
    </Dialog>
  );
}

function ExternalLink({
  label,
  ...props
}: ComponentProps<"a"> & { href: string; label: string }) {
  const me = useCurrentUser();
  const [warning, setWarning] = useState(false);
  // Relative links resolve to this site, which never warns.
  const url = new URL(props.href, location.href);
  const warn =
    url.origin !== location.origin &&
    isMaskedLink(label, url) &&
    !me.trustedDomains.includes(url.hostname);
  function onClick(e: MouseEvent<HTMLAnchorElement>) {
    if (!warn || e.defaultPrevented) return;
    e.preventDefault();
    setWarning(true);
  }
  return (
    <>
      <a
        {...props}
        onClick={onClick}
        target="_blank"
        rel="noopener noreferrer nofollow ugc"
        title={warn ? props.href : undefined}
        className="text-text underline decoration-faint underline-offset-2 hover:decoration-text"
      />
      {warning && (
        <LeavingDialog href={props.href} onClose={() => setWarning(false)} />
      )}
    </>
  );
}

interface HastNode {
  type: string;
  value?: string;
  children?: HastNode[];
}
const textOf = (node: HastNode): string =>
  node.value ?? node.children?.map(textOf).join("") ?? "";

// react-markdown empties unsafe hrefs (javascript:, data:); those stay plain text.
const MessageLink: NonNullable<Components["a"]> = ({ node, ...props }) => {
  const { t } = useTranslation("common");
  const hideInvites = hidesInvites(useStreamerMode());
  const text = node ? textOf(node) : "";
  if (hideInvites && props.href && inviteCodeOf(props.href))
    return <span className="text-muted">{t("streamer.hiddenInviteLink")}</span>;
  // Only bare links become pills; [label](url) keeps the label the author chose.
  if (
    props.href &&
    text === props.href &&
    isOwnSiteUrl(props.href) &&
    ownChannelPath.test(new URL(props.href).pathname)
  ) {
    return <ChannelLink href={props.href} />;
  }
  const wiki =
    props.href && text === props.href && isOwnSiteUrl(props.href)
      ? ownWikiPath.exec(new URL(props.href).pathname)
      : null;
  const link = props.href ? (
    <ExternalLink {...props} href={props.href} label={text} />
  ) : (
    <span>{props.children}</span>
  );
  return wiki ? (
    <WikiUrl serverId={wiki[1]!} slug={wiki[2]!} fallback={link} />
  ) : (
    link
  );
};

const components: Components = {
  a: MessageLink,
  u: ({ node: _node, ...props }) => (
    <u {...props} className="underline underline-offset-2" />
  ),
  code: ({ node: _node, ...props }) => (
    <code
      {...props}
      className="rounded-sm bg-sunken px-1 py-px font-mono text-[0.85em]"
    />
  ),
  // Fenced code is always <pre><code class="language-x">text</code></pre> here.
  pre: ({ node }) => {
    const code = node?.children[0];
    if (code?.type !== "element") return null;
    const classes = Array.isArray(code.properties.className)
      ? code.properties.className.map(String)
      : [];
    const language =
      classes
        .find((name) => name.startsWith("language-"))
        ?.slice("language-".length)
        .toLowerCase() ?? null;
    const text = code.children
      .map((child) => (child.type === "text" ? child.value : ""))
      .join("");
    return <CodeBlock code={text.replace(/\n$/, "")} language={language} />;
  },
  blockquote: ({ node: _node, ...props }) => (
    <blockquote
      {...props}
      className="my-0.5 border-l-4 border-border pl-2 text-muted"
    />
  ),
  span: ({ node: _node, ...props }) => {
    const attributes = props as ComponentProps<"span"> & {
      "data-mention"?: string;
      "data-role-mention"?: string;
      "data-everyone"?: string;
      "data-spoiler"?: string;
      "data-emoji"?: string;
      "data-emoji-name"?: string;
      "data-timestamp"?: string;
      "data-timestamp-style"?: TimestampStyle;
      "data-subtext"?: string;
      "data-wiki-link"?: string;
    };
    if (attributes["data-mention"])
      return <MentionPill userId={attributes["data-mention"]} />;
    if (attributes["data-role-mention"])
      return <RoleMentionPill roleId={attributes["data-role-mention"]} />;
    if (attributes["data-everyone"])
      return (
        <span className="rounded-sm bg-accent-soft px-0.5 font-medium text-text">
          {attributes["data-everyone"]}
        </span>
      );
    if (attributes["data-timestamp"])
      return (
        <Timestamp
          seconds={attributes["data-timestamp"]}
          style={attributes["data-timestamp-style"] ?? "f"}
        />
      );
    if (attributes["data-subtext"] !== undefined)
      return <span className="block text-xs text-faint">{props.children}</span>;
    if (attributes["data-emoji"])
      return (
        <CustomEmoji
          id={attributes["data-emoji"]}
          name={attributes["data-emoji-name"] ?? ""}
        />
      );
    if (attributes["data-spoiler"] !== undefined)
      return <Spoiler>{props.children}</Spoiler>;
    if (attributes["data-wiki-link"])
      return <WikiLink title={attributes["data-wiki-link"]} />;
    return <span {...props} />;
  },
};

// `suffix` (e.g. "(edited)") is placed inline after a trailing paragraph.
// Up to 27 emoji and nothing else: shown large, like other chat apps do.
const onlyEmoji = new RegExp(
  `^(?:\\s|${CUSTOM_EMOJI_PATTERN.source}|\\p{Extended_Pictographic}|\\p{Emoji_Modifier}|\\p{Regional_Indicator}|\\u200d|\\ufe0f)+$`,
  "u",
);
const customEmoji = new RegExp(CUSTOM_EMOJI_PATTERN.source, "g");
function isJumbo(content: string) {
  if (!onlyEmoji.test(content)) return false;
  const custom = content.match(customEmoji)?.length ?? 0;
  const unicode =
    content.replace(customEmoji, "").match(/\p{Extended_Pictographic}/gu)
      ?.length ?? 0;
  return custom + unicode > 0 && custom + unicode <= 27;
}

// `wiki`: a page of the server's wiki, with document spacing and the extra elements above.
export function MessageMarkdown({
  content,
  suffix,
  wiki,
  everyone = false,
}: {
  content: string;
  suffix?: ReactNode;
  wiki?: boolean;
  everyone?: boolean;
}) {
  const { emoticons, bigEmoji } = useAppearance();
  const spacing = wiki
    ? "leading-relaxed [&>*+*]:mt-3 [&_h1]:mt-6 [&_h2]:mt-5 [&_h2]:border-b [&_h2]:border-border [&_h2]:pb-1 [&_h3]:mt-4 [&_h4]:mt-3 [&_h4]:font-semibold [&_hr]:my-5 [&_hr]:border-border [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_table]:text-sm [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-border [&_th]:bg-surface [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-semibold"
    : `${bigEmoji && isJumbo(content) ? "text-[2.5rem] leading-[3rem] [&_img]:size-12" : ""} [&>blockquote+p]:mt-1 [&>p+p]:mt-1 [&_ol]:my-1 [&_ul]:my-1 [&_h1]:mt-1 [&_h2]:mt-1 [&_h3]:mt-1`;
  return (
    <div
      className={`min-w-0 break-words ${spacing} [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5 [&_h1]:text-2xl [&_h1]:font-bold [&_h2]:text-xl [&_h2]:font-bold [&_h3]:text-lg [&_h3]:font-semibold ${
        suffix ? "[&>p:nth-last-child(2)]:inline" : ""
      }`}
    >
      <Markdown
        remarkPlugins={[
          remarkGfm,
          [remarkChat, { blankLines: !wiki, everyone, emoticons: emoticons && !wiki }],
        ]}
        allowedElements={wiki ? wikiElements : allowedElements}
        unwrapDisallowed
        skipHtml
        components={components}
      >
        {content}
      </Markdown>
      {suffix}
    </div>
  );
}

const spacer = ({ children }: { children?: ReactNode }) => <>{children} </>;

function InlineSpan({
  node: _node,
  ...props
}: ComponentProps<"span"> & { node?: unknown }) {
  const { t } = useTranslation();
  const chat = use(ChatContext);
  const data = props as Record<`data-${string}`, string | undefined>;
  const strong = "font-medium text-text";
  if (data["data-mention"]) {
    const user = chat?.users.get(data["data-mention"]);
    return (
      <span className={strong}>
        @{user && chat ? nameOf(chat, user) : t("chat.unknownUser")}
      </span>
    );
  }
  if (data["data-role-mention"]) {
    return (
      <span className={strong}>
        @
        {chat?.roles.find((r) => r.id === data["data-role-mention"])?.name ??
          t("chat.deletedRole")}
      </span>
    );
  }
  if (data["data-everyone"])
    return <span className={strong}>{data["data-everyone"]}</span>;
  if (data["data-timestamp"]) {
    const ms = timestampMs(data["data-timestamp"]);
    return (
      <span>
        {ms === null
          ? ""
          : formatTimestamp(
              ms,
              (data["data-timestamp-style"] as TimestampStyle | undefined) ??
                "f",
            )}
      </span>
    );
  }
  if (data["data-emoji"]) {
    return chat ? (
      <CustomEmoji
        id={data["data-emoji"]}
        name={data["data-emoji-name"] ?? ""}
        small
      />
    ) : (
      <span>:{data["data-emoji-name"]}:</span>
    );
  }
  if (data["data-spoiler"] !== undefined) {
    return (
      <span
        role="img"
        aria-label={t("chat.spoiler")}
        className="rounded-sm bg-faint px-0.5 text-transparent select-none"
      >
        {SPOILER_MASK}
      </span>
    );
  }
  if (data["data-wiki-link"]) return <span>{data["data-wiki-link"]}</span>;
  return <span>{props.children}</span>;
}

// One line of text (reply line, channel topic): blocks flatten and spoilers stay masked. Inside a
// clickable row nothing may be a control of its own, so links only work in the `links` variant.
const inlineComponents: Components = {
  p: spacer,
  li: spacer,
  blockquote: spacer,
  h1: spacer,
  h2: spacer,
  h3: spacer,
  ul: spacer,
  ol: spacer,
  br: () => " ",
  pre: ({ node }) => (
    <code className="rounded-sm bg-sunken px-1 font-mono text-[0.85em]">
      {node ? textOf(node).trim() : ""}
    </code>
  ),
  a: ({ node }) => (
    <span className="underline decoration-faint underline-offset-2">
      {node ? textOf(node) : ""}
    </span>
  ),
  u: components.u,
  code: components.code,
  span: InlineSpan,
};
const linkedInlineComponents: Components = {
  ...inlineComponents,
  a: components.a,
};

export function InlineMarkdown({
  content,
  links = false,
}: {
  content: string;
  links?: boolean;
}) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm, remarkChat]}
      allowedElements={allowedElements}
      unwrapDisallowed
      skipHtml
      components={links ? linkedInlineComponents : inlineComponents}
    >
      {content}
    </Markdown>
  );
}

const maxImageWidth = 400;
const maxImageHeight = 320;

// The "ALT" badge on a described image; hovering or tapping it shows the text.
function AltBadge({ text }: { text: string }) {
  const { t } = useTranslation("messageView");
  const [open, setOpen] = useState(false);
  return (
    <span className="group/alt absolute bottom-1.5 left-1.5">
      <button
        type="button"
        aria-label={t("alt.show")}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onBlur={() => setOpen(false)}
        className="rounded-sm bg-sunken/85 px-1 py-px text-[0.7rem] font-semibold text-text hover:bg-sunken"
      >
        ALT
      </button>
      <span
        role="tooltip"
        className={`absolute bottom-full left-0 z-20 mb-1 w-max max-w-64 rounded-md border border-border bg-raised px-2 py-1 text-xs whitespace-pre-wrap text-text shadow-pop group-hover/alt:block ${open ? "block" : "hidden"}`}
      >
        {text}
      </span>
    </span>
  );
}

// hidden: a spoiler, or blurred by the media filter; the first click only reveals it.
function ImageAttachment({
  attachment,
  hidden,
}: {
  attachment: Attachment;
  hidden: "spoiler" | "sensitive" | null;
}) {
  const { t } = useTranslation();
  const { t: tAdmin } = useTranslation("serverAdmin");
  const { t: tLooks } = useTranslation("looks");
  const [open, setOpen] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [requested, setRequested] = useState(false);
  const { autoplayGifs, spoilers, showAltText } = useMediaAppearance();
  const deferred = useLowData() && !requested;
  const w = attachment.width ?? maxImageWidth;
  const h = attachment.height ?? maxImageHeight;
  const scale = Math.min(1, maxImageWidth / w, maxImageHeight / h);
  const covered = hidden !== null && !revealed && !(hidden === "spoiler" && spoilers === "always");
  const caption = showAltText ? attachment.description : null;
  return (
    <div
      className="relative max-w-full"
      style={{
        width: deferred
          ? Math.max(160, Math.round(w * scale))
          : Math.round(w * scale),
      }}
    >
      <button
        type="button"
        aria-label={
          deferred
            ? tLooks("lowData.loadImage", {
                name: attachment.description ?? attachment.filename,
                size: formatBytes(attachment.size),
              })
            : covered
              ? tAdmin(
                  hidden === "spoiler"
                    ? "media.revealSpoiler"
                    : "media.revealSensitive",
                )
              : t("chat.openImage", {
                  name: attachment.description ?? attachment.filename,
                })
        }
        onClick={() =>
          deferred
            ? setRequested(true)
            : covered
              ? setRevealed(true)
              : setOpen(true)
        }
        className={`relative block w-full overflow-hidden rounded-md border border-border bg-sunken ${deferred ? "min-h-20" : ""}`}
        style={{ aspectRatio: `${w} / ${h}` }}
      >
        {deferred ? (
          <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 p-2 text-center">
            <span className="rounded-full bg-canvas/85 px-3 py-1 text-xs font-semibold text-text">
              {tLooks("lowData.tapToLoad")}
            </span>
            <span className="text-xs text-faint">
              {formatBytes(attachment.size)}
            </span>
          </span>
        ) : (
          <AnimatedImage
            still={!autoplayGifs && animatedTypes.has(attachment.contentType)}
            src={attachment.url}
            alt={covered ? "" : (attachment.description ?? attachment.filename)}
            loading="lazy"
            className={`size-full object-contain ${covered ? "scale-110 blur-2xl" : ""}`}
          />
        )}
        {covered && !deferred && (
          <span className="absolute inset-0 flex items-center justify-center">
            <span className="rounded-full bg-canvas/85 px-3 py-1 text-xs font-semibold text-text">
              {tAdmin(
                hidden === "spoiler" ? "media.spoiler" : "media.sensitive",
              )}
            </span>
          </span>
        )}
      </button>
      {attachment.description && !caption && <AltBadge text={attachment.description} />}
      {caption && <p className="mt-1 text-xs whitespace-pre-wrap text-muted">{caption}</p>}
      {open && (
        <Lightbox attachment={attachment} onClose={() => setOpen(false)} />
      )}
    </div>
  );
}

function Lightbox({
  attachment,
  onClose,
}: {
  attachment: Attachment;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);

  useEffect(() => {
    opener.current ??= document.activeElement;
    if (ref.current && !ref.current.open) ref.current.showModal();
    return () => {
      if (opener.current instanceof HTMLElement && opener.current.isConnected)
        opener.current.focus();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-label={attachment.filename}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="m-auto max-h-none max-w-none bg-transparent p-0 backdrop:bg-sunken/90"
    >
      <div className="flex max-h-[95vh] max-w-[95vw] flex-col items-center gap-2">
        <img
          src={attachment.url}
          alt={attachment.description ?? attachment.filename}
          width={attachment.width ?? undefined}
          height={attachment.height ?? undefined}
          className="h-auto max-h-[85vh] max-w-[95vw] rounded-md object-contain"
        />
        <div className="flex items-center gap-3 text-sm">
          <a
            href={attachment.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-text underline decoration-faint underline-offset-2 hover:decoration-text"
          >
            {t("chat.openOriginal")}
          </a>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 items-center gap-1 rounded-md border border-border bg-raised px-2 text-text hover:bg-hover"
          >
            <CloseIcon />
            {t("actions.close")}
          </button>
        </div>
      </div>
    </dialog>
  );
}

function FileCard({ attachment }: { attachment: Attachment }) {
  return (
    <div className="flex max-w-sm items-center gap-3 rounded-md border border-border bg-surface px-3 py-2">
      <span aria-hidden className="font-mono text-xs text-faint uppercase">
        {attachment.filename.split(".").pop()?.slice(0, 4) ?? ""}
      </span>
      <span className="min-w-0 flex-1">
        <a
          href={attachment.url}
          download={attachment.filename}
          className="block truncate text-sm text-text underline decoration-faint underline-offset-2 hover:decoration-text"
        >
          {attachment.filename}
        </a>
        <span className="text-xs text-faint">
          {formatBytes(attachment.size)}
        </span>
      </span>
    </div>
  );
}

// Alt text of the viewer's own images: in the composer before sending, or on a sent message.
export function AltTextDialog({
  channelId,
  attachments,
  onSaved,
  onClose,
}: {
  channelId: string;
  attachments: Attachment[];
  onSaved?: (attachment: Attachment) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("messageView");
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(attachments.map((a) => [a.id, a.description ?? ""])),
  );
  const save = useMutation({
    mutationFn: async () => {
      for (const attachment of attachments) {
        const description = values[attachment.id]?.trim() ?? "";
        if (description === (attachment.description ?? "")) continue;
        const saved = await api<AttachmentResponse>(
          `/api/channels/${channelId}/attachments/${attachment.id}`,
          {
            method: "PATCH",
            body: { description: description || null },
          },
        );
        onSaved?.(saved.attachment);
      }
    },
    onSuccess: onClose,
  });
  return (
    <Dialog onClose={onClose} title={t("alt.title")}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <p className="text-sm text-muted">{t("alt.hint")}</p>
        {attachments.map((attachment, i) => (
          <div key={attachment.id} className="flex gap-3">
            <img
              src={attachment.url}
              alt=""
              className="size-16 shrink-0 rounded-md border border-border bg-sunken object-cover"
            />
            <div className="min-w-0 flex-1">
              <TextareaField
                label={
                  attachments.length > 1
                    ? t("alt.labelOf", { name: attachment.filename })
                    : t("alt.label")
                }
                value={values[attachment.id] ?? ""}
                maxLength={ATTACHMENT_DESCRIPTION_MAX}
                autoFocus={i === 0}
                rows={3}
                onChange={(e) =>
                  setValues((current) => ({
                    ...current,
                    [attachment.id]: e.target.value,
                  }))
                }
              />
            </div>
          </div>
        ))}
        <FormError message={save.error?.message} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t("actions.cancel", { ns: "common" })}
          </button>
          <button
            type="submit"
            className={primaryButton}
            disabled={save.isPending}
          >
            {t("alt.save")}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

// The start of a text file, read with a range request so a large file isn't downloaded whole.
async function readTextStart(url: string) {
  const response = await fetch(url, {
    headers: { Range: `bytes=0-${TEXT_PREVIEW_MAX_BYTES - 1}` },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer()).slice(
    0,
    TEXT_PREVIEW_MAX_BYTES,
  );
  // A NUL byte means a binary file with a text-like name.
  if (bytes.includes(0)) return null;
  return new TextDecoder("utf-8")
    .decode(bytes)
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "");
}

function TextFilePreview({ attachment }: { attachment: Attachment }) {
  const { t } = useTranslation("messageView");
  const [expanded, setExpanded] = useState(false);
  const language = textPreviewLanguage(attachment.filename) ?? "plaintext";
  const text = useQuery({
    queryKey: ["file-preview", attachment.id],
    queryFn: () => readTextStart(attachment.url),
    staleTime: Infinity,
  });
  if (text.isError || text.data === null)
    return <FileCard attachment={attachment} />;
  const cut = attachment.size > TEXT_PREVIEW_MAX_BYTES;
  // A cut file may end in the middle of a line (or of a character); that line is dropped.
  const allLines = (text.data ?? "").split("\n");
  const lines = (cut ? allLines.slice(0, -1) : allLines).slice(
    0,
    TEXT_PREVIEW_MAX_LINES,
  );
  const truncated = cut || allLines.length > TEXT_PREVIEW_MAX_LINES;
  const collapsible = lines.length > TEXT_PREVIEW_COLLAPSED_LINES;
  const shown = (
    expanded ? lines : lines.slice(0, TEXT_PREVIEW_COLLAPSED_LINES)
  ).join("\n");
  return (
    <div className="flex w-full max-w-xl min-w-0 flex-col overflow-hidden rounded-md border border-border bg-sunken">
      <div className="flex min-h-8 items-center gap-2 border-b border-border bg-surface px-2 text-xs">
        <span className="min-w-0 flex-1 truncate font-medium text-text">
          {attachment.filename}
        </span>
        <span className="shrink-0 text-faint">
          {formatBytes(attachment.size)}
        </span>
        <a
          href={attachment.url}
          download={attachment.filename}
          className="flex h-6 shrink-0 items-center rounded-sm px-1.5 text-muted hover:bg-hover hover:text-text pointer-coarse:h-8"
        >
          {t("filePreview.download")}
        </a>
      </div>
      <pre
        className={`overflow-x-auto p-2 font-mono text-sm ${expanded ? "max-h-[60vh] overflow-y-auto" : ""}`}
      >
        <code>
          {text.isPending ? (
            <span className="text-faint">{t("filePreview.loading")}</span>
          ) : (
            <Suspense fallback={shown}>
              <HighlightedCode code={shown} language={language} />
            </Suspense>
          )}
        </code>
      </pre>
      {(collapsible || (expanded && truncated)) && (
        <div className="flex items-center gap-2 border-t border-border px-2 py-1 text-xs">
          {collapsible && (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((e) => !e)}
              className="flex h-6 items-center rounded-sm px-1.5 text-muted hover:bg-hover hover:text-text pointer-coarse:h-8"
            >
              {expanded
                ? t("filePreview.collapse")
                : t("filePreview.expand", { count: lines.length })}
            </button>
          )}
          {expanded && truncated && (
            <span className="text-faint">{t("filePreview.truncated")}</span>
          )}
        </div>
      )}
    </div>
  );
}

// blur: the server's media filter covers this message's images until clicked.
export function Attachments({
  attachments,
  blur = false,
}: {
  attachments: Attachment[];
  blur?: boolean;
}) {
  const lowData = useLowData();
  if (attachments.length === 0) return null;
  return (
    <div className="mt-1 flex flex-col items-start gap-1.5">
      {attachments.map((attachment) => {
        const type = attachment.contentType;
        const hidden = isSpoilerAttachment(attachment)
          ? "spoiler"
          : blur
            ? "sensitive"
            : null;
        if (type.startsWith("image/"))
          return (
            <ImageAttachment
              key={attachment.id}
              attachment={attachment}
              hidden={hidden}
            />
          );
        if (type.startsWith("video/")) {
          return (
            <VideoPlayer
              key={attachment.id}
              attachment={attachment}
              preload={lowData ? "none" : "metadata"}
            />
          );
        }
        if (attachment.isVoiceMessage)
          return (
            <VoiceMessagePlayer key={attachment.id} attachment={attachment} />
          );
        if (type.startsWith("audio/")) {
          return (
            <div key={attachment.id} className="flex max-w-full flex-col gap-1">
              <FileCard attachment={attachment} />
              <audio
                controls
                preload="metadata"
                src={attachment.url}
                aria-label={attachment.filename}
                className="max-w-full"
              />
            </div>
          );
        }
        if (textPreviewLanguage(attachment.filename))
          return (
            <TextFilePreview key={attachment.id} attachment={attachment} />
          );
        return <FileCard key={attachment.id} attachment={attachment} />;
      })}
    </div>
  );
}

const maxEmbedImage = { width: 400, height: 240 };

function PlayIcon() {
  return (
    <svg
      width={22}
      height={22}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden
    >
      <path d="M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5z" />
    </svg>
  );
}

// YouTube, Vimeo, Twitch and Spotify links play here once clicked; nothing loads from them before.
function PlayableEmbed({
  embed,
  src,
  height,
}: {
  embed: LinkEmbed;
  src: string;
  height: number | null;
}) {
  const { t } = useTranslation("messageView");
  const [playing, setPlaying] = useState(false);
  const lowData = useLowData();
  const title = embed.title ?? embed.siteName ?? embed.url;
  if (playing) {
    return (
      <iframe
        src={src}
        title={title}
        allow="autoplay; encrypted-media; fullscreen; picture-in-picture; clipboard-write"
        allowFullScreen
        referrerPolicy="strict-origin-when-cross-origin"
        sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
        className={`mt-1 w-full rounded-sm border-0 bg-sunken ${height ? "" : "aspect-video"}`}
        style={height ? { height } : undefined}
      />
    );
  }
  return (
    <button
      type="button"
      aria-label={t("embed.play", { title })}
      onClick={() => setPlaying(true)}
      className={`group/play relative mt-1 flex w-full items-center justify-center overflow-hidden rounded-sm bg-sunken ${height ? "h-20" : "aspect-video"}`}
    >
      {embed.image && !lowData && (
        <img
          src={embed.image.url}
          alt=""
          loading="lazy"
          className="absolute inset-0 size-full object-cover"
        />
      )}
      <span className="relative flex size-12 items-center justify-center rounded-full bg-sunken/85 pl-0.5 text-text group-hover/play:bg-accent group-hover/play:text-accent-fg">
        <PlayIcon />
      </span>
    </button>
  );
}

// In low-data mode a preview's image waits for a click, and the card drops its description.
function DeferredImage({ children }: { children: ReactNode }) {
  const { t } = useTranslation("looks");
  const [shown, setShown] = useState(false);
  const lowData = useLowData();
  if (shown || !lowData) return children;
  return (
    <button
      type="button"
      onClick={() => setShown(true)}
      className="mt-1 w-fit rounded-sm border border-border px-2 py-1 text-xs text-muted hover:bg-hover hover:text-text"
    >
      {t("lowData.showImage")}
    </button>
  );
}

function EmbedCard({ embed }: { embed: LinkEmbed }) {
  const { autoplayGifs } = useMediaAppearance();
  const lowData = useLowData();
  const playable = playableEmbedOf(embed.url, location.hostname);
  const image = playable ? null : embed.image;
  const scale = image
    ? Math.min(
        1,
        maxEmbedImage.width / image.width,
        maxEmbedImage.height / image.height,
      )
    : 1;
  return (
    <div
      className={`flex max-w-md min-w-0 flex-col gap-1 rounded-md border-l-4 border-border bg-surface px-3 py-2 ${playable ? "w-full" : ""}`}
    >
      {embed.siteName && (
        <p className="truncate text-xs text-faint">{embed.siteName}</p>
      )}
      {embed.title && (
        <a
          href={embed.url}
          target="_blank"
          rel="noopener noreferrer nofollow ugc"
          className="line-clamp-2 font-semibold text-text underline decoration-faint underline-offset-2 hover:decoration-text"
        >
          {embed.title}
        </a>
      )}
      {embed.description && !lowData && (
        <p className="line-clamp-3 text-sm text-muted">{embed.description}</p>
      )}
      {playable && (
        <PlayableEmbed
          embed={embed}
          src={playable.src}
          height={playable.height}
        />
      )}
      {image && (
        <DeferredImage>
          <AnimatedImage
            still={!autoplayGifs}
            src={image.url}
            alt=""
            loading="lazy"
            width={Math.round(image.width * scale)}
            height={Math.round(image.height * scale)}
            className="mt-1 max-w-full rounded-sm object-cover"
          />
        </DeferredImage>
      )}
    </div>
  );
}

// Previews of this site's own pages (stored before the API skipped them) only show the bare app name.
export function Embeds({ embeds }: { embeds: LinkEmbed[] }) {
  const { linkPreviews } = useAppearance();
  const shown = linkPreviews
    ? embeds.filter((embed) => !isOwnSiteUrl(embed.url))
    : [];
  if (shown.length === 0) return null;
  return (
    <div className="mt-1 flex flex-col items-start gap-1.5">
      {shown.map((embed) => (
        <EmbedCard key={embed.url} embed={embed} />
      ))}
    </div>
  );
}

const embedLink =
  "text-text underline decoration-faint underline-offset-2 hover:decoration-text";

function EmbedImageView({
  image,
  box,
}: {
  image: EmbedImage;
  box: { width: number; height: number };
}) {
  const scale = Math.min(1, box.width / image.width, box.height / image.height);
  return (
    <DeferredImage>
      <img
        src={image.url}
        alt=""
        loading="lazy"
        width={Math.round(image.width * scale)}
        height={Math.round(image.height * scale)}
        className="max-w-full rounded-sm object-contain"
      />
    </DeferredImage>
  );
}

function RichEmbed({ embed }: { embed: MessageEmbed }) {
  const title = embed.title && (
    <span className="font-semibold">{embed.title}</span>
  );
  const footer = [
    embed.footer?.text,
    embed.timestamp && formatFullDateTime(embed.timestamp),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div
      className="grid w-fit max-w-[min(32rem,100%)] min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 rounded-md border-l-4 bg-surface px-3 py-2.5"
      style={{ borderLeftColor: embed.color ?? "var(--sis-border)" }}
    >
      <div className="flex min-w-0 flex-col gap-1.5">
        {embed.author && (
          <p className="flex min-w-0 items-center gap-2 text-sm font-medium">
            {embed.author.iconUrl && (
              <img
                src={embed.author.iconUrl}
                alt=""
                className="size-6 shrink-0 rounded-full object-cover"
              />
            )}
            {embed.author.url ? (
              <a
                href={embed.author.url}
                target="_blank"
                rel="noopener noreferrer nofollow ugc"
                className={`truncate ${embedLink}`}
              >
                {embed.author.name}
              </a>
            ) : (
              <span className="truncate">{embed.author.name}</span>
            )}
          </p>
        )}
        {title &&
          (embed.url ? (
            <a
              href={embed.url}
              target="_blank"
              rel="noopener noreferrer nofollow ugc"
              className={embedLink}
            >
              {title}
            </a>
          ) : (
            <p>{title}</p>
          ))}
        {embed.description && (
          <div className="text-sm">
            <MessageMarkdown content={embed.description} />
          </div>
        )}
        {embed.fields.length > 0 && (
          <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
            {embed.fields.map((field, i) => (
              <div
                key={i}
                className={`min-w-0 ${field.inline ? "" : "sm:col-span-3"}`}
              >
                <dt className="font-semibold">{field.name}</dt>
                <dd className="min-w-0">
                  <MessageMarkdown content={field.value} />
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      {embed.thumbnail && (
        <div className="row-span-2">
          <EmbedImageView
            image={embed.thumbnail}
            box={{ width: 80, height: 80 }}
          />
        </div>
      )}
      {embed.image && (
        <div className="col-span-2">
          <EmbedImageView image={embed.image} box={maxEmbedImage} />
        </div>
      )}
      {footer && (
        <p className="col-span-2 flex min-w-0 items-center gap-2 text-xs text-faint">
          {embed.footer?.iconUrl && (
            <img
              src={embed.footer.iconUrl}
              alt=""
              className="size-5 shrink-0 rounded-full object-cover"
            />
          )}
          <span className="min-w-0">{footer}</span>
        </p>
      )}
    </div>
  );
}

export function RichEmbeds({ embeds }: { embeds: MessageEmbed[] }) {
  if (embeds.length === 0) return null;
  return (
    <div className="mt-1 flex flex-col items-start gap-1.5">
      {embeds.map((embed, i) => (
        <RichEmbed key={i} embed={embed} />
      ))}
    </div>
  );
}
