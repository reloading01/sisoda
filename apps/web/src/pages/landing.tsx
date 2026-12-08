import { displayNameOf } from '@sisoda/shared';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { useAuthStatus, useMe } from '../api';
import { adsMeasured, openCookiePreferences } from '../consent';
import { currentLanguage, languageNames, languages, saveLanguage, type Language } from '../i18n';
import { BotBadge, Fog, usePageTitle, inputClass } from '../ui';
import { BellIcon, ChevronIcon, HashIcon, LockIcon, ShieldIcon, SpeakerIcon } from '../icons';
import { bigPrimary, bigSecondary, DownloadOptions } from '../components/downloads';
import {
  CameraIcon,
  HangUpIcon,
  HeadphonesIcon,
  MicIcon,
  MicOffIcon,
  ScreenShareIcon,
  TimerIcon,
} from '../voice/icons';

// Everything below the hero copy is decoration drawn from the app's own pieces. It names
// channels and roles but no people: avatars are plain tints and names are bars.

const roleColor = {
  owner: 'var(--sis-accent)',
  admin: 'var(--sis-code-function)',
  moderator: 'var(--sis-code-type)',
  member: 'var(--sis-faint)',
};


function Face({ tint, className = 'size-8', speaking }: { tint: number; className?: string; speaking?: boolean }) {
  return (
    <span
      className={`block shrink-0 rounded-full ${speaking ? 'outline-2 outline-offset-1 outline-success' : ''} ${className}`}
      style={{ background: `var(--sis-tint-${tint})` }}
    />
  );
}

function Bar({ width, color = 'var(--sis-hover)', className = 'h-2' }: { width: string; color?: string; className?: string }) {
  return <span className={`block shrink-0 rounded-full ${className}`} style={{ width, background: color }} />;
}

function Chip({ className, delay = 0, children }: { className: string; delay?: number; children: ReactNode }) {
  return (
    <div
      className={`sis-float absolute z-20 flex h-9 items-center gap-2 rounded-full border border-border bg-raised px-3.5 text-sm font-medium whitespace-nowrap text-text shadow-pop ${className}`}
      style={{ animationDelay: `${delay}s` }}
    >
      {children}
    </div>
  );
}

// Rolling fog where a night scene meets the page; drawn in the page's own background color.
function FogBands({ top }: { top?: boolean }) {
  return (
    <svg
      viewBox="0 0 1440 160"
      preserveAspectRatio="none"
      className={`pointer-events-none absolute inset-x-0 h-24 w-full fill-canvas sm:h-36 ${top ? 'top-0 -scale-y-100' : 'bottom-0'}`}
    >
      <path opacity="0.18" d="M0 62C210 22 430 104 730 64s470-40 710 14v82H0Z" />
      <path opacity="0.45" d="M0 100c290-38 520 34 860-2s400-12 580 14v48H0Z" />
      <path d="M0 132c270-22 590 24 900 0s360-8 540 8v20H0Z" />
    </svg>
  );
}

// A small landscape in fog, used for camera tiles and the shared photo.
function FogPicture({ className }: { className: string }) {
  const id = useId();
  return (
    <svg viewBox="0 0 160 100" preserveAspectRatio="xMidYMid slice" className={className}>
      <defs>
        <linearGradient id={`${id}sky`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: 'var(--sis-tint-0)' }} />
          <stop offset="1" style={{ stopColor: 'var(--sis-raised)' }} />
        </linearGradient>
      </defs>
      <rect width="160" height="100" fill={`url(#${id}sky)`} />
      <circle cx="112" cy="34" r="22" className="fill-accent" opacity="0.18" />
      <circle cx="112" cy="34" r="7" className="fill-accent" />
      <path d="M0 64 30 46l22 12 26-20 30 22 22-10 30 16v34H0Z" className="fill-canvas" opacity="0.7" />
      <rect y="58" width="160" height="12" className="fill-text" opacity="0.08" />
      <path d="M0 78 24 66l30 10 34-14 28 12 24-8 20 8v26H0Z" className="fill-surface" />
      <path d="M0 92c40-8 80 4 120-2s30-2 40 0v10H0Z" className="fill-sunken" />
    </svg>
  );
}

function Phone({ className, children }: { className: string; children: ReactNode }) {
  return (
    <div className={`rounded-[2rem] bg-sunken p-1.5 shadow-[0_30px_60px_-15px_rgb(0_0_0/0.7)] ring-1 ring-border ${className}`}>
      <div className="relative flex aspect-[9/19] flex-col overflow-hidden rounded-[1.6rem] bg-canvas">
        <span className="absolute top-2 left-1/2 z-10 h-3.5 w-12 -translate-x-1/2 rounded-full bg-sunken" />
        {children}
      </div>
    </div>
  );
}

function Category({ children }: { children: ReactNode }) {
  return (
    <p className="mt-3 flex items-center gap-1 px-1 text-[0.6875rem] font-semibold tracking-wide whitespace-nowrap text-faint uppercase">
      <ChevronIcon open />
      {children}
    </p>
  );
}

