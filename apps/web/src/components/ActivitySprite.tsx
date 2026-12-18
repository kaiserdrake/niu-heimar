import { useState, type CSSProperties } from 'react';
import duel from '../assets/processing-sprite.png';
import capture from '../assets/processing-sprite-capture.png';
import fighter from '../assets/processing-sprite-fighter.png';
import coins from '../assets/processing-sprite-coins.png';
import shooting from '../assets/processing-sprite-shooting.png';

const animations = [
  { sprite: duel, frames: 30 },
  { sprite: capture, frames: 30 },
  { sprite: fighter, frames: 30 },
  { sprite: coins, frames: 40 },
  { sprite: shooting, frames: 30 },
];

export function ActivitySprite({ color, label }: { color: string; label: string }) {
  // The status bar mounts this component once per processing run.
  const [{ sprite, frames }] = useState(() => animations[Math.floor(Math.random() * animations.length)]);
  const style: CSSProperties & { '--activity-frames': number } = {
    '--activity-frames': frames,
    backgroundColor: color,
    maskImage: `url(${sprite})`,
    WebkitMaskImage: `url(${sprite})`,
  };

  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="niu-activity-sprite shrink-0"
      style={style}
    />
  );
}
