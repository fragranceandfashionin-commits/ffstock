import { useEffect, useRef, useState } from 'react';
import { Ban, RotateCcw } from 'lucide-react';
import type { MaterialAllocation } from '@/lib/types/database';
import { classNames } from '@/lib/utils';

export type NotApplicableDrawerProps = {
  allocations: MaterialAllocation[];
  canRestore?: boolean;
  onRestore?: (alloc: MaterialAllocation) => Promise<boolean> | void;
  onClose?: () => void;
  title?: string;
};

/**
 * Displays BOM components marked Not Applicable for an order, with optional
 * per-line Restore actions guarded against double-clicks.
 */
export function NotApplicableDrawer({
  allocations,
  canRestore = false,
  onRestore,
  onClose,
  title,
}: NotApplicableDrawerProps) {
  const [restoringIds, setRestoringIds] = useState<Set<string>>(() => new Set());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  if (allocations.length === 0) return null;

  const nameCounts = new Map<string, number>();
  for (const alloc of allocations) {
    const key = (alloc.component_name || '').trim().toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }

  const handleRestoreClick = async (alloc: MaterialAllocation) => {
    if (!onRestore || restoringIds.has(alloc.id)) return;
    setRestoringIds((prev) => {
      const next = new Set(prev);
      next.add(alloc.id);
      return next;
    });
    try {
      await onRestore(alloc);
    } finally {
      if (mountedRef.current) {
        setRestoringIds((prev) => {
          if (!prev.has(alloc.id)) return prev;
          const next = new Set(prev);
          next.delete(alloc.id);
          return next;
        });
      }
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs space-y-2 shadow-2xs">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-bold text-slate-700">
          <Ban className="h-3.5 w-3.5 text-slate-400 shrink-0" />
          <span>{title ?? `Hidden Not Applicable Components (${allocations.length})`}</span>
        </span>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 cursor-pointer px-1.5 py-0.5 rounded hover:bg-slate-100 transition"
          >
            Hide
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-1.5">
        {allocations.map((naAlloc) => {
          const isRestoring = restoringIds.has(naAlloc.id);
          const key = (naAlloc.component_name || '').trim().toLowerCase();
          const hasDuplicateName = (nameCounts.get(key) ?? 0) > 1;
          const detailHint = naAlloc.description?.trim()
            ? naAlloc.description.trim()
            : hasDuplicateName && naAlloc.qty
            ? `${naAlloc.qty.toLocaleString()} units`
            : '';

          return (
            <div
              key={naAlloc.id}
              className="inline-flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px]"
            >
              <span className="font-semibold text-slate-700">{naAlloc.component_name}</span>
              {detailHint && (
                <span className="text-slate-500 max-w-[180px] truncate" title={detailHint}>
                  ({detailHint})
                </span>
              )}
              {canRestore && onRestore && (
                <button
                  type="button"
                  disabled={isRestoring}
                  aria-label={`Restore ${naAlloc.component_name}`}
                  onClick={() => void handleRestoreClick(naAlloc)}
                  className={classNames(
                    'inline-flex items-center gap-1 font-bold text-indigo-600 hover:text-indigo-800 hover:underline min-h-[28px] sm:min-h-0 px-0.5',
                    isRestoring ? 'opacity-50 cursor-wait' : 'cursor-pointer'
                  )}
                >
                  <RotateCcw className="h-3 w-3 shrink-0" />
                  <span>{isRestoring ? 'Restoring…' : 'Restore'}</span>
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
