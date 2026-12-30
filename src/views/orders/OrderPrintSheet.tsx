import { useEffect } from 'react';
import type {
  Item,
  MaterialAllocation,
  OrderBatchDetail,
  OrderFollowUpStep,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import { formatDate, getTodayDateString } from '@/lib/utils';
import {
  formatPrintingSummary,
  isServiceComponent,
  normalizePrintingDetails,
  resolveStepNotApplicableComponent,
} from './orderBomUtils';
import {
  BATCH_VARIANTS_NAME_LABEL,
  formatBatchVariantsName,
  groupOrderIntoContextualSections,
  sortBatchDetails,
} from './orderContextualSections';
import type { VendorPendingGroup } from '../vendor-pending/vendorPendingGrouping';

export type OrderPrintJob =
  | { mode: 'job_card' | 'follow_up' | 'combined'; order: UnifiedProductionOrder }
  | { mode: 'vendor_pending'; groups: VendorPendingGroup[]; totalPendingCount: number };

export type OrderPrintSheetProps = {
  printJob: OrderPrintJob | null;
  suppliers: Supplier[];
  items: Item[];
  onReady?: (job: OrderPrintJob) => void;
};

const STEP_STATUS_LABEL = {
  yes: 'YES',
  no: 'NO',
  pending: 'PENDING',
} as const;

function formatPrintStepStatus(
  step: Pick<OrderFollowUpStep, 'step_key' | 'status'>,
  allocations: ReadonlyArray<MaterialAllocation> | null | undefined
): string {
  return resolveStepNotApplicableComponent(step.step_key, allocations)
    ? 'N/A'
    : STEP_STATUS_LABEL[step.status];
}

function renderPrintBomTable(
  allocations: MaterialAllocation[],
  displayIndexStart: number,
  order: UnifiedProductionOrder,
  suppliers: Supplier[],
  items: Item[]
) {
  return (
    <table className="w-full text-left text-xs border border-slate-300 border-collapse">
      <thead>
        <tr className="bg-slate-200 border-b border-slate-300 font-bold uppercase text-[10px] text-slate-800">
          <th className="p-2 border-r border-slate-300 w-8 text-center">#</th>
          <th className="p-2 border-r border-slate-300 w-28">Component</th>
          <th className="p-2 border-r border-slate-300 w-16">Source</th>
          <th className="p-2 border-r border-slate-300 w-20 text-center">Planned</th>
          <th className="p-2 border-r border-slate-300 w-20 text-center">Received</th>
          <th className="p-2 border-r border-slate-300">Warehouse SKU &amp; Specs</th>
          <th className="p-2 border-r border-slate-300 w-28">Assigned Party</th>
          <th className="p-2 border-r border-slate-300 w-24">Batch / Bay</th>
          <th className="p-2 w-20 text-center">Status</th>
        </tr>
      </thead>
      <tbody>
        {allocations.map((alloc, idx) => {
          const assignedVendor = suppliers.find((s) => s.id === alloc.vendor_id);
          const assignedItem = items.find((i) => i.id === alloc.stock_item_id);
          const isService = isServiceComponent(alloc.component_name);
          return (
            <tr key={alloc.id} className="border-b border-slate-200">
              <td className="p-2 border-r border-slate-200 text-center font-mono">
                {displayIndexStart + idx + 1}
              </td>
              <td className="p-2 border-r border-slate-200 font-semibold">
                {alloc.component_name}
              </td>
              <td className="p-2 border-r border-slate-200 uppercase text-[10px] font-bold">
                {alloc.source}
              </td>
              <td className="p-2 border-r border-slate-200 text-center font-mono">
                {(alloc.qty || order.total_qty || 0).toLocaleString()}
              </td>
              <td className="p-2 border-r border-slate-200 text-center font-mono font-bold">
                {alloc.qty_received ? alloc.qty_received.toLocaleString() : '-'}
              </td>
              <td className="p-2 border-r border-slate-200">
                {isService ? (
                  <span className="text-[11px] font-semibold text-slate-700 block">
                    Uses Order Bottles (Finishing)
                  </span>
                ) : assignedItem ? (
                  <span className="font-semibold block">
                    {assignedItem.name} {assignedItem.color ? `[${assignedItem.color}]` : ''}
                  </span>
                ) : null}
                {normalizePrintingDetails(alloc.printing_details).length > 0 && (
                  <div className="mt-0.5 space-y-0.5 text-[11px] text-slate-700">
                    {normalizePrintingDetails(alloc.printing_details).map((b, bIdx) => (
                      <div key={bIdx}>
                        {b.bottle_name && <strong className="text-slate-900">{b.bottle_name}: </strong>}
                        <span>
                          {b.variants
                            .map((v) => {
                              const head = [v.variant_name, v.process].filter(Boolean).join(' — ');
                              const formattedQty = (v.qty ?? 0).toLocaleString();
                              return head ? `${head} (${formattedQty})` : formattedQty;
                            })
                            .join(' | ')}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                {alloc.description && (
                  <span className="text-slate-600 text-[11px] block">{alloc.description}</span>
                )}
              </td>
              <td className="p-2 border-r border-slate-200">
                {alloc.source === 'vendor'
                  ? assignedVendor?.name || 'External Vendor'
                  : 'In-House Warehouse'}
              </td>
              <td className="p-2 border-r border-slate-200 font-mono text-[11px]">
                {isService
                  ? 'Uses Order Batch'
                  : alloc.inward_batch?.batch_no
                  ? `${alloc.inward_batch.batch_no} • ${alloc.location || 'Bay A'}`
                  : alloc.location || 'Raw Stock Bay A'}
              </td>
              <td className="p-2 text-center uppercase font-bold text-[10px]">
                {alloc.status === 'received' ? (isService ? '✓ Done' : '✓ Received') : 'Pending'}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function renderPrintBatchDetailsBlock(batchDetails: OrderBatchDetail[]) {
  return (
    <div className="border border-slate-300 rounded overflow-hidden print:overflow-visible">
      <div className="bg-slate-100 px-2.5 py-1.5 border-b border-slate-300 text-[11px] font-bold uppercase tracking-wider text-slate-800 flex justify-between break-after-avoid">
        <span>Batch Details (Fragrances &amp; Variant Breakdown)</span>
        <span className="font-mono">
          {batchDetails.length} {batchDetails.length === 1 ? 'Fragrance' : 'Fragrances'} •{' '}
          {batchDetails.reduce((sum, b) => sum + (b.total_qty || 0), 0).toLocaleString()} Units
        </span>
      </div>
      {batchDetails.length === 0 ? (
        <p className="p-2.5 text-xs text-slate-500 italic">No fragrance batch details recorded.</p>
      ) : (
        <table className="w-full text-left text-xs border-collapse">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 font-bold uppercase text-[10px] text-slate-700">
              <th className="p-2 border-r border-slate-200 w-8 text-center">#</th>
              <th className="p-2 border-r border-slate-200">Fragrance</th>
              <th className="p-2 border-r border-slate-200">{BATCH_VARIANTS_NAME_LABEL}</th>
              <th className="p-2 border-r border-slate-200">Variants &amp; Quantities</th>
              <th className="p-2 w-24 text-center">Total Qty</th>
            </tr>
          </thead>
          <tbody>
            {batchDetails.map((bd, idx) => (
              <tr key={bd.id} className="border-b border-slate-200 last:border-b-0">
                <td className="p-2 border-r border-slate-200 text-center font-mono">{idx + 1}</td>
                <td className="p-2 border-r border-slate-200 font-semibold">{bd.fragrance_name}</td>
                <td className="p-2 border-r border-slate-200">
                  {formatBatchVariantsName(bd, '-')}
                </td>
                <td className="p-2 border-r border-slate-200 font-mono text-[11px]">
                  {(bd.variants ?? [])
                    .map((v) => `${v.variant}: ${(v.qty ?? 0).toLocaleString()}`)
                    .join(' | ')}
                </td>
                <td className="p-2 text-center font-mono font-bold">
                  {(bd.total_qty ?? 0).toLocaleString()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function OrderPrintSheet({ printJob, suppliers, items, onReady }: OrderPrintSheetProps) {
  useEffect(() => {
    if (!printJob || !onReady) return;
    onReady(printJob);
  }, [printJob, onReady]);

  if (!printJob) return null;

  const today = getTodayDateString();

  if (printJob.mode === 'vendor_pending') {
    return (
      <div data-print-sheet className="hidden print:block bg-white p-6 text-black">
        <div className="border-b-2 border-slate-900 pb-4 mb-6 flex justify-between items-start">
          <div>
            <h1 className="text-2xl font-black uppercase tracking-wider text-slate-950">
              Fragrance &amp; Fashion
            </h1>
            <p className="text-xs uppercase tracking-widest text-slate-700 font-semibold">
              Supplier Expediting &bull; Vendor Pending Follow-Up Sheet
            </p>
          </div>
          <div className="text-right">
            <p className="text-xs font-mono text-slate-600">Generated: {formatDate(today)}</p>
            <p className="text-xs font-mono font-bold text-slate-900">
              Total Pending: {printJob.totalPendingCount} items
            </p>
          </div>
        </div>

        {printJob.groups.map(({ vendor, items: vItems, orderGroups }) => (
          <div key={vendor.id} className="mb-6">
            <div className="bg-slate-900 text-white p-2.5 rounded font-bold text-sm flex justify-between items-center">
              <span>
                {vendor.name} {vendor.contact ? `(Contact: ${vendor.contact})` : ''}
              </span>
              <span className="font-mono text-xs">
                {vItems.length} Pending ({orderGroups.length} Orders)
              </span>
            </div>

            <div className="space-y-4 mt-3">
              {orderGroups.map((og) => (
                <div key={og.orderId} className="border border-slate-300 rounded p-2.5">
                  <div className="flex justify-between items-center bg-slate-100 p-1.5 rounded mb-2 text-xs font-bold text-slate-900">
                    <div className="flex items-center gap-2">
                      <span className="font-mono bg-slate-800 text-white px-2 py-0.5 rounded text-[11px]">
                        {og.order?.order_no || 'General / Direct'}
                      </span>
                      <span>{og.order?.product_name || 'Stock Replenishment'}</span>
                      {og.client?.name && (
                        <span className="text-slate-600 font-normal">
                          &bull; Client: {og.client.name}{' '}
                          {og.client.company_name ? `(${og.client.company_name})` : ''}
                        </span>
                      )}
                    </div>
                    <div className="text-right font-mono text-[11px]">
                      {og.order?.total_qty ? `${og.order.total_qty.toLocaleString()} batch units | ` : ''}
                      {og.items.length} pending
                    </div>
                  </div>

                  <table className="w-full text-left text-xs border border-slate-300 border-collapse">
                    <thead>
                      <tr className="bg-slate-200 text-slate-900 font-bold border-b border-slate-300">
                        <th className="p-1.5 border-r border-slate-300 w-10 text-center">#</th>
                        <th className="p-1.5 border-r border-slate-300 w-40">Component</th>
                        <th className="p-1.5 border-r border-slate-300">Spec / Notes</th>
                        <th className="p-1.5 border-r border-slate-300 w-24 text-center">Qty</th>
                        <th className="p-1.5 w-28 text-center">Due Date</th>
                      </tr>
                    </thead>
                    <tbody>
                      {og.items.map((item, idx) => (
                        <tr key={item.id} className="border-b border-slate-200">
                          <td className="p-1.5 border-r border-slate-200 text-center font-mono">
                            {idx + 1}
                          </td>
                          <td className="p-1.5 border-r border-slate-200 font-semibold">
                            {item.component_name}
                          </td>
                          <td className="p-1.5 border-r border-slate-200 text-slate-700">
                            {[formatPrintingSummary(item.printing_details), item.description]
                              .filter(Boolean)
                              .join(' — ') ||
                              item.remarks ||
                              '-'}
                          </td>
                          <td className="p-1.5 border-r border-slate-200 text-center font-mono font-bold">
                            {(item.qty || og.order?.total_qty || 1).toLocaleString()}
                          </td>
                          <td className="p-1.5 text-center font-mono">
                            {item.timeline ? formatDate(item.timeline) : '-'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    );
  }

  const { mode, order } = printJob;
  const grouped = groupOrderIntoContextualSections(
    order.material_allocations,
    order.follow_up_steps
  );
  const batchDetails = sortBatchDetails(order.batch_details);
  const subtitle =
    mode === 'job_card'
      ? 'Factory Production Job Card • Traveler Sheet'
      : mode === 'follow_up'
      ? 'Production Order Follow-Up Checklist'
      : 'Complete Production Order Dossier • Materials & Follow-Up';

  return (
    <div data-print-sheet className="hidden print:block bg-white p-6 text-black">
      <div className="border-b-2 border-slate-900 pb-4 mb-6 flex justify-between items-start">
        <div>
          <h1 className="text-2xl font-black uppercase tracking-wider text-slate-950">
            Fragrance &amp; Fashion
          </h1>
          <p className="text-xs uppercase tracking-widest text-slate-700 font-semibold">
            {subtitle}
          </p>
        </div>
        <div className="text-right">
          <div className="inline-block px-3 py-1 bg-slate-950 text-white font-mono text-lg font-bold rounded">
            {order.order_no}
          </div>
          <p className="text-xs text-slate-600 mt-1 font-mono">
            Order Date: {formatDate(order.order_date || order.created_at)}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4 border border-slate-300 rounded p-4 mb-6 bg-slate-50 text-sm">
        <div>
          <p className="text-xs font-bold uppercase text-slate-700">Client / Brand</p>
          <p className="font-bold text-base text-slate-900">{order.client?.name || 'N/A'}</p>
          {order.client?.company_name && (
            <p className="text-xs text-slate-600">{order.client.company_name}</p>
          )}
          {order.client?.phone && (
            <p className="text-xs text-slate-600">Ph: {order.client.phone}</p>
          )}
        </div>
        <div>
          <p className="text-xs font-bold uppercase text-slate-700">Product Details</p>
          <p className="font-bold text-base text-slate-900">{order.product_name}</p>
          <p className="text-xs font-semibold text-slate-800">
            Total Units:{' '}
            <span className="font-mono text-sm">{(order.total_qty ?? 0).toLocaleString()}</span>
          </p>
          {order.due_date && (
            <p className="text-xs font-semibold text-slate-800">
              Target Due Date: <span className="font-mono">{formatDate(order.due_date)}</span>
            </p>
          )}
        </div>
        {Array.isArray(order.variants) && order.variants.length > 0 && (
          <div className="col-span-2 border-t border-slate-200 pt-2">
            <span className="text-xs font-bold uppercase text-slate-700 mr-2">
              Variants / Sizes:
            </span>
            <span className="text-xs font-mono">
              {order.variants.map((v) => String(v)).join(', ')}
            </span>
          </div>
        )}
        {order.notes && (
          <div className="col-span-2 border-t border-slate-200 pt-2">
            <span className="text-xs font-bold uppercase text-slate-700 mr-2">Notes:</span>
            <span className="text-xs italic text-slate-800">{order.notes}</span>
          </div>
        )}
      </div>

      {mode === 'combined' && (
        <div className="mb-8 space-y-4">
          {grouped.orderConfirmationStep && (
            <div className="border border-slate-300 rounded p-2.5 bg-slate-50 text-xs flex justify-between items-center">
              <div>
                <span className="font-bold uppercase text-slate-700 mr-2">
                  {grouped.orderConfirmationStep.sort_order}. {grouped.orderConfirmationStep.label}:
                </span>
                <span className="font-mono font-bold">
                  {STEP_STATUS_LABEL[grouped.orderConfirmationStep.status]}
                </span>
                {grouped.orderConfirmationStep.custom_message && (
                  <span className="ml-2 text-slate-700">
                    — {grouped.orderConfirmationStep.custom_message}
                  </span>
                )}
              </div>
              <span className="text-[11px] text-slate-500">
                {grouped.orderConfirmationStep.updated_by || 'Pending'}
              </span>
            </div>
          )}

          {grouped.sections.map((section) => {
            if (section.orderedSlots.length === 0) return null;
            return (
            <div key={section.id} className="space-y-2">
              <div className="bg-slate-900 text-white px-3 py-1.5 rounded text-xs font-bold flex items-center justify-between break-inside-avoid break-after-avoid">
                <span>
                  {section.number}. {section.title}
                </span>
              </div>

              {section.orderedSlots.map((slot) => {
                if (slot.kind === 'bom_group' || slot.kind === 'custom_allocations') {
                  return (
                    <div
                      key={
                        slot.kind === 'bom_group'
                          ? `print-bom-${slot.componentKey}`
                          : 'print-bom-custom'
                      }
                    >
                      {renderPrintBomTable(
                        slot.allocations,
                        slot.displayIndexStart,
                        order,
                        suppliers,
                        items
                      )}
                    </div>
                  );
                }
                if (slot.kind === 'follow_up_step') {
                  const st = slot.step;
                  return (
                    <div
                      key={`print-step-${st.id}`}
                      className="border border-slate-300 rounded px-2.5 py-1.5 text-xs flex flex-wrap justify-between items-center gap-2 bg-slate-50 break-inside-avoid"
                    >
                      <div>
                        <span className="font-mono text-slate-500 mr-1.5">#{st.sort_order}</span>
                        <span className="font-semibold text-slate-900">{st.label}</span>
                        {st.custom_message && (
                          <span className="ml-2 text-slate-700">— {st.custom_message}</span>
                        )}
                      </div>
                      <div className="flex items-center gap-3 font-mono text-[11px]">
                        <span className="font-bold">
                          {formatPrintStepStatus(st, order.material_allocations)}
                        </span>
                        {st.updated_by && (
                          <span className="text-slate-500">
                            {st.updated_by} ({formatDate(st.updated_at)})
                          </span>
                        )}
                      </div>
                    </div>
                  );
                }
                return (
                  <div key="print-batch-details">
                    {renderPrintBatchDetailsBlock(batchDetails)}
                  </div>
                );
              })}
            </div>
            );
          })}
        </div>
      )}

      {mode === 'job_card' && (
        <div className="mb-8 space-y-4">
          <h2 className="text-sm font-black uppercase tracking-wider text-slate-950">
            Materials &bull; Section Matrix
          </h2>
          {grouped.sections.map((section) => {
            const hasBomSlots = section.orderedSlots.some(
              (sl) =>
                sl.kind === 'bom_group' ||
                sl.kind === 'custom_allocations' ||
                (sl.kind === 'batch_details_slot' && batchDetails.length > 0)
            );
            if (!hasBomSlots) return null;

            return (
              <div key={section.id} className="space-y-2">
                <div className="bg-slate-900 text-white px-3 py-1.5 rounded text-xs font-bold break-inside-avoid break-after-avoid">
                  {section.number}. {section.title}
                </div>
                {section.orderedSlots.map((slot) => {
                  if (slot.kind === 'bom_group' || slot.kind === 'custom_allocations') {
                    return (
                      <div
                        key={
                          slot.kind === 'bom_group'
                            ? `jc-bom-${slot.componentKey}`
                            : 'jc-bom-custom'
                        }
                      >
                        {renderPrintBomTable(
                          slot.allocations,
                          slot.displayIndexStart,
                          order,
                          suppliers,
                          items
                        )}
                      </div>
                    );
                  }
                  if (slot.kind === 'batch_details_slot') {
                    return (
                      <div key="jc-batch-details">
                        {renderPrintBatchDetailsBlock(batchDetails)}
                      </div>
                    );
                  }
                  return null;
                })}
              </div>
            );
          })}
        </div>
      )}

      {mode === 'follow_up' && (
        <div className="mb-8 space-y-4">
          <h2 className="text-sm font-black uppercase tracking-wider text-slate-950">
            Contextual Order Follow-Up Checkpoints
          </h2>

          {grouped.orderConfirmationStep && (
            <div className="border border-slate-300 rounded p-2.5 bg-slate-50 text-xs flex justify-between items-center">
              <div>
                <span className="font-bold uppercase text-slate-700 mr-2">
                  {grouped.orderConfirmationStep.sort_order}. {grouped.orderConfirmationStep.label}:
                </span>
                <span className="font-mono font-bold">
                  {STEP_STATUS_LABEL[grouped.orderConfirmationStep.status]}
                </span>
                {grouped.orderConfirmationStep.custom_message && (
                  <span className="ml-2 text-slate-700">
                    — {grouped.orderConfirmationStep.custom_message}
                  </span>
                )}
              </div>
              <span className="text-[11px] text-slate-500">
                {grouped.orderConfirmationStep.updated_by || 'Pending'}
              </span>
            </div>
          )}

          <table className="w-full text-left text-xs border border-slate-300 border-collapse">
            <thead>
              <tr className="bg-slate-200 border-b border-slate-300 font-bold uppercase text-[10px] text-slate-800">
                <th className="p-2 border-r border-slate-300 w-10 text-center">#</th>
                <th className="p-2 border-r border-slate-300 w-40">Section</th>
                <th className="p-2 border-r border-slate-300 w-44">Checkpoint</th>
                <th className="p-2 border-r border-slate-300 w-20 text-center">Status</th>
                <th className="p-2 border-r border-slate-300">Custom Message / Note</th>
                <th className="p-2 w-28">Updated By</th>
              </tr>
            </thead>
            <tbody>
              {grouped.sections.flatMap((sec) =>
                sec.steps.map((step) => (
                  <tr key={step.id} className="border-b border-slate-200">
                    <td className="p-2 border-r border-slate-200 text-center font-mono">
                      {step.sort_order}
                    </td>
                    <td className="p-2 border-r border-slate-200 text-slate-600">{sec.title}</td>
                    <td className="p-2 border-r border-slate-200 font-semibold">{step.label}</td>
                    <td className="p-2 border-r border-slate-200 text-center font-mono font-bold">
                      {formatPrintStepStatus(step, order.material_allocations)}
                    </td>
                    <td className="p-2 border-r border-slate-200 text-slate-700">
                      {step.custom_message || '-'}
                    </td>
                    <td className="p-2 text-slate-600">
                      {step.updated_by ? `${step.updated_by} (${formatDate(step.updated_at)})` : '-'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Floor Signatures */}
      <div className="grid grid-cols-3 gap-8 pt-8 border-t-2 border-slate-300 text-center text-xs break-inside-avoid">
        <div className="border-t border-slate-400 pt-2">
          <p className="font-bold uppercase text-slate-800">Production Lead</p>
          <p className="text-[10px] text-slate-500">Sign &amp; Date</p>
        </div>
        <div className="border-t border-slate-400 pt-2">
          <p className="font-bold uppercase text-slate-800">Quality Assurance</p>
          <p className="text-[10px] text-slate-500">Verified &amp; Inspected</p>
        </div>
        <div className="border-t border-slate-400 pt-2">
          <p className="font-bold uppercase text-slate-800">Factory Dispatch Manager</p>
          <p className="text-[10px] text-slate-500">Final Sign-off</p>
        </div>
      </div>
    </div>
  );
}
