import { ConfirmModal } from '@/components/ui';
import type { MaterialAllocation, UnifiedProductionOrder } from '@/lib/types/database';
import { computeOrderFollowUpStats } from '../follow-up/followUpUtils';
import type { AllocationDraftOverride } from './useUnifiedOrdersData';

export type OrderLifecycleModalsProps = {
  finishingConfirmTarget: {
    alloc: MaterialAllocation;
    order: UnifiedProductionOrder | null;
    drafts?: AllocationDraftOverride;
    mode: 'initiate' | 'custom';
  } | null;
  onCloseFinishing: () => void;
  onConfirmFinishing: () => void;

  completeModalOrder: UnifiedProductionOrder | null;
  completing: boolean;
  onCloseComplete: () => void;
  onConfirmComplete: () => void;

  cancelModalOrder: UnifiedProductionOrder | null;
  cancelling: boolean;
  onCloseCancel: () => void;
  onConfirmCancel: () => void;

  reopenModalOrder: UnifiedProductionOrder | null;
  reopening: boolean;
  onCloseReopen: () => void;
  onConfirmReopen: () => void;

  repeatModalOrder: UnifiedProductionOrder | null;
  repeating: boolean;
  onCloseRepeat: () => void;
  onConfirmRepeat: () => void;

  revertModalTarget: {
    alloc: MaterialAllocation;
    orderStatus?: UnifiedProductionOrder['status'];
    orderNo?: string;
  } | null;
  reverting: boolean;
  onCloseRevert: () => void;
  onConfirmRevert: () => void;

  deleteModalOrder: UnifiedProductionOrder | null;
  deleting: boolean;
  onCloseDeleteOrder: () => void;
  onConfirmDeleteOrder: () => void;
  onSwitchDeleteToCancel: (order: UnifiedProductionOrder) => void;

  deleteAllocTarget: {
    allocationId: string;
    componentName: string;
  } | null;
  deletingAlloc: boolean;
  onCloseDeleteAlloc: () => void;
  onConfirmDeleteAlloc: () => void;

  deleteBatchTarget: {
    orderId: string;
    batchDetailId: string;
    fragranceName: string;
    orderNo?: string;
  } | null;
  deletingBatch: boolean;
  onCloseDeleteBatch: () => void;
  onConfirmDeleteBatch: () => void;
  canForceDelete?: boolean;
};

