import type { VoiceActivity } from '@sisoda/shared';

const iconProps = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} as const;

export function MicIcon({ size = 18 }: { size?: number }) {
  return (
    <svg {...iconProps} width={size} height={size}>
      <path d="M12 19v3" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <rect x="9" y="2" width="6" height="13" rx="3" />
    </svg>
  );
}

export function MicOffIcon({ size = 18 }: { size?: number }) {
  return (
    <svg {...iconProps} width={size} height={size}>
      <path d="M12 19v3" />
      <path d="M15 9.34V5a3 3 0 0 0-5.68-1.33" />
      <path d="M16.95 16.95A7 7 0 0 1 5 12v-2" />
      <path d="M18.89 13.23A7 7 0 0 0 19 12v-2" />
      <path className="sis-slash" pathLength={1} d="m2 2 20 20" />
      <path d="M9 9v3a3 3 0 0 0 5.12 2.12" />
    </svg>
  );
}

export function HeadphonesIcon({ size = 18 }: { size?: number }) {
  return (
    <svg {...iconProps} width={size} height={size}>
      <path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3" />
    </svg>
  );
}

export function HeadphonesOffIcon({ size = 18 }: { size?: number }) {
  return (
    <svg {...iconProps} width={size} height={size}>
      <path d="M21 14h-1.343" />
      <path d="M9.128 3.47A9 9 0 0 1 21 12v3.343" />
      <path className="sis-slash" pathLength={1} d="m2 2 20 20" />
      <path d="M20.414 20.414A2 2 0 0 1 19 21h-1a2 2 0 0 1-2-2v-3" />
      <path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 2.636-6.364" />
    </svg>
  );
}

export function HangUpIcon() {
  return (
    <svg {...iconProps} width={18} height={18}>
      <path d="M10.1 13.9a14 14 0 0 0 3.732 2.668 1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2 18 18 0 0 1-12.728-5.272" />
      <path d="M22 2 2 22" />
      <path d="M4.76 13.582A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 .244.473" />
    </svg>
  );
}

export function ChatIcon() {
  return (
    <svg {...iconProps} width={18} height={18}>
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}

export function CameraIcon({ size = 18 }: { size?: number }) {
  return (
    <svg {...iconProps} width={size} height={size}>
      <path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5" />
      <rect x="2" y="6" width="14" height="12" rx="2" />
    </svg>
  );
}

export function CameraOffIcon() {
  return (
    <svg {...iconProps} width={18} height={18}>
      <path d="M10.66 6H14a2 2 0 0 1 2 2v2.5l5.248-3.062A.5.5 0 0 1 22 7.87v8.196" />
      <path d="M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2" />
      <path d="m2 2 20 20" />
    </svg>
  );
}

export function ScreenShareIcon() {
  return (
    <svg {...iconProps} width={18} height={18}>
      <path d="M13 3H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-3" />
      <path d="M8 21h8" />
      <path d="M12 17v4" />
      <path d="m17 8 5-5" />
      <path d="M17 3h5v5" />
    </svg>
  );
}

export function ScreenShareOffIcon() {
  return (
    <svg {...iconProps} width={18} height={18}>
      <path d="M13 3H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-3" />
      <path d="M8 21h8" />
      <path d="M12 17v4" />
      <path d="m22 3-5 5" />
      <path d="m17 3 5 5" />
    </svg>
  );
}

export function FocusIcon({ focused }: { focused: boolean }) {
  return (
    <svg {...iconProps} width={16} height={16}>
      {focused ? (
        <>
          <path d="m14 10 7-7" />
          <path d="M20 10h-6V4" />
          <path d="m3 21 7-7" />
          <path d="M4 14h6v6" />
        </>
      ) : (
        <>
          <path d="M15 3h6v6" />
          <path d="m21 3-7 7" />
          <path d="m3 21 7-7" />
          <path d="M9 21H3v-6" />
        </>
      )}
    </svg>
  );
}

export function FullscreenIcon() {
  return (
    <svg {...iconProps} width={16} height={16}>
      <path d="M8 3H5a2 2 0 0 0-2 2v3" />
      <path d="M21 8V5a2 2 0 0 0-2-2h-3" />
      <path d="M3 16v3a2 2 0 0 0 2 2h3" />
      <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
    </svg>
  );
}

export function PhoneIcon() {
  return (
    <svg {...iconProps} width={18} height={18}>
      <path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384" />
    </svg>
  );
}

export function TimerIcon() {
  return (
    <svg {...iconProps} width={18} height={18}>
      <path d="M10 2h4" />
      <path d="M12 14 15 11" />
      <circle cx="12" cy="14" r="8" />
    </svg>
  );
}

export function SkipIcon() {
  return (
    <svg {...iconProps} width={16} height={16}>
      <path d="m5 4 10 8-10 8z" />
      <path d="M19 5v14" />
    </svg>
  );
}

export function StopIcon() {
  return (
    <svg {...iconProps} width={16} height={16}>
      <rect x="6" y="6" width="12" height="12" rx="1.5" />
    </svg>
  );
}

export function HandIcon({ size = 18 }: { size?: number }) {
  return (
    <svg {...iconProps} width={size} height={size}>
      <path d="M18 11V6a2 2 0 0 0-4 0" />
      <path d="M14 10V4a2 2 0 0 0-4 0v2" />
      <path d="M10 10.5V6a2 2 0 0 0-4 0v8" />
      <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-6-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
    </svg>
  );
}

export function StepUpIcon({ size = 18 }: { size?: number }) {
  return (
    <svg {...iconProps} width={size} height={size}>
      <circle cx="10" cy="8" r="4" />
      <path d="M2 21a8 8 0 0 1 11.5-7.2" />
      <path d="M19 21v-6" />
      <path d="m16 18 3-3 3 3" />
    </svg>
  );
}

export function StepDownIcon({ size = 18 }: { size?: number }) {
  return (
    <svg {...iconProps} width={size} height={size}>
      <circle cx="10" cy="8" r="4" />
      <path d="M2 21a8 8 0 0 1 11.5-7.2" />
      <path d="M19 15v6" />
      <path d="m16 18 3 3 3-3" />
    </svg>
  );
}

export function ActivityIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="2" y="6" width="20" height="12" rx="6" />
      <path d="M6 12h4M8 10v4" />
      <circle cx="15.5" cy="11" r="1" fill="currentColor" stroke="none" />
      <circle cx="17.5" cy="13.5" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function ZoomInIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5M8 11h6M11 8v6" />
    </svg>
  );
}