function ChannelRow({ name, active, unread }: { name: string; active?: boolean; unread?: boolean }) {
  return (
    <p
      className={`flex h-8 items-center gap-1.5 rounded-md px-2 ${
        active ? 'bg-accent-soft font-medium text-text' : unread ? 'font-semibold text-text' : 'text-muted'
      }`}
    >
      <span className="text-faint">
        <HashIcon />
      </span>
      <span className="truncate">{name}</span>
    </p>
  );
}

function VoiceRow({ name }: { name: string }) {
  return (
    <p className="flex h-8 items-center gap-1.5 rounded-md px-2 text-muted">
      <span className="text-faint">
        <SpeakerIcon />
      </span>
      <span className="truncate">{name}</span>
    </p>
  );
}

function RoomMember({ tint, width, speaking, muted }: { tint: number; width: string; speaking?: boolean; muted?: boolean }) {
  return (
    <p className="flex h-7 items-center gap-2 pl-8 text-faint">
      <Face tint={tint} className="size-5" speaking={speaking} />
      <Bar width={width} color={speaking ? 'var(--sis-muted)' : 'var(--sis-hover)'} />
      {muted && (
        <span className="ml-auto pr-1">
          <MicOffIcon size={14} />
        </span>
      )}
    </p>
  );
}

function Message({
  tint,
  role,
  nameWidth,
  time,
  highlight,
  children,
}: {
  tint: number;
  role: keyof typeof roleColor;
  nameWidth: string;
  time: string;
  highlight?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`flex gap-3 px-4 py-1.5 ${highlight ? 'border-l-2 border-accent bg-accent-soft pl-[14px]' : ''}`}>
      <Face tint={tint} className="mt-0.5 size-9" />
      <div className="min-w-0 flex-1">
        <div className="flex h-5 items-center gap-2">
          <Bar width={nameWidth} color={roleColor[role]} className="h-2.5" />
          <span className="text-xs text-faint">{time}</span>
        </div>
        <div className="mt-0.5 text-sm leading-snug text-text">{children}</div>
      </div>
    </div>
  );
}

function Mention({ children }: { children: ReactNode }) {
  return <span className="rounded-sm bg-accent-soft px-0.5 font-medium text-text">{children}</span>;
}

function ServerRail({ compact }: { compact?: boolean }) {
  const size = compact ? 'size-8 rounded-[10px]' : 'size-9 rounded-xl';
  return (
    <div className={`flex shrink-0 flex-col items-center gap-2 bg-sunken py-3 ${compact ? 'w-11 pt-8' : 'w-14'}`}>
      <span className={`flex items-center justify-center bg-raised ${size}`}>
        <span className="sis-logo sis-logo-mark size-1/2 text-muted" />
      </span>
      <span className="h-px w-6 bg-border" />
      {[1, 3, 0, 2].map((tint, i) => (
        <span key={tint} className="relative">
          {i === 0 && <span className="absolute top-1/2 -left-2.5 h-6 w-1 -translate-y-1/2 rounded-r-full bg-accent" />}
          <span className={`flex items-center justify-center text-sm font-semibold text-white ${size}`} style={{ background: `var(--sis-tint-${tint})` }}>
            {i === 0 && 'S'}
          </span>
          {i === 2 && (
            <span className="absolute -right-1 -bottom-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-accent px-1 text-[11px] font-bold text-accent-fg ring-[3px] ring-sunken">
              2
            </span>
          )}
        </span>
      ))}
    </div>
  );
}

function ChannelList({ className = '' }: { className?: string }) {
  const { t } = useTranslation(['common', 'voice']);
  return (
    <div className={`shrink-0 flex-col bg-surface text-sm ${className}`}>
      <p className="flex h-11 shrink-0 items-center justify-between border-b border-border px-3 font-semibold">
        Sisat
        <span className="text-faint">
          <ChevronIcon open />
        </span>
      </p>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-2 pb-2">
        <Category>{t('landing.scene.textChannels')}</Category>
        <ChannelRow name={t('landing.scene.channels.news')} />
        <ChannelRow name={t('landing.scene.channels.general')} active />
        <ChannelRow name={t('landing.scene.channels.games')} unread />
        <ChannelRow name={t('landing.scene.channels.links')} />
        <Category>{t('landing.scene.voiceChannels')}</Category>
        <VoiceRow name={t('landing.scene.rooms.lounge')} />
        <RoomMember tint={1} width="55%" speaking />
        <RoomMember tint={4} width="40%" muted />
        <RoomMember tint={2} width="48%" />
        <VoiceRow name={t('landing.scene.rooms.games')} />
      </div>
      <div className="flex items-center gap-2 border-t border-border bg-sunken/60 px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold text-success">{t('voice:panel.connected')}</p>
          <p className="truncate text-xs text-faint">{t('landing.scene.rooms.lounge')} / Sisat</p>
        </div>
        <span className="flex size-7 items-center justify-center rounded-md text-muted">
          <HangUpIcon />
        </span>
      </div>
    </div>
  );
}

