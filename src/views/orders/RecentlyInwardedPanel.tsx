import { useMemo, useState } from 'react';
import { CheckCircle2, Download, ExternalLink, Package, RotateCcw } from 'lucide-react';
import { Button, Card, EmptyState, SearchInput, inputClass } from '@/components/ui';
import type {
  Client,
  FinishingLotStatus,
  MaterialAllocationWithVendorRelations,
} from '@/lib/types/database';
import { useMediaQuery } from '@/lib/useMediaQuery';
import { downloadCSV, formatDate, getTodayDateString } from '@/lib/utils';
import { sanitizeCsvCell } from '../follow-up/followUpUtils';
import {
  formatPrintingSummary,
  isCoatingComponent,
  isServiceComponent,
  matchesPrintingDetailsQuery,
} from './orderBomUtils';

export type RecentlyInwardedPanelProps = {
  items: MaterialAllocationWithVendorRelations[];
  finishingLotsByAllocationId?: Map<string, FinishingLotStatus[]>;
  clients?: Client[];
  sourceFilter: 'all' | 'vendor' | 'stock';
  onSourceFilterChange: (next: 'all' | 'vendor' | 'stock') => void;
  limit?: number;
  onLoadMore?: () => void;
  canReverseAllocation: boolean;
  canAccessItems: boolean;
  onFocusOrder: (orderId: string) => void;
  onNavigateToBatch: (batchNo: string) => void;
  onRevert: (alloc: MaterialAllocationWithVendorRelations) => void;
};

