import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { format, formatDistanceToNow, parseISO } from 'date-fns';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function generateId(): string {
  return crypto.randomUUID().replace(/-/g, '');
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function formatDateTime(dateStr: string | null | undefined): string {
  if (!dateStr) return '-';
  try {
    return format(parseISO(dateStr), 'MMM d, yyyy h:mm a');
  } catch {
    return dateStr;
  }
}

export function timeAgo(dateStr: string | null | undefined): string {
  if (!dateStr) return '-';
  try {
    return formatDistanceToNow(parseISO(dateStr), { addSuffix: true });
  } catch {
    return dateStr;
  }
}

export function timeLeft(expiresAt: string | null | undefined, now = Date.now()): string {
  if (!expiresAt) return '-';
  const ms = Date.parse(expiresAt) - now;
  if (Number.isNaN(ms)) return '-';
  if (ms <= 0) return 'Expired';
  const mins = Math.floor(ms / 60000);
  return mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m left` : `${mins}m left`;
}

export function getInitials(first = '', last = ''): string {
  return `${first[0] ?? ''}${last[0] ?? ''}`.toUpperCase() || '?';
}