function Composer({ channel }: { channel: string }) {
  const { t } = useTranslation();
  return (
    <div className="px-4 pt-1 pb-4">
      <p className="flex h-10 items-center rounded-lg border border-border bg-surface px-3 text-sm text-faint">
        <span className="truncate">{t('chat.placeholder', { name: channel })}</span>
      </p>
    </div>
  );
}

function Chat({ className = '' }: { className?: string }) {
  const { t } = useTranslation();
  const channel = t('landing.scene.channels.general');
  return (
    <div className={`flex min-w-0 flex-1 flex-col bg-canvas ${className}`}>
      <p className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4 text-sm">
        <span className="text-faint">
          <HashIcon />
        </span>
        <span className="font-semibold">{channel}</span>
        <span className="hidden h-4 w-px bg-border sm:block" />
        <span className="hidden truncate text-faint sm:block">{t('landing.scene.topic')}</span>
      </p>
      <div className="flex min-h-0 flex-1 flex-col justify-end gap-1 overflow-hidden pb-2">
        <Message tint={1} role="admin" nameWidth="4.5rem" time="20:41">
          {t('landing.scene.messages.plan')}
        </Message>
        <Message tint={3} role="member" nameWidth="3.5rem" time="20:43">
          {t('landing.scene.messages.reply')}
        </Message>
        <Message tint={0} role="moderator" nameWidth="5rem" time="20:47" highlight>
          <Mention>@here</Mention> {t('landing.scene.messages.event')}
        </Message>
        <Message tint={2} role="member" nameWidth="4rem" time="20:52">
          <span className="text-muted">{t('landing.scene.messages.photo')}</span>
          <FogPicture className="mt-1.5 block h-28 w-48 rounded-lg sm:h-32 sm:w-56" />
        </Message>
      </div>
      <Composer channel={channel} />
    </div>
  );
}

function MemberGroup({ role, children }: { role: keyof typeof roleColor; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <>
      <p className="mt-3 px-1 text-[0.6875rem] font-semibold tracking-wide text-faint uppercase first:mt-1">
        {t(`landing.scene.roles.${role}`)}
      </p>
      {children}
    </>
  );
}

function MemberRow({ tint, width, color, presence = 'bg-success', away }: { tint: number; width: string; color: string; presence?: string; away?: boolean }) {
  return (
    <p className={`flex h-9 items-center gap-2 px-1 ${away ? 'opacity-45' : ''}`}>
      <span className="relative">
        <Face tint={tint} className="size-7" />
        {!away && <span className={`absolute -right-0.5 -bottom-0.5 size-3 rounded-full ring-[3px] ring-surface ${presence}`} />}
      </span>
      <Bar width={width} color={color} />
    </p>
  );
}

function MemberList({ className = '' }: { className?: string }) {
  return (
    <div className={`shrink-0 flex-col border-l border-border bg-surface p-2 ${className}`}>
      <MemberGroup role="owner">
        <MemberRow tint={3} width="60%" color={roleColor.owner} />
      </MemberGroup>
      <MemberGroup role="moderator">
        <MemberRow tint={0} width="70%" color={roleColor.moderator} />
        <MemberRow tint={5} width="50%" color={roleColor.moderator} presence="bg-warning" />
      </MemberGroup>
      <MemberGroup role="member">
        <MemberRow tint={1} width="55%" color="var(--sis-muted)" presence="bg-danger" />
        <MemberRow tint={2} width="45%" color="var(--sis-muted)" />
        <MemberRow tint={4} width="62%" color="var(--sis-muted)" away />
      </MemberGroup>
    </div>
  );
}

function ControlButton({ children, tone = 'bg-raised text-text', className = 'size-11' }: { children: ReactNode; tone?: string; className?: string }) {
  return <span className={`flex items-center justify-center rounded-full ${tone} ${className}`}>{children}</span>;
}

function VoiceTile({ children, speaking, className = '' }: { children: ReactNode; speaking?: boolean; className?: string }) {
  return (
    <div className={`relative flex items-center justify-center overflow-hidden rounded-lg bg-surface ${className}`}>
      {children}
      {speaking && <span className="pointer-events-none absolute inset-0 rounded-lg ring-3 ring-success ring-inset" />}
    </div>
  );
}

function TileName({ width }: { width: string }) {
  return (
    <span className="absolute bottom-1.5 left-1.5 flex h-5 items-center rounded-full bg-sunken/75 px-2">
      <Bar width={width} color="var(--sis-muted)" className="h-1.5" />
    </span>
  );
}