export function ZoomOutIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5M8 11h6" />
    </svg>
  );
}

export function PopOutIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M14 4h6v6M20 4l-8 8" />
      <path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />
    </svg>
  );
}

export function PipIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <rect x="12" y="12" width="7" height="5" rx="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function PlayIcon() {
  return (
    <svg {...iconProps} width={18} height={18}>
      <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z" fill="currentColor" />
    </svg>
  );
}

export function PauseIcon() {
  return (
    <svg {...iconProps} width={18} height={18}>
      <rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" />
      <rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" />
    </svg>
  );
}

export function SwapIcon() {
  return (
    <svg {...iconProps} width={16} height={16}>
      <path d="M4 8h14l-4-4" />
      <path d="M20 16H6l4 4" />
    </svg>
  );
}

export function UndoIcon() {
  return (
    <svg {...iconProps} width={18} height={18}>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </svg>
  );
}

export function TrashIcon() {
  return (
    <svg {...iconProps} width={18} height={18}>
      <path d="M4 7h16M10 11v6M14 11v6" />
      <path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />
    </svg>
  );
}

export function EraserIcon() {
  return (
    <svg {...iconProps} width={18} height={18}>
      <path d="m7 21-4.3-4.3a1 1 0 0 1 0-1.4l10-10a1 1 0 0 1 1.4 0l5.6 5.6a1 1 0 0 1 0 1.4L11 21" />
      <path d="M22 21H7M5 11l9 9" />
    </svg>
  );
}

