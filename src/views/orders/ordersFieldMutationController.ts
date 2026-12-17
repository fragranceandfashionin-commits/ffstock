import {
  OptimisticConcurrencyError,
  fetchFollowUpStepById,
  fetchMaterialAllocationById,
  fetchOrderBatchDetailById,
  updateFollowUpStep,
  updateMaterialAllocation,
  updateOrderBatchDetail,
} from '@/lib/queries';
import type {
  FollowUpStatus,
  MaterialAllocation,
  OrderBatchDetail,
  PrintingBottleEntry,
} from '@/lib/types/database';
import { getErrorMessage } from '@/lib/utils';
import {
  normalizePrintingDetails,
  serializePrintingDetails,
  sumPrintingDetailsQty,
} from './orderBomUtils';
import type {
  AllocationDraftOverride,
  OrdersMutationRuntime,
} from './ordersStoreTypes';

export type FieldMutationController = {
  hasInFlightAllocationField: (allocationId: string) => boolean;
  pruneIdleBaselines: () => void;
  flushPendingFieldSaves: () => Promise<void>;
  flushAllocationDrafts: (
    alloc: MaterialAllocation,
    drafts?: AllocationDraftOverride
  ) => Promise<{ ok: boolean; alloc: MaterialAllocation }>;
  saveStepStatus: (
    orderId: string,
    stepId: string,
    nextStatus: FollowUpStatus
  ) => Promise<void>;
  saveStepMessage: (
    orderId: string,
    stepId: string,
    nextMessage: string
  ) => Promise<boolean>;
  saveAllocationField: (
    allocationId: string,
    field: keyof MaterialAllocation,
    value: string | number | PrintingBottleEntry[] | null
  ) => Promise<boolean>;
  saveBatchDetailUpdate: (
    orderId: string,
    batchDetailId: string,
    patch: Partial<Pick<OrderBatchDetail, 'fragrance_name' | 'party_name' | 'variants'>>
  ) => Promise<boolean>;
};

/**
 * Encapsulates field-level sequence guards, baseline rollback snapshots,
 * in-flight promise deduplication, and optimistic concurrency handling
 * for steps, BOM allocations, and batch details.
 */