function PhoneVoiceRoom() {
  const { t } = useTranslation();
  return (
    <>
      <p className="flex h-14 shrink-0 items-end gap-1.5 border-b border-border px-3 pb-2 text-xs font-semibold">
        <span className="text-faint [&_svg]:size-3.5">
          <SpeakerIcon />
        </span>
        <span className="truncate">{t('landing.scene.rooms.lounge')}</span>
      </p>
      <div className="grid flex-1 grid-cols-2 content-center gap-1.5 p-2">
        <VoiceTile speaking className="aspect-[3/4]">
          <Face tint={1} className="size-10" />
          <TileName width="1.75rem" />
        </VoiceTile>
        <VoiceTile className="aspect-[3/4]">
          <FogPicture className="absolute inset-0 size-full" />
          <TileName width="2.25rem" />
        </VoiceTile>
        <VoiceTile className="aspect-[3/4]">
          <Face tint={4} className="size-10" />
          <span className="absolute top-1.5 right-1.5 text-danger">
            <MicOffIcon size={12} />
          </span>
          <TileName width="1.5rem" />
        </VoiceTile>
        <VoiceTile className="aspect-[3/4]">
          <Face tint={2} className="size-10" />
          <TileName width="2rem" />
        </VoiceTile>
      </div>
      <div className="flex shrink-0 justify-center gap-1.5 pb-5 [&_svg]:size-3.5">
        <ControlButton className="size-7">
          <MicIcon size={14} />
        </ControlButton>
        <ControlButton className="size-7">
          <HeadphonesIcon size={14} />
        </ControlButton>
        <ControlButton className="size-7">
          <CameraIcon />
        </ControlButton>
        <ControlButton className="size-7" tone="bg-danger text-accent-fg">
          <HangUpIcon />
        </ControlButton>
      </div>
    </>
  );
}

function HeroVisual() {
  const { t } = useTranslation(['common', 'voice']);
  return (
    <div aria-hidden="true" className="relative z-10 mx-auto w-full max-w-3xl pb-10 lg:max-w-none lg:pb-0">
      <span className="absolute -top-24 left-[8%] size-[26rem] rounded-full bg-accent/20 blur-3xl" />
      <div className="relative overflow-hidden rounded-xl border border-border bg-canvas shadow-[0_40px_90px_-20px_rgb(0_0_0/0.75)] sm:w-[90%] lg:w-[94%]">
        <div className="flex h-7 items-center gap-1.5 border-b border-border bg-sunken px-3">
          <span className="size-2.5 rounded-full bg-hover" />
          <span className="size-2.5 rounded-full bg-hover" />
          <span className="size-2.5 rounded-full bg-hover" />
        </div>
        <div className="flex h-[300px] sm:h-[400px] xl:h-[440px]">
          <ServerRail />
          <ChannelList className="hidden w-48 sm:flex" />
          <Chat />
          <MemberList className="hidden w-40 xl:flex" />
        </div>
      </div>
      <Phone className="absolute -right-1 -bottom-16 hidden w-[26%] max-w-[176px] sm:block lg:-right-5">
        <PhoneVoiceRoom />
      </Phone>
      <Chip className="-top-4 left-[6%] sm:left-[22%]" delay={-1}>
        <span className="size-2 rounded-full bg-success" />
        {t('voice:panel.connected')}
      </Chip>
      <Chip className="top-[52%] -left-5 hidden sm:flex" delay={-3}>
        <span className="text-accent [&_svg]:size-4">
          <BellIcon />
        </span>
        <Mention>@here</Mention>
      </Chip>
      <Chip className="right-[6%] -bottom-5 sm:right-auto sm:left-[34%]" delay={-5}>
        <span className="font-mono text-accent">/{t('landing.scene.command')}</span>
        <span className="text-muted">{t('landing.scene.commandHint')}</span>
      </Chip>
      <Chip className="-top-4 right-[12%] hidden md:flex" delay={-2}>
        <span className="size-2.5 rounded-full" style={{ background: roleColor.moderator }} />
        {t('landing.scene.roles.moderator')}
      </Chip>
    </div>
  );
}

function SceneCard({ className = '', children }: { className?: string; children: ReactNode }) {
  return (
    <div className={`relative z-10 rounded-2xl border border-border bg-canvas shadow-[0_30px_70px_-25px_rgb(0_0_0/0.8)] ${className}`}>
      {children}
    </div>
  );
}

