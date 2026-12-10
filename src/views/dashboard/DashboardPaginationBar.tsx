import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui';

const DASHBOARD_PAGE_SIZE_OPTIONS = [25, 50, 100, -1] as const;

export type DashboardPaginationBarProps = {
  totalItems: number;
  pageSize: number;
  currentPage: number;
  onPageSizeChange: (nextSize: number) => void;
  onPageChange: (nextPage: number) => void;
  isTop?: boolean;
};

/**
 * Shared table pagination bar for Dashboard ledger tabs.
 */
export function DashboardPaginationBar({
  totalItems,
  pageSize,
  currentPage,
  onPageSizeChange,
  onPageChange,
  isTop = false,
}: DashboardPaginationBarProps) {
  if (totalItems === 0) return null;

  const effectiveSize = pageSize === -1 ? totalItems : pageSize;
  const totalPages = Math.max(1, Math.ceil(totalItems / effectiveSize));
  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const startIndex = pageSize === -1 ? 0 : (safePage - 1) * pageSize;

  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-slate-50/80 ${
        isTop ? 'border-b' : 'border-t'
      } border-slate-200 text-xs`}
    >
      <div className="flex items-center gap-1.5 text-slate-600 font-medium">
        <span>Show</span>
        {DASHBOARD_PAGE_SIZE_OPTIONS.map((size) => (
          <button
            key={size}
            type="button"
            onClick={() => onPageSizeChange(size)}
            className={`px-2 py-0.5 rounded font-bold transition cursor-pointer ${
              pageSize === size
                ? 'bg-slate-900 text-white'
                : 'bg-white text-slate-700 hover:bg-slate-200 border border-slate-200'
            }`}
          >
            {size === -1 ? 'All' : size}
          </button>
        ))}
        <span className="text-slate-400 ml-1">
          ({startIndex + 1}–{Math.min(startIndex + effectiveSize, totalItems)} of {totalItems})
        </span>
      </div>

      {pageSize !== -1 && totalPages > 1 && (
        <div className="flex items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            disabled={safePage <= 1}
            onClick={() => onPageChange(Math.max(1, safePage - 1))}
            className="h-8 px-2 text-xs font-bold"
          >
            <ChevronLeft className="h-3.5 w-3.5 mr-0.5" />
            Prev
          </Button>
          <span className="px-2 font-bold text-slate-800">
            Page {safePage} of {totalPages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={safePage >= totalPages}
            onClick={() => onPageChange(Math.min(totalPages, safePage + 1))}
            className="h-8 px-2 text-xs font-bold"
          >
            Next
            <ChevronRight className="h-3.5 w-3.5 ml-0.5" />
          </Button>
        </div>
      )}
    </div>
  );
}
