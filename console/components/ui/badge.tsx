import { cn } from '@/lib/utils';

interface BadgeProps {
  children: React.ReactNode;
  variant?: 'default' | 'success' | 'warning' | 'danger' | 'info';
  className?: string;
}

const variantClasses = {
  default: 'bg-gray-100 text-gray-700 border-gray-200',
  success: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  warning: 'bg-amber-50 text-amber-700 border-amber-200',
  danger: 'bg-red-50 text-red-700 border-red-200',
  info: 'bg-azure-50 text-azure-700 border-azure/30',
};

export function Badge({ children, variant = 'default', className }: BadgeProps) {
  return (
    <span className={cn('inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border', variantClasses[variant], className)}>
      {children}
    </span>
  );
}

const STATUS: Record<string, { label: string; variant: BadgeProps['variant'] }> = {
  // instances
  queued: { label: 'Queued', variant: 'default' },
  launching: { label: 'Launching', variant: 'info' },
  running: { label: 'Running', variant: 'success' },
  idle: { label: 'Idle', variant: 'warning' },
  stopped: { label: 'Stopped', variant: 'default' },
  failed: { label: 'Failed', variant: 'danger' },
  destroyed: { label: 'Destroyed', variant: 'default' },
  // jobs
  submitted: { label: 'Submitted', variant: 'info' },
  succeeded: { label: 'Succeeded', variant: 'success' },
  partial: { label: 'Partial', variant: 'warning' },
  // labs and cohorts
  active: { label: 'Active', variant: 'success' },
  retired: { label: 'Retired', variant: 'default' },
  scheduled: { label: 'Scheduled', variant: 'info' },
  ended: { label: 'Ended', variant: 'default' },
};

export function StatusBadge({ status }: { status: string }) {
  const s = STATUS[status] ?? { label: status, variant: 'default' as const };
  return <Badge variant={s.variant}>{s.label}</Badge>;
}