function VoiceScene() {
  const { t } = useTranslation();
  const code = [
    ['var(--sis-code-keyword)', '18%', 'var(--sis-code-function)', '34%'],
    ['var(--sis-code-type)', '26%', 'var(--sis-code-string)', '40%'],
    ['var(--sis-code-comment)', '52%'],
    ['var(--sis-code-keyword)', '14%', 'var(--sis-code-number)', '12%', 'var(--sis-code-attr)', '22%'],
    ['var(--sis-code-function)', '30%', 'var(--sis-code-string)', '28%'],
    ['var(--sis-code-comment)', '44%'],
    ['var(--sis-code-keyword)', '20%', 'var(--sis-code-type)', '24%'],
    ['var(--sis-code-attr)', '16%', 'var(--sis-code-string)', '36%'],
  ];
  return (
    <>
      <SceneCard className="w-full max-w-lg p-3">
        <p className="flex items-center gap-2 px-1 pb-3 text-sm font-semibold">
          <span className="text-faint">
            <SpeakerIcon />
          </span>
          {t('landing.scene.rooms.games')}
        </p>
        <div className="grid grid-cols-2 gap-2">
          <VoiceTile className="col-span-2 aspect-[16/7] bg-sunken">
            <div className="absolute inset-2 flex flex-col gap-2 rounded-md bg-surface p-3">
              {code.map((line, i) => (
                <span key={i} className="flex gap-1.5" style={{ paddingLeft: `${(i % 3) * 0.75}rem` }}>
                  {Array.from({ length: line.length / 2 }, (_, j) => (
                    <Bar key={j} width={line[j * 2 + 1]!} color={line[j * 2]} className="h-1.5" />
                  ))}
                </span>
              ))}
            </div>
            <TileName width="2.5rem" />
            <span className="absolute top-2 right-2 flex size-6 items-center justify-center rounded-full bg-sunken/75 text-text [&_svg]:size-3.5">
              <ScreenShareIcon />
            </span>
          </VoiceTile>
          <VoiceTile speaking className="aspect-video">
            <Face tint={1} className="size-14" />
            <TileName width="2rem" />
          </VoiceTile>
          <VoiceTile className="aspect-video">
            <FogPicture className="absolute inset-0 size-full" />
            <TileName width="2.75rem" />
          </VoiceTile>
        </div>
        <div className="mt-3 flex justify-center gap-2">
          <ControlButton>
            <MicIcon />
          </ControlButton>
          <ControlButton>
            <HeadphonesIcon />
          </ControlButton>
          <ControlButton>
            <CameraIcon />
          </ControlButton>
          <ControlButton>
            <ScreenShareIcon />
          </ControlButton>
          <ControlButton tone="bg-danger text-accent-fg" className="h-11 w-14">
            <HangUpIcon />
          </ControlButton>
        </div>
      </SceneCard>
      <Chip className="top-[9%] right-[6%]" delay={-2}>
        <span className="text-danger">
          <MicOffIcon size={16} />
        </span>
        {t('landing.scene.muted')}
      </Chip>
    </>
  );
}

function SwitchMark({ on }: { on: boolean }) {
  return (
    <span className={`flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 ${on ? 'bg-text' : 'bg-field-border'}`}>
      <span className={`size-4 rounded-full ${on ? 'translate-x-4 bg-sunken' : 'bg-text'}`} />
    </span>
  );
}

function RolesScene() {
  const { t } = useTranslation();
  const roles = ['owner', 'admin', 'moderator', 'member'] as const;
  const permissions = [
    ['MANAGE_MESSAGES', true],
    ['MODERATE_MEMBERS', true],
    ['MUTE_MEMBERS', true],
    ['KICK_MEMBERS', true],
    ['BAN_MEMBERS', false],
    ['MANAGE_CHANNELS', false],
  ] as const;
  return (
    <>
      <SceneCard className="flex w-full max-w-lg overflow-hidden">
        <div className="hidden w-40 shrink-0 flex-col gap-0.5 border-r border-border bg-surface p-2 text-sm sm:flex">
          {roles.map((role) => (
            <p
              key={role}
              className={`flex h-8 items-center gap-2 rounded-md px-2 ${role === 'moderator' ? 'bg-hover text-text' : 'text-muted'}`}
            >
              <span className="size-2.5 shrink-0 rounded-full" style={{ background: roleColor[role] }} />
              <span className="truncate">{t(`landing.scene.roles.${role}`)}</span>
            </p>
          ))}
        </div>
        <div className="min-w-0 flex-1 p-4">
          <p className="flex items-center gap-2 font-semibold">
            <span className="size-3 rounded-full" style={{ background: roleColor.moderator }} />
            {t('landing.scene.roles.moderator')}
          </p>
          <p className="mt-4 text-[0.6875rem] font-semibold tracking-wide text-faint uppercase">{t('permissions.groups.moderation')}</p>
          <div className="mt-1 flex flex-col">
            {permissions.map(([key, on]) => (
              <p key={key} className="flex h-10 items-center justify-between gap-3 border-b border-border text-sm last:border-b-0">
                <span className="truncate">{t(`permissions.${key}.label`)}</span>
                <SwitchMark on={on} />
              </p>
            ))}
          </div>
        </div>
      </SceneCard>
      <Chip className="top-[6%] right-[6%]" delay={-3}>
        <span className="text-accent">
          <TimerIcon />
        </span>
        {t('landing.scene.slowMode')}
      </Chip>
    </>
  );
}

