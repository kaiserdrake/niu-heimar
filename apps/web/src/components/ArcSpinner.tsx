

export function ArcSpinner({
  size = 14,
  color,
  strokeWidth = 2.2,
  className = '',
}: {
  size?: number;
  color: string;
  strokeWidth?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={`animate-spin shrink-0 ${className}`}
      aria-hidden="true"
    >
      <circle
        cx="8"
        cy="8"
        r="5.8"
        stroke={color}
        strokeOpacity="0.22"
        strokeWidth={strokeWidth}
      />
      <path
        d="M13.8 8A5.8 5.8 0 1 1 8 2.2"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
      />
    </svg>
  );
}
