import { CheckCircle2, ExternalLink, Package, RotateCcw } from 'lucide-react';
import { Card } from '@/components/ui';
import type { MaterialAllocationWithVendorRelations } from '@/lib/types/database';
import { formatDate } from '@/lib/utils';
import { isServiceComponent } from './orderBomUtils';

export type RecentlyInwardedPanelProps = {
  items: MaterialAllocationWithVendorRelations[];
  sourceFilter: 'all' | 'vendor' | 'stock';
  onSourceFilterChange: (next: 'all' | 'vendor' | 'stock') => void;
  canReverseAllocation: boolean;
  canAccessItems: boolean;
  onFocusOrder: (orderId: string) => void;
  onNavigateToBatch: (batchNo: string) => void;
  onRevert: (alloc: MaterialAllocationWithVendorRelations) => void;
};

export function RecentlyInwardedPanel({
  items,
  sourceFilter,
  onSourceFilterChange,
  canReverseAllocation,
  canAccessItems,
  onFocusOrder,
  onNavigateToBatch,
  onRevert,
}: RecentlyInwardedPanelProps) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl bg-slate-100 p-1 text-xs font-semibold text-slate-600">
          {(['all', 'vendor', 'stock'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => onSourceFilterChange(mode)}
              className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer capitalize ${
                sourceFilter === mode
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'hover:text-slate-900'
              }`}
            >
              {mode === 'all' ? 'All Sources' : mode === 'vendor' ? 'Vendor Deliveries' : 'In-House Stock'}
            </button>
          ))}
        </div>

        <span className="text-xs font-medium text-slate-500">
          Showing latest {items.length} inwarded component record(s)
        </span>
      </div>

      <Card className="overflow-hidden border border-slate-200 shadow-xs rounded-2xl bg-white p-0">
        {/* Mobile stacked cards (< md) */}
        <div className="md:hidden divide-y divide-slate-100">
          {items.length === 0 ? (
            <div className="py-10 px-4 text-center text-xs text-slate-400">
              No materials have been inwarded for this filter yet.
            </div>
          ) : (
            items.map((item) => {
              const isOrderActive =
                item.order?.status === 'planning' || item.order?.status === 'in_progress';
              const isService = isServiceComponent(item.component_name);

              return (
                <div key={`m-${item.id}`} className="p-4 space-y-2.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {item.order_id ? (
                          <button
                            type="button"
                            onClick={() => onFocusOrder(item.order_id)}
                            className="inline-flex items-center gap-1 font-mono font-bold text-indigo-700 hover:text-indigo-900 hover:underline cursor-pointer"
                          >
                            {item.order?.order_no || 'PO-XXXX'}
                            <ExternalLink className="h-3 w-3" />
                          </button>
                        ) : (
                          <span className="font-mono font-bold text-slate-700">
                            {item.order?.order_no || 'PO-XXXX'}
                          </span>
                        )}
                        <span
                          className={`inline-flex px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                            item.source === 'vendor'
                              ? 'bg-indigo-50 text-indigo-700'
                              : 'bg-emerald-50 text-emerald-700'
                          }`}
                        >
                          {item.source}
                        </span>
                      </div>
                      <p className="font-bold text-slate-900 mt-0.5">
                        {item.component_name} &bull;{' '}
                        <span className="font-medium text-slate-600">
                          {item.order?.product_name || 'N/A'}
                        </span>
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="font-mono font-bold text-slate-900 block">
                        {(item.qty_received || item.qty || 1).toLocaleString()}
                      </span>
                      <span className="text-[11px] font-mono text-slate-500">
                        {item.received_at ? formatDate(item.received_at) : '-'}
                      </span>
                    </div>
                  </div>

                  <p className="text-slate-600">
                    SKU: <strong className="text-slate-800">{item.stock_item?.name || item.description || '-'}</strong>
                  </p>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div>
                      {isService ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-indigo-50 text-indigo-700 border border-indigo-200">
                          Finishing Done (No Inward)
                        </span>
                      ) : item.inward_batch?.batch_no ? (
                        canAccessItems ? (
                          <button
                            type="button"
                            onClick={() => onNavigateToBatch(item.inward_batch!.batch_no)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-mono font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 transition cursor-pointer min-h-[34px]"
                          >
                            <Package className="h-3 w-3" />
                            Batch {item.inward_batch.batch_no}
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                            <Package className="h-3 w-3" />
                            Batch {item.inward_batch.batch_no}
                          </span>
                        )
                      ) : item.receipt_id ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                          <CheckCircle2 className="h-3 w-3" />
                          Physical Receipt Logged
                        </span>
                      ) : (
                        <span
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-teal-50 text-teal-700 border border-teal-200"
                          title="Stock verified; deducted when bottles move on the factory floor"
                        >
                          Stock Verified (Floor Move)
                        </span>
                      )}
                    </div>

                    {canReverseAllocation && isOrderActive ? (
                      <button
                        type="button"
                        onClick={() => onRevert(item)}
                        className="min-h-[40px] px-3 rounded-lg border border-amber-200 bg-amber-50 text-xs font-semibold text-amber-800 hover:bg-amber-100 inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Undo
                      </button>
                    ) : (
                      <span className="text-[11px] text-slate-400">
                        {!isOrderActive ? 'Archived' : '—'}
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Desktop table (>= md) */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-slate-100/80 text-slate-700 font-semibold border-b border-slate-200">
                <th className="py-2.5 px-4 w-36">Order #</th>
                <th className="py-2.5 px-4 min-w-[160px]">Product</th>
                <th className="py-2.5 px-4 w-36">Component</th>
                <th className="py-2.5 px-4 w-24">Source</th>
                <th className="py-2.5 px-4 min-w-[180px]">Warehouse SKU</th>
                <th className="py-2.5 px-4 w-28 text-center">Inwarded Qty</th>
                <th className="py-2.5 px-4 w-32">Received Date</th>
                <th className="py-2.5 px-4 w-44">Batch / Receipt</th>
                <th className="py-2.5 px-4 w-28 text-center">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-slate-400">
                    No materials have been inwarded for this filter yet.
                  </td>
                </tr>
              ) : (
                items.map((item) => {
                  const isOrderActive =
                    item.order?.status === 'planning' || item.order?.status === 'in_progress';
                  const isService = isServiceComponent(item.component_name);

                  return (
                    <tr key={item.id} className="hover:bg-slate-50/80 transition">
                      <td className="py-2.5 px-4">
                        {item.order_id ? (
                          <button
                            type="button"
                            onClick={() => onFocusOrder(item.order_id)}
                            className="inline-flex items-center gap-1 font-mono font-bold text-indigo-700 hover:text-indigo-900 hover:underline cursor-pointer"
                            title="Open order in Orders & Follow-Ups"
                          >
                            {item.order?.order_no || 'PO-XXXX'}
                            <ExternalLink className="h-3 w-3" />
                          </button>
                        ) : (
                          <span className="font-mono font-bold text-slate-700">
                            {item.order?.order_no || 'PO-XXXX'}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 font-medium text-slate-900">
                        {item.order?.product_name || 'N/A'}
                      </td>
                      <td className="py-2.5 px-4 font-semibold text-slate-800">
                        {item.component_name}
                      </td>
                      <td className="py-2.5 px-4">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                            item.source === 'vendor'
                              ? 'bg-indigo-50 text-indigo-700'
                              : 'bg-emerald-50 text-emerald-700'
                          }`}
                        >
                          {item.source}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-slate-600">
                        {item.stock_item?.name || item.description || '-'}
                      </td>
                      <td className="py-2.5 px-4 text-center font-mono font-bold">
                        {(item.qty_received || item.qty || 1).toLocaleString()}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-600">
                        {item.received_at ? formatDate(item.received_at) : '-'}
                      </td>
                      <td className="py-2.5 px-4">
                        {isService ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-indigo-50 text-indigo-700 border border-indigo-200">
                            Finishing Done (No Inward)
                          </span>
                        ) : item.inward_batch?.batch_no ? (
                          canAccessItems ? (
                            <button
                              type="button"
                              onClick={() => onNavigateToBatch(item.inward_batch!.batch_no)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 transition cursor-pointer"
                              title="Open Inward Batches ledger and focus batch"
                            >
                              <Package className="h-3 w-3" />
                              Batch {item.inward_batch.batch_no}
                            </button>
                          ) : (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono font-bold bg-indigo-50 text-indigo-700 border border-indigo-200"
                              title="Batch created in Items & Stock"
                            >
                              <Package className="h-3 w-3" />
                              Batch {item.inward_batch.batch_no}
                            </span>
                          )
                        ) : item.receipt_id ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <CheckCircle2 className="h-3 w-3" />
                            Physical Receipt Logged
                          </span>
                        ) : (
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-teal-50 text-teal-700 border border-teal-200"
                            title="Stock verified; deducted when bottles move on the factory floor"
                          >
                            Stock Verified (Floor Move)
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-center">
                        {canReverseAllocation && isOrderActive ? (
                          <button
                            type="button"
                            onClick={() => onRevert(item)}
                            className="text-xs font-semibold text-amber-700 hover:text-amber-900 hover:underline inline-flex items-center gap-1 cursor-pointer"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Undo
                          </button>
                        ) : (
                          <span className="text-[11px] text-slate-400">
                            {!isOrderActive ? 'Archived' : '—'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