export function RecentlyInwardedPanel({
  items,
  finishingLotsByAllocationId,
  clients = [],
  sourceFilter,
  onSourceFilterChange,
  limit = 50,
  onLoadMore,
  canReverseAllocation,
  canAccessItems,
  onFocusOrder,
  onNavigateToBatch,
  onRevert,
}: RecentlyInwardedPanelProps) {
  const isDesktopLayout = useMediaQuery('(min-width: 1024px)');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedClientId, setSelectedClientId] = useState('all');

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (selectedClientId !== 'all') {
        const cid = item.client?.id || item.order?.client_id;
        if (cid !== selectedClientId) return false;
      }
      if (!q) return true;
      return Boolean(
        item.order?.order_no?.toLowerCase().includes(q) ||
          item.order?.product_name?.toLowerCase().includes(q) ||
          item.client?.name?.toLowerCase().includes(q) ||
          item.component_name.toLowerCase().includes(q) ||
          item.stock_item?.name?.toLowerCase().includes(q) ||
          item.description?.toLowerCase().includes(q) ||
          matchesPrintingDetailsQuery(item.printing_details, q) ||
          item.inward_batch?.batch_no?.toLowerCase().includes(q)
      );
    });
  }, [items, searchQuery, selectedClientId]);

  const handleExportCsv = () => {
    if (filteredItems.length === 0) return;
    const headers = [
      'Order No',
      'Product',
      'Client',
      'Component',
      'Source',
      'SKU / Spec',
      'Qty Received',
      'Received At',
      'Batch / Receipt',
    ];
    const rows = filteredItems.map((item) => [
      sanitizeCsvCell(item.order?.order_no || ''),
      sanitizeCsvCell(item.order?.product_name || ''),
      sanitizeCsvCell(item.client?.name || item.order?.client?.name || ''),
      sanitizeCsvCell(item.component_name),
      sanitizeCsvCell(item.source),
      sanitizeCsvCell(
        formatPrintingSummary(item.printing_details) ||
          item.stock_item?.name ||
          item.description ||
          ''
      ),
      sanitizeCsvCell(item.qty_received || item.qty || 1),
      sanitizeCsvCell(item.received_at ? formatDate(item.received_at) : ''),
      sanitizeCsvCell(
        isServiceComponent(item.component_name)
          ? 'Finishing Done'
          : item.inward_batch?.batch_no || (item.receipt_id ? 'Physical Receipt' : 'Stock Verified')
      ),
    ]);
    downloadCSV(`recent-inward-${getTodayDateString()}.csv`, headers, rows);
  };

  const hasFilters = Boolean(searchQuery.trim() || selectedClientId !== 'all');
  const isCapped = items.length >= limit;

  return (
    <div className="space-y-3">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
          <SearchInput
            value={searchQuery}
            onChange={setSearchQuery}
            className="max-w-none sm:max-w-xs"
            placeholder="Search Order #, product, component, SKU, or batch #..."
          />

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

          {clients.length > 0 && (
            <select
              className={`${inputClass} w-full sm:w-auto max-w-full sm:max-w-[200px] py-1.5 text-xs`}
              value={selectedClientId}
              onChange={(e) => setSelectedClientId(e.target.value)}
              aria-label="Filter recent inward by client"
            >
              <option value="all">All Clients ({clients.length})</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} {c.company_name ? `(${c.company_name})` : ''}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <span className="text-xs font-medium text-slate-500" aria-live="polite">
            Showing {filteredItems.length} of {isCapped ? `latest ${items.length}` : items.length} inwarded record(s)
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={filteredItems.length === 0}
            onClick={handleExportCsv}
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </Button>
        </div>
      </div>

      {filteredItems.length === 0 ? (
        <EmptyState
          icon={Package}
          title="No inwarded records found"
          description={
            hasFilters
              ? 'No inwarded records match your search or client filter.'
              : 'No materials have been inwarded for this filter yet.'
          }
          action={
            hasFilters ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setSearchQuery('');
                  setSelectedClientId('all');
                }}
              >
                Clear Filters
              </Button>
            ) : undefined
          }
        />
      ) : (
        <Card className="overflow-hidden border border-slate-200 shadow-xs rounded-2xl bg-white p-0">
          {!isDesktopLayout ? (
            <div className="divide-y divide-slate-100">
              {filteredItems.map((item) => {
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
                      SKU:{' '}
                      <strong className="text-slate-800">
                        {formatPrintingSummary(item.printing_details) ||
                          item.stock_item?.name ||
                          item.description ||
                          '-'}
                      </strong>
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
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-mono font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 transition cursor-pointer min-h-[40px]"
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
                        isCoatingComponent(item.component_name) &&
                        (finishingLotsByAllocationId?.get(item.id)?.some((l) => l.qty_sent > 0) ?? false) ? (
                          <button
                            type="button"
                            onClick={() => onFocusOrder(item.order_id)}
                            className="min-h-[40px] px-3 rounded-lg border border-indigo-200 bg-indigo-50 text-xs font-semibold text-indigo-800 hover:bg-indigo-100 inline-flex items-center gap-1.5 cursor-pointer"
                            title="Revert individual coating events inside the order's Coating modal"
                          >
                            Manage Coating
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onRevert(item)}
                            className="min-h-[40px] px-3 rounded-lg border border-amber-200 bg-amber-50 text-xs font-semibold text-amber-800 hover:bg-amber-100 inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            Undo
                          </button>
                        )
                      ) : (
                        <span className="text-[11px] text-slate-400">
                          {!isOrderActive ? 'Archived' : '—'}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full table-fixed text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-100/80 text-slate-700 font-semibold border-b border-slate-200 text-[11px]">
                    <th className="py-2 px-3 w-[19%]">Order &amp; Product</th>
                    <th className="py-2 px-3 w-[16%]">Component &amp; Source</th>
                    <th className="py-2 px-3 w-[24%]">Stock SKU</th>
                    <th className="py-2 px-3 w-[9%] text-right">Qty</th>
                    <th className="py-2 px-3 w-[22%]">Received &amp; Batch</th>
                    <th className="py-2 px-3 w-[10%] text-center">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredItems.map((item) => {
                    const isOrderActive =
                      item.order?.status === 'planning' || item.order?.status === 'in_progress';
                    const isService = isServiceComponent(item.component_name);
                    const skuText =
                      formatPrintingSummary(item.printing_details) ||
                      item.stock_item?.name ||
                      item.description ||
                      '-';

                    return (
                      <tr key={item.id} className="hover:bg-slate-50/80 transition align-top">
                        <td className="py-2 px-3 min-w-0">
                          <div className="min-w-0">
                            {item.order_id ? (
                              <button
                                type="button"
                                onClick={() => onFocusOrder(item.order_id)}
                                className="inline-flex items-center gap-1 font-mono font-bold text-indigo-700 hover:text-indigo-900 hover:underline cursor-pointer"
                                title="Open order in By Order view"
                              >
                                {item.order?.order_no || 'PO-XXXX'}
                                <ExternalLink className="h-3 w-3 shrink-0" />
                              </button>
                            ) : (
                              <span className="font-mono font-bold text-slate-700">
                                {item.order?.order_no || 'PO-XXXX'}
                              </span>
                            )}
                            <div
                              className="font-medium text-slate-900 truncate mt-0.5"
                              title={item.order?.product_name || 'N/A'}
                            >
                              {item.order?.product_name || 'N/A'}
                            </div>
                          </div>
                        </td>
                        <td className="py-2 px-3 min-w-0">
                          <div className="font-semibold text-slate-800 truncate" title={item.component_name}>
                            {item.component_name}
                          </div>
                          <span
                            className={`mt-0.5 inline-flex px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                              item.source === 'vendor'
                                ? 'bg-indigo-50 text-indigo-700'
                                : 'bg-emerald-50 text-emerald-700'
                            }`}
                          >
                            {item.source}
                          </span>
                        </td>
                        <td className="py-2 px-3 text-slate-600 min-w-0">
                          <div className="truncate" title={skuText}>
                            {skuText}
                          </div>
                        </td>
                        <td className="py-2 px-3 text-right font-mono font-bold text-slate-900">
                          {(item.qty_received || item.qty || 1).toLocaleString()}
                        </td>
                        <td className="py-2 px-3 min-w-0">
                          <div className="font-mono text-[11px] text-slate-600 mb-1">
                            {item.received_at ? formatDate(item.received_at) : '-'}
                          </div>
                          {isService ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-indigo-50 text-indigo-700 border border-indigo-200 max-w-full truncate">
                              Finishing Done
                            </span>
                          ) : item.inward_batch?.batch_no ? (
                            canAccessItems ? (
                              <button
                                type="button"
                                onClick={() => onNavigateToBatch(item.inward_batch!.batch_no)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 transition cursor-pointer max-w-full truncate"
                                title="Open Inward Batches ledger and focus batch"
                              >
                                <Package className="h-3 w-3 shrink-0" />
                                <span className="truncate">Batch {item.inward_batch.batch_no}</span>
                              </button>
                            ) : (
                              <span
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 max-w-full truncate"
                                title="Batch created in Items & Stock"
                              >
                                <Package className="h-3 w-3 shrink-0" />
                                <span className="truncate">Batch {item.inward_batch.batch_no}</span>
                              </span>
                            )
                          ) : item.receipt_id ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                              <CheckCircle2 className="h-3 w-3 shrink-0" />
                              Physical Receipt
                            </span>
                          ) : (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-teal-50 text-teal-700 border border-teal-200"
                              title="Stock verified; deducted when bottles move on the factory floor"
                            >
                              Stock Verified
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-3 text-center">
                          {canReverseAllocation && isOrderActive ? (
                            isCoatingComponent(item.component_name) &&
                            (finishingLotsByAllocationId?.get(item.id)?.some((l) => l.qty_sent > 0) ?? false) ? (
                              <button
                                type="button"
                                onClick={() => onFocusOrder(item.order_id)}
                                className="text-xs font-semibold text-indigo-700 hover:text-indigo-900 hover:underline inline-flex items-center gap-1 cursor-pointer"
                                title="Revert individual coating events inside the order's Coating modal"
                              >
                                Manage Coating
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => onRevert(item)}
                                className="text-xs font-semibold text-amber-700 hover:text-amber-900 hover:underline inline-flex items-center gap-1 cursor-pointer"
                              >
                                <RotateCcw className="h-3 w-3" />
                                Undo
                              </button>
                            )
                          ) : (
                            <span className="text-[11px] text-slate-400">
                              {!isOrderActive ? 'Archived' : '—'}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {isCapped && onLoadMore && (
        <div className="flex justify-center pt-1">
          <Button type="button" variant="outline" size="sm" onClick={onLoadMore}>
            Load More (+50 Records)
          </Button>
        </div>
      )}
    </div>
  );
}