export function CheckIcon({ size = 16 }: { size?: number }) {
  return (
    <svg {...iconProps} strokeWidth={2.5} width={size} height={size}>
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

// Small pictures of each activity, drawn from the theme's tokens.
export function ActivityMark({ kind, size = 32 }: { kind: VoiceActivity['kind']; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden className="shrink-0">
      {kind === 'watch' && (
        <>
          <rect x="2.5" y="5.5" width="27" height="18" rx="3" className="fill-raised stroke-muted" strokeWidth="1.5" />
          <path d="M13.5 10.5v8l7-4z" className="fill-text" />
          <path d="M10 27.5h12" className="stroke-faint" strokeWidth="2" strokeLinecap="round" />
        </>
      )}
      {kind === 'connect4' && (
        <>
          <rect x="2" y="6" width="28" height="22" rx="3" fill="var(--sis-tint-0)" />
          {[0, 1, 2, 3].map((column) =>
            [0, 1, 2].map((row) => {
              const disc = row === 2 ? (column % 2 ? 'fill-accent' : 'fill-danger') : row === 1 && column > 0 && column < 3 ? 'fill-danger' : row === 0 && column === 1 ? 'fill-accent' : 'fill-sunken';
              return <circle key={`${column}${row}`} cx={7 + column * 6} cy={11 + row * 6} r="2.4" className={disc} />;
            }),
          )}
        </>
      )}
      {kind === 'tavla' && (
        <>
          <rect x="2" y="5" width="28" height="22" rx="2.5" className="fill-raised" />
          {[0, 1, 2, 3].map((i) => (
            <path key={i} d={`M${4 + i * 3.4} 7h3l-1.5 8z`} fill={i % 2 ? 'var(--sis-tint-0)' : 'var(--sis-tint-3)'} />
          ))}
          <rect x="15.2" y="6" width="1.6" height="20" className="fill-base" />
          <circle cx="7.5" cy="22" r="2.6" fill="#e8ecf1" />
          <circle cx="12.5" cy="22" r="2.6" fill="#1c232b" stroke="#5b6574" strokeWidth=".6" />
          <rect x="19" y="10" width="6" height="6" rx="1.2" fill="#e8ecf1" />
          <circle cx="22" cy="13" r=".9" fill="#1c232b" />
          <rect x="21.5" y="18" width="6" height="6" rx="1.2" fill="#e8ecf1" />
          <circle cx="23" cy="19.5" r=".8" fill="#1c232b" />
          <circle cx="26" cy="22.5" r=".8" fill="#1c232b" />
        </>
      )}
      {kind === 'pisti' && (
        <>
          <rect x="4" y="7" width="13" height="18" rx="2" transform="rotate(-12 10 16)" fill="var(--sis-tint-0)" />
          <rect x="13" y="6" width="13" height="18" rx="2" transform="rotate(10 20 15)" fill="#f4f6f8" stroke="#8a95a2" strokeWidth=".6" />
          <text x="16.5" y="13.5" fontSize="5.5" fontWeight="700" fill="#1c232b" transform="rotate(10 20 15)">
            J
          </text>
          <path d="M20.5 16.5l2 2.6-2 2.6-2-2.6z" fill="#ab4137" transform="rotate(10 20 15)" />
        </>
      )}
      {kind === 'chess' && (
        <>
          <rect x="3" y="3" width="26" height="26" rx="2.5" fill="#a5afbb" />
          {[0, 1, 2, 3].map((r) =>
            [0, 1, 2, 3].map((c) => ((r + c) % 2 === 1 ? <rect key={`${r}${c}`} x={3 + c * 6.5} y={3 + r * 6.5} width="6.5" height="6.5" fill="#4f6b8a" /> : null)),
          )}
          <path d="M12 25h8l-1-3h-6zm1.5-4h5l-1-6h-3zm1-7h3l1-3-1.5-1.5h-2L13 11z" fill="#f4f6f8" stroke="#1c232b" strokeWidth=".8" />
        </>
      )}
      {kind === 'dama' && (
        <>
          <rect x="3" y="3" width="26" height="26" rx="2.5" fill="#97a5b3" />
          <path d="M3 9.5h26M3 16h26M3 22.5h26M9.5 3v26M16 3v26M22.5 3v26" stroke="#3a4f66" strokeWidth=".8" />
          <circle cx="12.75" cy="12.75" r="2.6" fill="#1c232b" />
          <circle cx="19.25" cy="12.75" r="2.6" fill="#1c232b" />
          <circle cx="12.75" cy="19.25" r="2.6" fill="#f4f6f8" stroke="#8a95a2" strokeWidth=".6" />
          <circle cx="19.25" cy="19.25" r="2.6" fill="#f4f6f8" stroke="#8a95a2" strokeWidth=".6" />
          <circle cx="19.25" cy="19.25" r="1.1" fill="none" className="stroke-accent" strokeWidth=".8" />
        </>
      )}
      {(kind === 'okey' || kind === 'okey101') && (
        <>
          <rect x="2" y="17" width="28" height="9" rx="1.5" fill="var(--sis-tint-3)" />
          {(kind === 'okey'
            ? [
                ['#ab4137', '7'],
                ['#94640f', '8'],
                ['#2f5f8f', '9'],
              ]
            : [
                ['#ab4137', '1'],
                ['#1c232b', '0'],
                ['#ab4137', '1'],
              ]
          ).map(([ink, n], i) => (
            <g key={i}>
              <rect x={4 + i * 8.4} y="6" width="7.4" height="12" rx="1.4" fill="#f4f6f8" stroke="#8a95a2" strokeWidth=".5" />
              <text x={7.7 + i * 8.4} y="14.2" fontSize="6.5" fontWeight="700" textAnchor="middle" fill={ink}>
                {n}
              </text>
            </g>
          ))}
        </>
      )}
      {kind === 'words' && (
        <>
          <rect x="2" y="2" width="28" height="28" rx="2.5" className="fill-sunken" />
          <rect x="4" y="4" width="7" height="7" fill="var(--sis-tint-4)" />
          <rect x="21" y="21" width="7" height="7" fill="var(--sis-tint-0)" />
          {['K', 'E', 'L'].map((letter, i) => (
            <g key={letter}>
              <rect x={5 + i * 8} y="12.5" width="7" height="7" rx="1" fill="#f4f6f8" stroke="#8a95a2" strokeWidth=".5" />
              <text x={8.5 + i * 8} y="18" fontSize="5.4" fontWeight="700" textAnchor="middle" fill="#1c232b">
                {letter}
              </text>
            </g>
          ))}
        </>
      )}
      {kind === 'whiteboard' && (
        <>
          <rect x="3" y="4" width="26" height="19" rx="2" className="fill-white stroke-border" strokeWidth="1" />
          <path d="M7 17c3-6 5-7 7-3" fill="none" stroke="#0090ff" strokeWidth="2" strokeLinecap="round" />
          <path d="M16 11c2 4 5 5 9 1" fill="none" stroke="#46a758" strokeWidth="2" strokeLinecap="round" />
          <path d="M10 27l2-4M22 27l-2-4" className="stroke-muted" strokeWidth="1.6" strokeLinecap="round" />
        </>
      )}
      {kind === 'telephone' && (
        <>
          <rect x="2" y="6" width="12" height="9" rx="1.5" className="fill-raised stroke-muted" strokeWidth="1" />
          <path d="M5 9h6M5 12h4" className="stroke-text" strokeWidth="1.2" strokeLinecap="round" />
          <rect x="18" y="17" width="12" height="9" rx="1.5" className="fill-white stroke-border" strokeWidth="1" />
          <path d="M20.5 23.5c2-3 3-3 4-1s2 1 3-2" fill="none" stroke="#e5484d" strokeWidth="1.4" strokeLinecap="round" />
          <path d="M9 17v3a3 3 0 0 0 3 3h3m-2-2 2 2-2 2" fill="none" className="stroke-accent" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
      {kind === 'draw' && (
        <>
          <rect x="3" y="5" width="24" height="20" rx="2" className="fill-white stroke-border" strokeWidth="1" />
          <path d="M7 19c3-8 5-9 7-5s4 3 8-6" fill="none" className="stroke-danger" strokeWidth="2" strokeLinecap="round" />
          <path d="m21 27 8-8 2 2-8 8-3 1z" className="fill-accent" />
        </>
      )}
    </svg>
  );
}

export function VolumeIcon() {
  return (
    <svg {...iconProps} width={18} height={18}>
      <path d="M11 5 6 9H3v6h3l5 4V5z" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7" />
      <path d="M18.5 5.5a9 9 0 0 1 0 13" />
    </svg>
  );
}

export function VolumeOffIcon() {
  return (
    <svg {...iconProps} width={18} height={18}>
      <path d="M11 5 6 9H3v6h3l5 4V5z" />
      <path d="m16 9 6 6" />
      <path d="m22 9-6 6" />
    </svg>
  );
}

export function DownloadIcon() {
  return (
    <svg {...iconProps} width={18} height={18}>
      <path d="M12 4v11" />
      <path d="m7 10 5 5 5-5" />
      <path d="M5 20h14" />
    </svg>
  );
}

export function NoiseIcon({ off = false }: { off?: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <path className={off ? undefined : 'sis-bars'} d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
      {off && <path className="sis-slash" pathLength={1} d="M3 3l18 18" />}
    </svg>
  );
}