function MobileScene() {
  const { t } = useTranslation();
  return (
    <>
      <Phone className="relative z-10 w-[min(15.5rem,70%)]">
        <div className="flex min-h-0 flex-1 flex-col pt-8">
          <Chat />
        </div>
        <span className="absolute inset-0 bg-sunken/65" />
        <div className="absolute inset-y-0 left-0 flex w-[84%] bg-sunken shadow-pop">
          <ServerRail compact />
          <ChannelList className="flex min-w-0 flex-1 rounded-tl-xl pt-6" />
        </div>
      </Phone>
      <Chip className="right-[6%] bottom-[8%]" delay={-1}>
        <span className="sis-logo sis-logo-mark block size-4 text-accent" />
        {t('landing.scene.installed')}
      </Chip>
    </>
  );
}

function DeveloperScene() {
  const { t } = useTranslation();
  const command = t('landing.scene.command');
  return (
    <>
      <SceneCard className="w-full max-w-lg py-3">
        <div className="flex items-center gap-1.5 pl-[3.75rem] text-xs text-faint">
          <Face tint={2} className="size-4" />
          <Bar width="2.5rem" color="var(--sis-muted)" className="h-1.5" />
          <span>{t('landing.scene.used', { command })}</span>
        </div>
        <div className="flex gap-3 px-4 pt-1">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-raised">
            <span className="sis-logo sis-logo-mark size-5 text-accent" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex h-5 items-center gap-2">
              <Bar width="3rem" color="var(--sis-text)" className="h-2.5" />
              <BotBadge />
              <span className="text-xs text-faint">21:02</span>
            </div>
            <div className="mt-1.5 max-w-sm rounded-md border-l-4 border-accent bg-surface p-3">
              <p className="font-semibold">{t('landing.scene.embedTitle')}</p>
              <dl className="mt-2 grid grid-cols-2 gap-2 text-sm">
                <div>
                  <dt className="font-semibold">{t('landing.scene.dice')}</dt>
                  <dd className="font-mono text-muted">4 · 5</dd>
                </div>
                <div>
                  <dt className="font-semibold">{t('landing.scene.total')}</dt>
                  <dd className="font-mono text-muted">9</dd>
                </div>
              </dl>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <span className="inline-flex h-8 items-center rounded-md bg-accent px-3 text-sm font-medium text-accent-fg">
                {t('landing.scene.again')}
              </span>
              <span className="inline-flex h-8 items-center rounded-md border border-border bg-raised px-3 text-sm font-medium">
                {t('landing.scene.share')}
              </span>
            </div>
          </div>
        </div>
        <div className="mx-4 mt-4 rounded-lg border border-border bg-raised p-1 shadow-pop">
          <p className="flex h-9 items-center gap-2 rounded-md bg-hover px-2 text-sm">
            <span className="font-mono text-accent">/{command}</span>
            <span className="truncate text-muted">{t('landing.scene.commandHint')}</span>
          </p>
        </div>
        <p className="mx-4 mt-2 flex h-10 items-center rounded-lg border border-border bg-surface px-3 font-mono text-sm">
          /{command}
          <span className="ml-px h-4 w-px bg-text" />
        </p>
      </SceneCard>
    </>
  );
}

function PrivacyScene() {
  const { t } = useTranslation();
  const rows = [
    { title: t('account.exportTitle'), hint: t('account.exportHint'), action: t('account.export'), danger: false },
    { title: t('account.deleteTitle'), hint: t('account.deleteHint'), action: t('account.deleteTitle'), danger: true },
  ];
  return (
    <>
      <SceneCard className="w-full max-w-lg overflow-hidden">
        <p className="flex h-11 items-center gap-2 border-b border-border px-4 font-semibold">
          <span className="text-accent">
            <ShieldIcon />
          </span>
          {t('landing.scene.privacyTitle')}
        </p>
        <ul className="flex flex-col divide-y divide-border px-4 pb-16 sm:pb-12">
          {rows.map((row) => (
            <li key={row.title} className="flex items-center gap-4 py-3.5">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{row.title}</span>
                <span className="block text-xs text-muted">{row.hint}</span>
              </span>
              <span
                className={`shrink-0 rounded-md border px-3 py-1.5 text-xs font-medium ${
                  row.danger ? 'border-danger text-danger' : 'border-border bg-raised text-text'
                }`}
              >
                {row.action}
              </span>
            </li>
          ))}
        </ul>
      </SceneCard>
      <Chip className="top-[8%] left-[6%]" delay={-4}>
        <span className="text-success">
          <LockIcon />
        </span>
        {t('landing.scene.encrypted')}
      </Chip>
      <Chip className="right-[8%] bottom-[10%]" delay={-2}>
        <span className="size-2 rounded-full bg-success" />
        {t('landing.scene.kvkk')}
      </Chip>
    </>
  );
}

const sections = [
  { key: 'voice', Scene: VoiceScene, tint: 1, lantern: 'top-[-10%] right-[5%] size-80' },
  { key: 'roles', Scene: RolesScene, tint: 0, lantern: 'bottom-[-15%] left-[10%] size-72' },
  { key: 'mobile', Scene: MobileScene, tint: 2, lantern: 'top-[20%] left-[25%] size-80' },
  { key: 'developers', Scene: DeveloperScene, tint: 0, lantern: 'top-[-20%] left-[-5%] size-80' },
  { key: 'privacy', Scene: PrivacyScene, tint: 3, lantern: 'bottom-[-10%] right-[10%] size-80' },
] as const;