export function OrderLifecycleModals({
  finishingConfirmTarget,
  onCloseFinishing,
  onConfirmFinishing,
  completeModalOrder,
  completing,
  onCloseComplete,
  onConfirmComplete,
  cancelModalOrder,
  cancelling,
  onCloseCancel,
  onConfirmCancel,
  reopenModalOrder,
  reopening,
  onCloseReopen,
  onConfirmReopen,
  repeatModalOrder,
  repeating,
  onCloseRepeat,
  onConfirmRepeat,
  revertModalTarget,
  reverting,
  onCloseRevert,
  onConfirmRevert,
  deleteModalOrder,
  deleting,
  onCloseDeleteOrder,
  onConfirmDeleteOrder,
  onSwitchDeleteToCancel,
  deleteAllocTarget,
  deletingAlloc,
  onCloseDeleteAlloc,
  onConfirmDeleteAlloc,
  deleteBatchTarget,
  deletingBatch,
  onCloseDeleteBatch,
  onConfirmDeleteBatch,
  canForceDelete = false,
}: OrderLifecycleModalsProps) {
  return (
    <>
      {finishingConfirmTarget && (
        <ConfirmModal
          isOpen={Boolean(finishingConfirmTarget)}
          title={`Mark ${finishingConfirmTarget.alloc.component_name} Done Early?`}
          message={`The "Bottles" material line on ${
            finishingConfirmTarget.order?.order_no || 'this order'
          } is still pending intake.\n\nFinishing services (${finishingConfirmTarget.alloc.component_name}) normally process the order's inwarded bottles. Do you still want to proceed?`}
          confirmText="Yes, Proceed Anyway"
          variant="warning"
          onConfirm={onConfirmFinishing}
          onClose={onCloseFinishing}
        />
      )}

      {completeModalOrder &&
        (() => {
          const pendingBomCount = completeModalOrder.material_allocations.filter(
            (a) => a.status === 'pending'
          ).length;
          const fStats = computeOrderFollowUpStats(
            completeModalOrder.follow_up_steps,
            completeModalOrder.material_allocations
          );
          const warnings: string[] = [];
          if (pendingBomCount > 0) {
            warnings.push(`${pendingBomCount} material(s) are still pending receipt`);
          }
          if (fStats.noCount > 0) {
            warnings.push(`${fStats.noCount} follow-up checkpoint(s) are blocked ("No")`);
          }
          if (fStats.totalSteps > 0 && !fStats.isConfirmed) {
            warnings.push('client Order Confirmation is not yet marked "Yes"');
          }
          if (fStats.pendingCount > 0) {
            warnings.push(`${fStats.pendingCount} follow-up checkpoint(s) are still pending`);
          }

          return (
            <ConfirmModal
              isOpen={Boolean(completeModalOrder)}
              title={`Complete Order ${completeModalOrder.order_no}?`}
              message={
                warnings.length > 0
                  ? `Warning: ${warnings.join('; ')}.\n\nAre you sure you want to finalize this order and archive it to Order History?`
                  : 'All materials and follow-up steps are complete! Completing this order will record completion time and move it to Order History.'
              }
              confirmText={completing ? 'Completing...' : 'Yes, Complete Order'}
              loading={completing}
              variant={warnings.length > 0 ? 'warning' : 'primary'}
              onConfirm={onConfirmComplete}
              onClose={onCloseComplete}
            />
          );
        })()}

      {cancelModalOrder && (
        <ConfirmModal
          isOpen={Boolean(cancelModalOrder)}
          title={`Cancel Order ${cancelModalOrder.order_no}?`}
          message={
            cancelModalOrder.material_allocations.some((a) => a.status === 'received')
              ? `Cancelling "${cancelModalOrder.product_name}" will archive it as Cancelled (read-only).\n\nNote: ${
                  cancelModalOrder.material_allocations.filter((a) => a.status === 'received')
                    .length
                } component(s) have already been marked received and will remain in your inventory ledger unless reverted first.`
              : `Cancelling "${cancelModalOrder.product_name}" will archive this order as Cancelled (read-only). You can reopen it later if needed.`
          }
          confirmText={cancelling ? 'Cancelling...' : 'Yes, Cancel Order'}
          loading={cancelling}
          variant="warning"
          onConfirm={onConfirmCancel}
          onClose={onCloseCancel}
        />
      )}

      {reopenModalOrder && (
        <ConfirmModal
          isOpen={Boolean(reopenModalOrder)}
          title={`Reopen Order ${reopenModalOrder.order_no}?`}
          message={`This will restore "${reopenModalOrder.product_name}" back to active production status based on its material and batch progress.`}
          confirmText={reopening ? 'Reopening...' : 'Yes, Reopen Order'}
          loading={reopening}
          variant="warning"
          onConfirm={onConfirmReopen}
          onClose={onCloseReopen}
        />
      )}

      {repeatModalOrder && (
        <ConfirmModal
          isOpen={Boolean(repeatModalOrder)}
          title={`Repeat Order ${repeatModalOrder.order_no}?`}
          message={`This will clone "${repeatModalOrder.product_name}" for "${
            repeatModalOrder.client?.name || 'Client'
          }" into a new pending production order with applicable material lines reset to pending (keeping Not Applicable exclusions).`}
          confirmText={repeating ? 'Cloning Order...' : 'Yes, Repeat Order'}
          loading={repeating}
          variant="primary"
          onConfirm={onConfirmRepeat}
          onClose={onCloseRepeat}
        />
      )}

      {revertModalTarget && (
        <ConfirmModal
          isOpen={Boolean(revertModalTarget)}
          title={`Revert ${revertModalTarget.alloc.component_name}?`}
          message={`Are you sure you want to revert "${revertModalTarget.alloc.component_name}"${
            revertModalTarget.orderNo ? ` on ${revertModalTarget.orderNo}` : ''
          } back to pending?\n\nAny linked unconsumed inward batch or stock receipt created by this intake will be deleted or unlinked from the ledger.`}
          confirmText={reverting ? 'Reverting...' : 'Yes, Revert to Pending'}
          loading={reverting}
          variant="warning"
          onConfirm={onConfirmRevert}
          onClose={onCloseRevert}
        />
      )}

      {deleteModalOrder &&
        (() => {
          const receivedProtectionCount = deleteModalOrder.material_allocations.filter(
            (a) => a.status === 'received' || Boolean(a.inward_batch_id || a.receipt_id)
          ).length;
          const isProtectedByReceived = receivedProtectionCount > 0 && !canForceDelete;

          return (
            <ConfirmModal
              isOpen={Boolean(deleteModalOrder)}
              title={
                isProtectedByReceived
                  ? `Cannot Delete ${deleteModalOrder.order_no} Directly`
                  : canForceDelete && receivedProtectionCount > 0
                  ? `Force Delete Production Order ${deleteModalOrder.order_no}?`
                  : `Delete Production Order ${deleteModalOrder.order_no}?`
              }
              message={
                isProtectedByReceived
                  ? `${receivedProtectionCount} material(s) on "${deleteModalOrder.product_name}" have already been received into inventory.\n\nTo protect inventory ledger integrity, orders with received materials cannot be cascade-deleted. Either revert all received materials first, or Cancel this order instead to archive it cleanly.`
                  : canForceDelete && receivedProtectionCount > 0
                  ? `Are you sure you want to permanently force-delete order "${deleteModalOrder.product_name}" (${deleteModalOrder.order_no})? All linked BOM allocations, follow-up records, and finishing ledger receipts will also be permanently deleted. This action cannot be undone.`
                  : `Are you sure you want to permanently delete order "${deleteModalOrder.product_name}" for client "${
                      deleteModalOrder.client?.name || 'Client'
                    }" (${deleteModalOrder.total_qty.toLocaleString()} units)?\n\nAll pending material allocations and follow-up records will be permanently deleted via cascade.`
              }
              confirmText={
                isProtectedByReceived
                  ? deleteModalOrder.status === 'cancelled'
                    ? 'Close'
                    : 'Cancel Order Instead'
                  : deleting
                  ? 'Deleting...'
                  : 'Delete Order'
              }
              loading={deleting}
              variant={isProtectedByReceived ? 'warning' : 'danger'}
              onConfirm={() => {
                if (isProtectedByReceived) {
                  const target = deleteModalOrder;
                  onCloseDeleteOrder();
                  if (target.status !== 'cancelled') {
                    onSwitchDeleteToCancel(target);
                  }
                  return;
                }
                onConfirmDeleteOrder();
              }}
              onClose={onCloseDeleteOrder}
            />
          );
        })()}

      {deleteAllocTarget && (
        <ConfirmModal
          isOpen={Boolean(deleteAllocTarget)}
          title={`Remove "${deleteAllocTarget.componentName}" Row?`}
          message={`Are you sure you want to delete this pending "${deleteAllocTarget.componentName}" material line? Any entered specs, supplier assignment, or printing breakdown on this row will be permanently removed.`}
          confirmText={deletingAlloc ? 'Removing...' : 'Yes, Remove Row'}
          loading={deletingAlloc}
          variant="danger"
          onConfirm={onConfirmDeleteAlloc}
          onClose={onCloseDeleteAlloc}
        />
      )}

      {deleteBatchTarget && (
        <ConfirmModal
          isOpen={Boolean(deleteBatchTarget)}
          title={`Remove Fragrance "${deleteBatchTarget.fragranceName}"?`}
          message={`Are you sure you want to delete "${deleteBatchTarget.fragranceName}"${
            deleteBatchTarget.orderNo ? ` from ${deleteBatchTarget.orderNo}` : ''
          }? All variant quantities on this fragrance entry will be permanently removed.`}
          confirmText={deletingBatch ? 'Removing...' : 'Yes, Remove Fragrance'}
          loading={deletingBatch}
          variant="danger"
          onConfirm={onConfirmDeleteBatch}
          onClose={onCloseDeleteBatch}
        />
      )}
    </>
  );
}
