import { CheckCircle2, Clock, Package, Truck } from 'lucide-react';
import type { FinishingLotStatus, MaterialAllocation } from '@/lib/types/database';
import { summarizeCoatingAllocation } from '@/lib/queries/finishing';
import { classNames, formatNumber } from '@/lib/utils';

export type CoatingStatusBadgeProps = {
  alloc: Pick<MaterialAllocation, 'status' | 'qty' | 'qty_received'>;
  lots?: FinishingLotStatus[];
  compact?: boolean;
};

export function CoatingStatusBadge({ alloc, lots, compact = false }: CoatingStatusBadgeProps) {
  const summary = summarizeCoatingAllocation(lots);

  if (!summary.hasActiveHistory) {
    if (alloc.status === 'received') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-bold text-emerald-700 whitespace-nowrap">
          <CheckCircle2 className="h-3 w-3 shrink-0" />
          Coating Done
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 border border-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-600 whitespace-nowrap">
        <Clock className="h-3 w-3 shrink-0" />
        Not Sent
      </span>
    );
  }

  const primaryRoom = summary.storedLocations[0]?.location?.trim() || '';
  const roomCount = summary.storedLocations.length;
  const roomLabel = primaryRoom
    ? roomCount > 1
      ? `${primaryRoom} +${roomCount - 1}`
      : primaryRoom
    : 'Room';

  if (summary.qtyAtVendor > 0) {
    const isPartial = summary.qtyStored > 0 || summary.qtyForwarded > 0 || summary.qtyScrapped > 0;
    const label = isPartial
      ? compact
        ? `Partial · ${formatNumber(summary.qtyAtVendor)} Vendor`
        : `Partial · ${formatNumber(summary.qtyStored)} Stored${primaryRoom ? ` (${roomLabel})` : ''} · ${formatNumber(summary.qtyAtVendor)} At Vendor`
      : `At Vendor (${formatNumber(summary.qtyAtVendor)})`;
    return (
      <span
        className={classNames(
          'inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[10px] font-bold text-amber-800 whitespace-nowrap',
          compact ? 'max-w-[200px] truncate' : ''
        )}
        title={label}
      >
        <Truck className="h-3 w-3 shrink-0" />
        <span className="truncate">{label}</span>
      </span>
    );
  }

  if (summary.qtyStored > 0) {
    const label = compact
      ? `Stored · ${formatNumber(summary.qtyStored)}`
      : `Coated & Stored · ${roomLabel} (${formatNumber(summary.qtyStored)}) ✓`;
    return (
      <span
        className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-bold text-emerald-700 whitespace-nowrap"
        title={label}
      >
        <Package className="h-3 w-3 shrink-0" />
        <span className="truncate">{label}</span>
      </span>
    );
  }

  if (summary.qtyForwarded === 0 && summary.qtyScrapped > 0) {
    const label = compact
      ? `Scrapped · ${formatNumber(summary.qtyScrapped)}`
      : `Scrapped at Coating (${formatNumber(summary.qtyScrapped)})`;
    return (
      <span
        className="inline-flex items-center gap-1 rounded-full bg-rose-50 border border-rose-200 px-2 py-0.5 text-[10px] font-bold text-rose-700 whitespace-nowrap"
        title={label}
      >
        <Clock className="h-3 w-3 shrink-0" />
        <span className="truncate">{label}</span>
      </span>
    );
  }

  const label = compact
    ? 'In Printing ✓'
    : `In Printing (${formatNumber(summary.qtyForwarded)}) ✓`;
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full bg-indigo-50 border border-indigo-200 px-2 py-0.5 text-[10px] font-bold text-indigo-700 whitespace-nowrap"
      title={label}
    >
      <CheckCircle2 className="h-3 w-3 shrink-0" />
      <span className="truncate">{label}</span>
    </span>
  );
}
