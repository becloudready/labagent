import { cn } from '@/lib/utils';

interface ProgressBarProps {
  value: number;
  max?: number;
  size?: 'sm' | 'md' | 'lg';
  showLabel?: boolean;
  color?: 'blue' | 'green' | 'amber' | 'red' | 'auto';
  className?: string;
}

export function ProgressBar({
  value,
  max = 100,
  size = 'sm',
  showLabel = false,
  color = 'auto',
  className,
}: ProgressBarProps) {
  const pct = Math.min(100, Math.max(0, (value / max) * 100));

  const autoColor =
    pct >= 80 ? 'bg-emerald-500' :
    pct >= 50 ? 'bg-blue-500' :
    pct >= 25 ? 'bg-amber-500' : 'bg-red-400';

  const colorClass =
    color === 'auto' ? autoColor :
    color === 'blue' ? 'bg-blue-500' :
    color === 'green' ? 'bg-emerald-500' :
    color === 'amber' ? 'bg-amber-500' : 'bg-red-500';

  const heightClass =
    size === 'sm' ? 'h-1.5' :
    size === 'md' ? 'h-2.5' : 'h-4';

  return (
    <div className={cn('flex items-center gap-3', className)}>
      <div className={cn('flex-1 bg-gray-100 rounded-full overflow-hidden', heightClass)}>
        <div
          className={cn('h-full rounded-full transition-all duration-300', colorClass)}
          style={{ width: `${pct}%` }}
        />
      </div>
      {showLabel && (
        <span className="text-sm font-medium text-gray-600 tabular-nums w-10 text-right">
          {Math.round(pct)}%
        </span>
      )}
    </div>
  );
}

interface CircularProgressProps {
  value: number;
  size?: number;
  strokeWidth?: number;
  color?: string;
  label?: string;
}

export function CircularProgress({
  value,
  size = 80,
  strokeWidth = 8,
  color = '#3b82f6',
  label,
}: CircularProgressProps) {
  const radius = (size - strokeWidth) / 2;
  const circumference = radius * 2 * Math.PI;
  const offset = circumference - (value / 100) * circumference;

  return (
    <div className="relative inline-flex items-center justify-center">
      <svg width={size} height={size} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="#e5e7eb"
          strokeWidth={strokeWidth}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          strokeLinecap="round"
          className="transition-all duration-500"
        />
      </svg>
      <div className="absolute text-center">
        <p className="text-lg font-bold text-gray-900">{Math.round(value)}%</p>
        {label && <p className="text-xs text-gray-500">{label}</p>}
      </div>
    </div>
  );
}
