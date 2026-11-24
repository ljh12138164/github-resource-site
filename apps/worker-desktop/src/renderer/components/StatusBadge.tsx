import { CheckCircle2, Clock, Loader2, XCircle } from 'lucide-react';
import type { QueueItemStatus } from '@openpick/worker-core/status';
import { STATUS_LABEL } from '../constants.ts';

export function StatusBadge({ status }: { status: QueueItemStatus }) {
  const cls =
    status === 'done'
      ? 'text-emerald-400'
      : status === 'running'
        ? 'text-sky-400'
        : status === 'failed'
          ? 'text-rose-400'
          : 'text-slate-400';

  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold ${cls}`}
    >
      {status === 'done' && <CheckCircle2 className="h-3.5 w-3.5" />}
      {status === 'running' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
      {status === 'failed' && <XCircle className="h-3.5 w-3.5" />}
      {(status === 'pending' || status === 'skipped') && (
        <Clock className="h-3.5 w-3.5" />
      )}
      {STATUS_LABEL[status]}
    </span>
  );
}