function DownloadSection() {
  const { t } = useTranslation();
  return (
    <section id="download" aria-labelledby="landing-download" className="mx-auto max-w-[88rem] scroll-mt-20 px-4 pb-24 sm:px-6">
      <h2 id="landing-download" className="text-[clamp(2rem,3.6vw,3.25rem)] leading-[1] font-extrabold tracking-[-0.03em]">
        {t('landing.download.title')}
      </h2>
      <p className="mt-4 max-w-2xl text-lg text-muted">{t('landing.download.body')}</p>
      <DownloadOptions />
    </section>
  );
}

export function Landing() {
  const { t } = useTranslation();
  const me = useMe();
  const status = useAuthStatus();
  const user = me.data;
  // Until the session is known no button shows, so signed-in visitors never see "Log in" flash by.
  const known = !me.isPending;
  const inviteOnly = !user && status.data && !status.data.registrationOpen && !status.data.needsSetup;
  const top = useRef<HTMLDivElement>(null);
  const { search, pathname } = useLocation();
  usePageTitle(t(pathname === '/download' ? 'landing.download.title' : 'seo.home'));
  useEffect(() => {
    if (pathname === '/download') document.getElementById('download')?.scrollIntoView();
  }, [pathname]);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setScrolled(!entry!.isIntersecting));
    observer.observe(top.current!);
    return () => observer.disconnect();
  }, []);

  const ctas = (
    <div className="flex min-h-12 flex-wrap items-center gap-3">
      {known &&
        (user ? (
          <>
            <Link to="/app" className={bigPrimary}>
              {t('landing.open')}
            </Link>
            <span className="text-sm text-muted">{t('landing.signedInAs', { name: displayNameOf(user) })}</span>
          </>
        ) : (
          <>
            {/* The ad click id in the query has to reach /register for the sign-up to be credited. */}
            <Link to={{ pathname: '/register', search }} className={bigPrimary}>
              {t('landing.register')}
            </Link>
            <Link to="/login" className={bigSecondary}>
              {t('landing.login')}
            </Link>
          </>
        ))}
    </div>
  );

  return (
    <div className="relative h-full overflow-x-hidden overflow-y-auto bg-canvas">
      <div ref={top} aria-hidden="true" className="absolute top-0 h-8 w-px" />
      <header
        className={`sis-night sticky top-0 z-30 -mb-16 h-16 border-b transition-colors duration-200 ${
          scrolled ? 'border-border bg-sunken' : 'border-transparent bg-transparent'
        }`}
      >
        <div className="mx-auto flex h-full max-w-[88rem] items-center gap-3 px-4 text-text sm:gap-6 sm:px-6">
          <Link to="/" className="flex items-center gap-2">
            <span className="sis-logo sis-logo-mark block size-7" />
            <span className="text-lg font-bold tracking-tight">{t('common.appName')}</span>
          </Link>
          <nav aria-label={t('landing.nav.label')} className="ml-auto flex items-center gap-1 sm:gap-2">
            <a href="#features" className="hidden rounded-md px-3 py-1.5 text-sm font-medium text-muted hover:text-text sm:block">
              {t('landing.nav.features')}
            </a>
            <Link to="/download" className="rounded-md px-3 py-1.5 text-sm font-medium text-muted hover:text-text">
              {t('landing.nav.download')}
            </Link>
            <Link to="/developers/docs" className="hidden rounded-md px-3 py-1.5 text-sm font-medium text-muted hover:text-text sm:block">
              {t('landing.nav.developers')}
            </Link>
            {known && (
              <Link
                to={user ? '/app' : '/login'}
                className="ml-1 inline-flex h-9 items-center rounded-full bg-text px-4 text-sm font-semibold text-sunken hover:bg-white"
              >
                {t(user ? 'landing.nav.openApp' : 'landing.nav.login')}
              </Link>
            )}
          </nav>
        </div>
      </header>

      <main>
        <section aria-labelledby="landing-title" className="relative">
          <div className="sis-night relative overflow-hidden bg-sunken text-text">
            <div aria-hidden="true" className="sis-specks absolute inset-x-0 top-0 h-2/3" />
            <div aria-hidden="true">
              <Fog lantern="top-[30%] right-[20%] size-[34rem] opacity-60" />
            </div>
            <div className="relative mx-auto grid max-w-[88rem] items-center gap-14 px-4 pt-28 pb-32 sm:px-6 sm:pt-36 sm:pb-44 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-8 lg:pb-52">
              <div className="relative z-10">
                <h1
                  id="landing-title"
                  className="text-[clamp(2.75rem,5.4vw,5rem)] leading-[0.95] font-extrabold tracking-[-0.035em] text-balance"
                >
                  <Trans i18nKey="landing.headline" components={{ warm: <span className="text-accent" /> }} />
                </h1>
                <p className="mt-6 max-w-md text-[1.1875rem] leading-relaxed text-muted">{t('landing.lead')}</p>
                <div className="mt-9">{ctas}</div>
                {inviteOnly && <p className="mt-3 max-w-md text-sm text-muted">{t('landing.inviteOnly')}</p>}
              </div>
              <HeroVisual />
            </div>
          </div>
          <FogBands />
        </section>

        <div id="features" className="mx-auto flex max-w-[88rem] scroll-mt-20 flex-col gap-6 px-4 pt-8 pb-24 sm:px-6 lg:gap-8">
          {sections.map(({ key, Scene, tint, lantern }, i) => (
            <section
              key={key}
              aria-labelledby={`landing-${key}`}
              className="sis-reveal grid items-center gap-8 rounded-[2rem] bg-surface p-3 sm:p-4 lg:grid-cols-2 lg:gap-14 lg:p-5"
            >
              <div
                aria-hidden="true"
                className={`sis-night relative flex min-h-[22rem] items-center justify-center overflow-hidden rounded-[1.5rem] bg-sunken p-6 text-text sm:min-h-[28rem] sm:p-10 ${
                  i % 2 ? 'lg:order-2' : ''
                }`}
              >
                <Fog tint={tint} lantern={lantern} />
                <Scene />
              </div>
              <div className="px-3 pb-6 sm:px-6 lg:px-6 lg:py-10">
                <h2
                  id={`landing-${key}`}
                  className="text-[clamp(2rem,3.6vw,3.25rem)] leading-[1] font-extrabold tracking-[-0.03em] text-balance"
                >
                  {t(`landing.sections.${key}.title`)}
                </h2>
                <p className="mt-5 max-w-md text-lg leading-relaxed text-muted">{t(`landing.sections.${key}.body`)}</p>
                {key === 'developers' && (
                  <Link to="/developers/docs" className={`${bigSecondary} mt-7`}>
                    {t('landing.sections.developers.link')}
                  </Link>
                )}
              </div>
            </section>
          ))}
        </div>

        <DownloadSection />

        <section aria-labelledby="landing-closing" className="relative">
          <div className="sis-night relative overflow-hidden bg-sunken text-text">
            <div aria-hidden="true" className="sis-specks absolute inset-0" />
            <div aria-hidden="true">
              <Fog lantern="top-[35%] left-1/2 size-[30rem] -translate-x-1/2 opacity-70" />
              <span className="absolute inset-x-0 bottom-0 h-40 bg-linear-to-b from-transparent to-sunken" />
            </div>
            <div className="relative mx-auto flex max-w-3xl flex-col items-center px-4 pt-40 pb-28 text-center sm:px-6 sm:pt-52 sm:pb-36">
              <span className="sis-logo sis-logo-mark block size-14 text-accent" aria-hidden="true" />
              <h2
                id="landing-closing"
                className="mt-6 text-[clamp(2.25rem,5vw,4.25rem)] leading-[0.98] font-extrabold tracking-[-0.035em] text-balance"
              >
                {t('landing.closing.title')}
              </h2>
              <p className="mt-5 text-[1.1875rem] text-muted">{t('landing.closing.body')}</p>
              <div className="mt-9 flex justify-center">{ctas}</div>
            </div>
          </div>
          <FogBands top />
        </section>
      </main>

      <footer className="sis-night bg-sunken text-text">
        <div className="mx-auto flex max-w-[88rem] flex-col gap-6 border-t border-border px-4 py-8 text-sm sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex items-center gap-2">
            <span className="sis-logo sis-logo-mark block size-6 text-muted" aria-hidden="true" />
            <span className="font-bold">{t('common.appName')}</span>
          </div>
          <nav aria-label={t('landing.footer.label')} className="flex flex-wrap gap-x-6 gap-y-2">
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
            <Link to="/support" className="text-muted hover:text-text">
              {t('landing.footer.support')}
            </Link>
            {adsMeasured && (
              <button type="button" className="text-left text-muted hover:text-text" onClick={openCookiePreferences}>
                {t('cookies.preferences')}
              </button>
            )}
            <Link to="/download" className="text-muted hover:text-text">
              {t('landing.nav.download')}
            </Link>
            <Link to="/developers/docs" className="text-muted hover:text-text">
              {t('landing.footer.developers')}
            </Link>
          </nav>
          <label className="flex items-center gap-2 self-start text-muted sm:self-auto">
            {t('landing.footer.language')}
            <select
              value={currentLanguage()}
              onChange={(e) => saveLanguage(e.target.value as Language)}
              className={inputClass}
            >
              {languages.map((option) => (
                <option key={option} value={option} lang={option}>
                  {languageNames[option]}
                </option>
              ))}
            </select>
          </label>
        </div>
      </footer>
    </div>
  );
}