export function createFieldMutationController(
  runtime: OrdersMutationRuntime
): FieldMutationController {
  const fieldSeq = new Map<string, number>();
  const inflightBaseline = new Map<string, unknown>();
  const inFlightFieldTarget = new Map<string, unknown>();
  const inFlightFieldPromise = new Map<string, Promise<boolean>>();

  const nextSeq = (key: string): number => {
    const seq = (fieldSeq.get(key) ?? 0) + 1;
    fieldSeq.set(key, seq);
    return seq;
  };

  const hasInFlightAllocationField = (allocationId: string): boolean =>
    Array.from(inFlightFieldPromise.keys()).some((k) => k.startsWith(`${allocationId}:`));

  const pruneIdleBaselines = () => {
    for (const key of Array.from(inflightBaseline.keys())) {
      if (!inFlightFieldPromise.has(key)) {
        inflightBaseline.delete(key);
      }
    }
  };

  const flushPendingFieldSaves = async () => {
    const pending = Array.from(inFlightFieldPromise.values());
    if (pending.length > 0) {
      await Promise.allSettled(pending);
    }
  };

  async function runOptimisticFieldUpdate<TBaseline, TSaved>(opts: {
    seqKey: string;
    entityId: string;
    baselineValue: TBaseline;
    offlineError: string;
    fallbackError: string;
    applyOptimistic: () => void;
    persist: () => Promise<TSaved>;
    applySaved: (saved: TSaved) => void;
    applyRollback: (baseline: TBaseline) => void;
    onConflictRefetch?: () => Promise<void>;
    trackInFlight?: { target: unknown };
  }): Promise<boolean> {
    if (!inflightBaseline.has(opts.seqKey)) {
      inflightBaseline.set(opts.seqKey, opts.baselineValue);
    }
    const seq = nextSeq(opts.seqKey);
    const release = runtime.beginMutation([opts.entityId]);
    if (opts.trackInFlight) {
      inFlightFieldTarget.set(opts.seqKey, opts.trackInFlight.target);
    }
    opts.applyOptimistic();

    const task = (async (): Promise<boolean> => {
      try {
        if (runtime.isOffline()) {
          throw new Error(opts.offlineError);
        }
        const saved = await opts.persist();
        if (!runtime.isMounted()) return false;
        runtime.markLocalIds([opts.entityId]);
        if (fieldSeq.get(opts.seqKey) === seq) {
          inflightBaseline.delete(opts.seqKey);
          opts.applySaved(saved);
        }
        return true;
      } catch (err) {
        if (!runtime.isMounted()) return false;
        if (err instanceof OptimisticConcurrencyError && opts.onConflictRefetch) {
          inflightBaseline.delete(opts.seqKey);
          await opts.onConflictRefetch();
          runtime.toast.warning(err.message);
          return false;
        }
        if (fieldSeq.get(opts.seqKey) === seq) {
          const rollback = inflightBaseline.has(opts.seqKey)
            ? (inflightBaseline.get(opts.seqKey) as TBaseline)
            : opts.baselineValue;
          inflightBaseline.delete(opts.seqKey);
          opts.applyRollback(rollback);
        }
        runtime.toast.error(getErrorMessage(err, opts.fallbackError));
        return false;
      } finally {
        if (opts.trackInFlight && fieldSeq.get(opts.seqKey) === seq) {
          inFlightFieldTarget.delete(opts.seqKey);
          inFlightFieldPromise.delete(opts.seqKey);
        }
        release();
      }
    })();

    if (opts.trackInFlight) {
      inFlightFieldPromise.set(opts.seqKey, task);
    }
    return task;
  }

  const saveStepStatus = async (
    orderId: string,
    stepId: string,
    nextStatus: FollowUpStatus
  ) => {
    if (!runtime.canEditFollowUps()) {
      runtime.toast.error(
        'Permission denied: Only Admin and Procurement Officer can update follow-up steps.'
      );
      return;
    }
    const targetOrder = runtime.getOrders().find((o) => o.id === orderId);
    const targetStep = targetOrder?.follow_up_steps.find((s) => s.id === stepId);
    if (!targetStep || targetStep.status === nextStatus) return;

    await runOptimisticFieldUpdate({
      seqKey: `step:${stepId}:status`,
      entityId: stepId,
      baselineValue: targetStep.status,
      offlineError: 'Workstation is offline. Reconnect before updating follow-up status.',
      fallbackError: 'Failed to update follow-up step status',
      applyOptimistic: () => runtime.patchStep(orderId, stepId, { status: nextStatus }),
      persist: () => updateFollowUpStep(stepId, { status: nextStatus }),
      applySaved: (saved) =>
        runtime.patchStep(orderId, stepId, {
          status: saved.status,
          updated_by: saved.updated_by,
          updated_by_user_id: saved.updated_by_user_id,
          updated_at: saved.updated_at,
        }),
      applyRollback: (prevStatus) => runtime.patchStep(orderId, stepId, { status: prevStatus }),
    });
  };

  const saveStepMessage = async (
    orderId: string,
    stepId: string,
    nextMessage: string
  ): Promise<boolean> => {
    if (!runtime.canEditFollowUps()) {
      runtime.toast.error(
        'Permission denied: Only Admin and Procurement Officer can update follow-up notes.'
      );
      return false;
    }
    const targetOrder = runtime.getOrders().find((o) => o.id === orderId);
    const targetStep = targetOrder?.follow_up_steps.find((s) => s.id === stepId);
    if (!targetStep) return false;

    const expectedUpdatedAt = targetStep.updated_at;
    const normalized = nextMessage.trim() || null;

    return runOptimisticFieldUpdate({
      seqKey: `step:${stepId}:custom_message`,
      entityId: stepId,
      baselineValue: targetStep.custom_message,
      offlineError: 'Workstation is offline. Your unsaved draft is preserved locally.',
      fallbackError: 'Failed to save follow-up message',
      applyOptimistic: () => runtime.patchStep(orderId, stepId, { custom_message: normalized }),
      persist: () =>
        updateFollowUpStep(stepId, { custom_message: normalized }, { expectedUpdatedAt }),
      applySaved: (saved) =>
        runtime.patchStep(orderId, stepId, {
          custom_message: saved.custom_message,
          updated_by: saved.updated_by,
          updated_by_user_id: saved.updated_by_user_id,
          updated_at: saved.updated_at,
        }),
      applyRollback: (prevMessage) =>
        runtime.patchStep(orderId, stepId, { custom_message: prevMessage }),
      onConflictRefetch: async () => {
        const latest = await fetchFollowUpStepById(stepId).catch(() => null);
        if (latest && runtime.isMounted()) {
          runtime.patchStep(orderId, stepId, latest);
        }
      },
    });
  };

  const saveAllocationField = async (
    allocationId: string,
    field: keyof MaterialAllocation,
    value: string | number | PrintingBottleEntry[] | null
  ): Promise<boolean> => {
    if (!runtime.canEditOrders()) {
      runtime.toast.error(
        'Permission denied: You do not have permission to modify order allocations.'
      );
      return false;
    }

    const targetOrder = runtime.getOrders().find((o) =>
      o.material_allocations.some((a) => a.id === allocationId)
    );
    if (targetOrder && (targetOrder.status === 'completed' || targetOrder.status === 'cancelled')) {
      runtime.toast.error(
        `Order ${targetOrder.order_no} is ${targetOrder.status} and locked in read-only mode.`
      );
      return false;
    }

    const targetAlloc = targetOrder?.material_allocations.find((a) => a.id === allocationId);
    const expectedUpdatedAt =
      field === 'printing_details' ? (targetAlloc?.updated_at ?? null) : null;

    let updatePayload: Partial<MaterialAllocation>;
    let rollbackPatch: Partial<MaterialAllocation>;
    let trackedTarget: unknown = value;

    if (field === 'printing_details') {
      const normalizedDetails = normalizePrintingDetails(
        Array.isArray(value) ? (value as PrintingBottleEntry[]) : []
      );
      const derivedQty = sumPrintingDetailsQty(normalizedDetails);
      const fallbackOrderQty =
        targetOrder && targetOrder.total_qty > 0 ? targetOrder.total_qty : undefined;
      updatePayload =
        derivedQty > 0
          ? { printing_details: normalizedDetails, qty: derivedQty }
          : fallbackOrderQty !== undefined
          ? { printing_details: normalizedDetails, qty: fallbackOrderQty }
          : { printing_details: normalizedDetails };
      rollbackPatch = {
        printing_details: targetAlloc?.printing_details ?? [],
        qty: targetAlloc?.qty,
      };
      trackedTarget = serializePrintingDetails(normalizedDetails);
    } else {
      updatePayload = { [field]: value } as Partial<MaterialAllocation>;
      rollbackPatch = {
        [field]: targetAlloc ? targetAlloc[field] : undefined,
      } as Partial<MaterialAllocation>;
    }

    return runOptimisticFieldUpdate({
      seqKey: `${allocationId}:${String(field)}`,
      entityId: allocationId,
      baselineValue: rollbackPatch,
      offlineError: 'Workstation is offline. Reconnect before modifying material details.',
      fallbackError: 'Failed to update allocation',
      trackInFlight: { target: trackedTarget },
      applyOptimistic: () => runtime.patchAllocation(allocationId, updatePayload),
      persist: () =>
        updateMaterialAllocation(
          allocationId,
          updatePayload,
          expectedUpdatedAt ? { expectedUpdatedAt } : undefined
        ),
      applySaved: (saved) =>
        runtime.patchAllocation(allocationId, {
          ...(saved.updated_at !== undefined ? { updated_at: saved.updated_at } : {}),
          ...(field === 'printing_details'
            ? { printing_details: saved.printing_details, qty: saved.qty }
            : {}),
        }),
      applyRollback: (baseline) => runtime.patchAllocation(allocationId, baseline),
      onConflictRefetch: async () => {
        const latest = await fetchMaterialAllocationById(allocationId).catch(() => null);
        if (latest && runtime.isMounted()) {
          runtime.patchAllocation(allocationId, latest);
        }
      },
    });
  };

  const flushAllocationDrafts = async (
    alloc: MaterialAllocation,
    drafts?: AllocationDraftOverride
  ): Promise<{ ok: boolean; alloc: MaterialAllocation }> => {
    if (!drafts) return { ok: true, alloc };
    let nextAlloc = { ...alloc };

    const commitOrAwaitField = async (
      field: 'description' | 'qty' | 'location' | 'timeline' | 'printing_details',
      desiredVal: string | number | PrintingBottleEntry[] | null,
      currentSavedVal: string | number | PrintingBottleEntry[] | null
    ): Promise<boolean> => {
      const fieldKey = `${alloc.id}:${field}`;
      const existingPromise = inFlightFieldPromise.get(fieldKey);
      const inFlightTarget = inFlightFieldTarget.get(fieldKey);
      const targetComparable =
        field === 'printing_details'
          ? serializePrintingDetails(desiredVal as PrintingBottleEntry[] | null)
          : desiredVal;
      const currentComparable =
        field === 'printing_details'
          ? serializePrintingDetails(currentSavedVal as PrintingBottleEntry[] | null)
          : currentSavedVal;

      if (existingPromise && inFlightTarget === targetComparable) {
        return await existingPromise;
      }
      if (targetComparable === currentComparable) {
        return true;
      }
      return await saveAllocationField(alloc.id, field, desiredVal);
    };

    let flushedPrinting = false;
    if (drafts.printing_details !== undefined) {
      const normalizedDetails = normalizePrintingDetails(drafts.printing_details);
      const ok = await commitOrAwaitField(
        'printing_details',
        normalizedDetails,
        alloc.printing_details ?? []
      );
      if (!ok) return { ok: false, alloc: nextAlloc };
      const derivedQty = sumPrintingDetailsQty(normalizedDetails);
      const parentOrderQty = runtime
        .getOrders()
        .find((o) => o.id === alloc.order_id)?.total_qty;
      const nextQty =
        derivedQty > 0
          ? derivedQty
          : parentOrderQty && parentOrderQty > 0
          ? parentOrderQty
          : nextAlloc.qty;
      nextAlloc = {
        ...nextAlloc,
        printing_details: normalizedDetails,
        qty: nextQty,
      };
      flushedPrinting = derivedQty > 0 || (alloc.printing_details?.length ?? 0) > 0;
    }

    if (drafts.description !== undefined) {
      const normalizedDesc = drafts.description?.trim() || null;
      const ok = await commitOrAwaitField(
        'description',
        normalizedDesc,
        alloc.description ?? null
      );
      if (!ok) return { ok: false, alloc: nextAlloc };
      nextAlloc = { ...nextAlloc, description: normalizedDesc };
    }

    if (!flushedPrinting && drafts.qty !== undefined && drafts.qty > 0) {
      const ok = await commitOrAwaitField('qty', drafts.qty, alloc.qty ?? null);
      if (!ok) return { ok: false, alloc: nextAlloc };
      nextAlloc = { ...nextAlloc, qty: drafts.qty };
    }

    if (drafts.location !== undefined) {
      const normalizedLoc = drafts.location?.trim() || null;
      const ok = await commitOrAwaitField('location', normalizedLoc, alloc.location ?? null);
      if (!ok) return { ok: false, alloc: nextAlloc };
      nextAlloc = { ...nextAlloc, location: normalizedLoc ?? 'Raw Stock Bay A' };
    }

    if (drafts.timeline !== undefined) {
      const normalizedTimeline = drafts.timeline || null;
      const ok = await commitOrAwaitField('timeline', normalizedTimeline, alloc.timeline ?? null);
      if (!ok) return { ok: false, alloc: nextAlloc };
      nextAlloc = { ...nextAlloc, timeline: normalizedTimeline };
    }

    return { ok: true, alloc: nextAlloc };
  };

  const saveBatchDetailUpdate = async (
    orderId: string,
    batchDetailId: string,
    patch: Partial<Pick<OrderBatchDetail, 'fragrance_name' | 'party_name' | 'variants'>>
  ): Promise<boolean> => {
    if (!runtime.canEditOrders()) {
      runtime.toast.error(
        'Permission denied: Only Admin and Procurement Officer can update batch details.'
      );
      return false;
    }
    const targetOrder = runtime.getOrders().find((o) => o.id === orderId);
    if (targetOrder && (targetOrder.status === 'completed' || targetOrder.status === 'cancelled')) {
      runtime.toast.error(
        `Order ${targetOrder.order_no} is ${targetOrder.status} and locked.`
      );
      return false;
    }
    const existingRow = targetOrder?.batch_details?.find((b) => b.id === batchDetailId);
    if (!existingRow) return false;

    const expectedUpdatedAt =
      patch.variants !== undefined ? existingRow.updated_at : null;
    const patchKeys = Object.keys(patch).sort().join(',');

    const optimisticPatch: Partial<OrderBatchDetail> = { ...patch };
    if (patch.fragrance_name !== undefined) {
      optimisticPatch.fragrance_name = patch.fragrance_name.trim();
    }
    if (patch.party_name !== undefined) {
      optimisticPatch.party_name = patch.party_name?.trim() || null;
    }
    if (patch.variants !== undefined) {
      optimisticPatch.total_qty = patch.variants.reduce(
        (sum, v) => sum + (Number(v.qty) || 0),
        0
      );
    }

    return runOptimisticFieldUpdate({
      seqKey: `batch:${batchDetailId}:${patchKeys}`,
      entityId: batchDetailId,
      baselineValue: {
        fragrance_name: existingRow.fragrance_name,
        party_name: existingRow.party_name,
        variants: existingRow.variants,
        total_qty: existingRow.total_qty,
      } satisfies Partial<OrderBatchDetail>,
      offlineError: 'Workstation is offline. Reconnect before updating batch details.',
      fallbackError: 'Failed to update batch detail',
      applyOptimistic: () => runtime.patchBatchDetail(orderId, batchDetailId, optimisticPatch),
      persist: () =>
        updateOrderBatchDetail(
          batchDetailId,
          patch,
          expectedUpdatedAt ? { expectedUpdatedAt } : undefined
        ),
      applySaved: (saved) => runtime.patchBatchDetail(orderId, batchDetailId, saved),
      applyRollback: (baseline) => runtime.patchBatchDetail(orderId, batchDetailId, baseline),
      onConflictRefetch: async () => {
        const latest = await fetchOrderBatchDetailById(batchDetailId).catch(() => null);
        if (latest && runtime.isMounted()) {
          runtime.patchBatchDetail(orderId, batchDetailId, latest);
        }
      },
    });
  };

  return {
    hasInFlightAllocationField,
    pruneIdleBaselines,
    flushPendingFieldSaves,
    flushAllocationDrafts,
    saveStepStatus,
    saveStepMessage,
    saveAllocationField,
    saveBatchDetailUpdate,
  };
}
