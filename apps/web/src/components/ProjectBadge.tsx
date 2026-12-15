// Square letter tiles, so a workspace marker is not mistaken for a round status dot.
// Drawn as SVG: an explicit baseline centres the capital, which CSS line boxes do not.
export function ProjectBadge({ name, color }: { name: string; color: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 14 14" className="w-3.5 h-3.5 shrink-0">
      <rect width="14" height="14" rx="3" fill={color} />
      <text x="7" y="7" dy="0.36em" textAnchor="middle" fontSize="8" fontWeight="700" fill="#fff">
        {(/[\p{L}\p{N}]/u.exec(name)?.[0] ?? '?').toUpperCase()}
      </text>
    </svg>
  );
}
