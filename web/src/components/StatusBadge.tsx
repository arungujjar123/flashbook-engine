import type { BookingStatus } from '../api/types';

const STYLES: Record<BookingStatus, { label: string; className: string }> = {
  PENDING_PAYMENT: {
    label: 'Waiting for payment',
    className: 'bg-amber-500/15 text-amber-300 ring-amber-500/40',
  },
  CONFIRMED: {
    label: 'Confirmed',
    className: 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/40',
  },
  EXPIRED: { label: 'Expired', className: 'bg-slate-500/15 text-slate-300 ring-slate-500/40' },
  FAILED: { label: 'Payment failed', className: 'bg-rose-500/15 text-rose-300 ring-rose-500/40' },
};

export function StatusBadge({ status }: { status: BookingStatus }) {
  const { label, className } = STYLES[status];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ${className}`}
    >
      {status === 'PENDING_PAYMENT' && (
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-300" />
      )}
      {label}
    </span>
  );
}
