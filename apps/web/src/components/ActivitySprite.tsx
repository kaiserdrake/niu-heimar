import sprite from '../assets/processing-sprite.png';

/**
 * The lead's "working" animation, tinted with `color`. The sprite is a transparent strip of
 * 30 frames (128×44 each, 100 ms apart).
 */
export function ActivitySprite({ color, label }: { color: string; label: string }) {
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="niu-activity-sprite shrink-0"
      style={{ backgroundColor: color, maskImage: `url(${sprite})`, WebkitMaskImage: `url(${sprite})` }}
    />
  );
}
