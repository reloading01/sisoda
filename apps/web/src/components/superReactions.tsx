const PARTICLES = 8;
const DISTANCE_PX = 34;

const reducedMotion = () => document.documentElement.hasAttribute('data-reduced-motion');

// Plays once on the super reaction chip of a message on screen; nothing when motion is reduced.
export function playBurst(messageId: string, emoji: string) {
  if (reducedMotion()) return;
  const chip = [...document.querySelectorAll<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"] [data-burst]`)].find(
    (el) => el.dataset.reaction === emoji,
  );
  const face = chip?.querySelector<HTMLElement>('[data-reaction-face]');
  if (!chip || !face) return;
  for (let i = 0; i < PARTICLES; i++) {
    const angle = (i / PARTICLES) * Math.PI * 2;
    const particle = face.cloneNode(true) as HTMLElement;
    particle.removeAttribute('data-reaction-face');
    particle.className = 'sis-burst-particle';
    particle.setAttribute('aria-hidden', 'true');
    particle.style.setProperty('--sis-burst-x', `${Math.round(Math.cos(angle) * DISTANCE_PX)}px`);
    particle.style.setProperty('--sis-burst-y', `${Math.round(Math.sin(angle) * DISTANCE_PX)}px`);
    particle.addEventListener('animationend', () => particle.remove(), { once: true });
    chip.append(particle);
  }
}

export function SparkleIcon() {
  return (
    <svg width={12} height={12} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M12 2l2.2 6.3L20.5 10l-6.3 2.2L12 18.5l-2.2-6.3L3.5 10l6.3-1.7z" />
      <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z" />
    </svg>
  );
}
