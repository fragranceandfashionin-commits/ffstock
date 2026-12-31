import { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import { Tag, Boxes, PackagePlus, ArrowRightLeft } from 'lucide-react';
import { PageHeader, ErrorBanner, Button, ConfirmModal } from '@/components/ui';
import { useToast } from '@/components/Toast';
import {
  fetchItems,
  fetchStages,
  fetchComponentStockSummary,
  fetchSuppliers,
  fetchBatches,
  fetchUsedBatchIds,
  filterCaps,
  filterAtomizers,
  filterBoxes,
  fetchBatchAllocations,
  fetchMovements,
  fetchDispatches,
  fetchItemStockReceipts,
  fetchPagedRows,
  forceDeleteRecord,
  formatForceDeleteCascadeNote,
} from '@/lib/queries';
import { invalidateCache } from '@/lib/cache';
import { supabase, type Item, type ComponentStockSummary, type Supplier, type BatchWithRelations, type BatchAllocationWithRelations } from '@/lib/supabase';
import type { View } from '@/lib/types';
import type { NavigationContext } from '@/components/AppShell';
import { getErrorMessage } from '@/lib/utils';
import { useAuth } from '@/lib/auth';

import { ItemCatalogueTab } from './items/ItemCatalogueTab';
import { InwardBatchesTab } from './items/InwardBatchesTab';
import { InwardStockModal } from './items/InwardStockModal';
import { AddItemModal } from './items/AddItemModal';
import { EditItemModal } from './items/EditItemModal';
import { ItemAuditModal } from './items/ItemAuditModal';
import { AllocateModal } from './items/AllocateModal';
import type { CategoryAggregates } from './items/types';

export type ItemsViewProps = {
  initialItemId?: string;
  initialBatchId?: string;
  initialOpenInwardModal?: boolean;
  initialActiveTab?: 'catalogue' | 'batches';
  onViewChange?: (view: View, context?: NavigationContext) => void;
};

export function ItemsView({
  initialItemId,
  initialBatchId,
  initialOpenInwardModal,
  initialActiveTab,
  onViewChange,
}: ItemsViewProps = {}) {
  const { canPerform, role, canForceDelete } = useAuth();
  const toast = useToast();

  // Navigation Tabs State: 'catalogue' (SKU Master) vs 'batches' (Inward Batches Ledger)
  const [activeTab, setActiveTab] = useState<'catalogue' | 'batches'>(initialActiveTab || 'catalogue');

  // Core Data
  const [items, setItems] = useState<Item[] | null>(null);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [batches, setBatches] = useState<BatchWithRelations[]>([]);
  const [usedBatchIds, setUsedBatchIds] = useState<Set<string>>(new Set());
  const [stockSummaryMap, setStockSummaryMap] = useState<Map<string, ComponentStockSummary>>(new Map());
  const [allocations, setAllocations] = useState<BatchAllocationWithRelations[]>([]);

  const caps = useMemo(() => filterCaps(items ?? []), [items]);
  const atomizers = useMemo(() => filterAtomizers(items ?? []), [items]);
  const boxes = useMemo(() => filterBoxes(items ?? []), [items]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filter & Search State
  const [searchQuery, setSearchQuery] = useState(initialBatchId || '');
  const [selectedCategoryFilter, setSelectedCategoryFilter] = useState<string>('ALL');

  // Modal States
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingItem, setEditingItem] = useState<Item | null>(null);
  const [deleteModalItem, setDeleteModalItem] = useState<{ id: string; name: string } | null>(null);
  const [deletingItem, setDeletingItem] = useState(false);

  const [showInwardModal, setShowInwardModal] = useState(Boolean(initialOpenInwardModal));
  const [preselectedInwardItemId, setPreselectedInwardItemId] = useState(initialItemId || '');
  const [deleteModalBatch, setDeleteModalBatch] = useState<BatchWithRelations | null>(null);
  const [deletingBatch, setDeletingBatch] = useState(false);
  const [allocateModalBatch, setAllocateModalBatch] = useState<BatchWithRelations | null>(null);

  const [inspectedItemSummary, setInspectedItemSummary] = useState<ComponentStockSummary | null>(null);
  const lastHandledItemIdRef = useRef<string | null>(null);

  const load = useCallback(async (isSilent = false) => {
    if (!isSilent) setLoading(true);
    setError(null);
    try {
      const [itms, stgs, supps, b, allocs, movs, disps, receipts, orderAllocs] = await Promise.all([
        fetchItems(),
        fetchStages().catch(() => []),
        fetchSuppliers().catch(() => [] as Supplier[]),
        fetchBatches().catch(() => [] as BatchWithRelations[]),
        fetchBatchAllocations().catch(() => [] as BatchAllocationWithRelations[]),
        fetchMovements().catch(() => []),
        fetchDispatches().catch(() => []),
        fetchItemStockReceipts().catch(() => []),
        fetchPagedRows<{ inward_batch_id?: string | null }>('material_allocations', {
          select: 'inward_batch_id',
          notNull: 'inward_batch_id',
          order: { column: 'id', ascending: true },
        }).catch(() => [] as { inward_batch_id?: string | null }[]),
      ]);

      const [summary, used] = await Promise.all([
        fetchComponentStockSummary(null, {
          items: itms,
          stages: stgs,
          batches: b,
          movements: movs,
          dispatches: disps,
          receipts,
          allocations: allocs,
        }).catch(() => [] as ComponentStockSummary[]),
        fetchUsedBatchIds({
          movements: movs,
          dispatches: disps,
          allocations: allocs,
          orderAllocations: orderAllocs,
        }).catch(() => new Set<string>()),
      ]);

      setItems(itms);
      setSuppliers(supps);
      setBatches(b);
      setUsedBatchIds(used);
      setAllocations(allocs);

      const sMap = new Map<string, ComponentStockSummary>();
      for (const s of summary) sMap.set(s.item.id, s);
      setStockSummaryMap(sMap);

      if (initialItemId && lastHandledItemIdRef.current !== initialItemId && sMap.has(initialItemId)) {
        lastHandledItemIdRef.current = initialItemId;
        setInspectedItemSummary(sMap.get(initialItemId) || null);
      }
    } catch (err) {
      setError(getErrorMessage(err, 'Failed to load stock catalogue and batches'));
    } finally {
      if (!isSilent) setLoading(false);
    }
  }, [initialItemId]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (initialBatchId) {
      setSearchQuery(initialBatchId);
    }
  }, [initialBatchId]);

  useEffect(() => {
    if (initialActiveTab) {
      setActiveTab(initialActiveTab);
    }
  }, [initialActiveTab]);

  useEffect(() => {
    if (initialOpenInwardModal) {
      setShowInwardModal(true);
      if (initialItemId) setPreselectedInwardItemId(initialItemId);
    }
  }, [initialOpenInwardModal, initialItemId]);

  // Realtime multi-user live sync with targeted prefix invalidation
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const dirtyPrefixes = new Set<string>();
    const debouncedReload = (prefix: string) => {
      dirtyPrefixes.add(prefix);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        for (const p of dirtyPrefixes) {
          invalidateCache(p);
        }
        dirtyPrefixes.clear();
        void load(true);
      }, 350);
    };

    const channel = supabase
      .channel('items-and-batches-realtime-sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'items' }, () => debouncedReload('items'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inward_batches' }, () => {
        invalidateCache('location_stock');
        debouncedReload('batches');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'batch_allocations' }, () => debouncedReload('allocations'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'item_stock_receipts' }, () => debouncedReload('item_stock_receipts'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'material_allocations' }, () => debouncedReload('batches'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'stage_movements' }, () => {
        invalidateCache('location_stock');
        debouncedReload('movements');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'dispatches' }, () => {
        invalidateCache('location_stock');
        debouncedReload('dispatches');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'suppliers' }, () => {
        invalidateCache('suppliers');
        invalidateCache('batches');
        void fetchSuppliers()
          .then((nextSuppliers) => {
            const supplierMap = new Map(nextSuppliers.map((s) => [s.id, s]));
            setSuppliers(nextSuppliers);
            setBatches((prev) =>
              prev.map((batch) => ({
                ...batch,
                supplier: batch.supplier_id ? supplierMap.get(batch.supplier_id) ?? null : null,
              }))
            );
          })
          .catch(() => {});
      })
      .subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [load]);

  const openInwardStockModal = (item?: Item) => {
    setPreselectedInwardItemId(item ? item.id : '');
    setShowInwardModal(true);
  };

  // Delete Item SKU handler (Clean cascade)
  const executeDeleteItem = async () => {
    if (!deleteModalItem) return;
    if (role !== 'admin') {
      toast.error('Only Plant General Managers (admin) are authorized to delete catalogue items.');
      setDeleteModalItem(null);
      return;
    }
    setDeletingItem(true);
    try {
      const itemId = deleteModalItem.id;

      if (canForceDelete) {
        const res = await forceDeleteRecord('items', itemId);
        toast.success(
          `Item "${deleteModalItem.name}" force-deleted${formatForceDeleteCascadeNote(res)}.`,
          'Item Removed'
        );
        setDeleteModalItem(null);
        await load(true);
        return;
      }

      const summary = stockSummaryMap.get(itemId);

      // Check client-side stock summary first
      if (
        summary &&
        ((summary.inwardBatchCount || 0) > 0 ||
          (summary.usedInBatchCount || 0) > 0 ||
          (summary.totalInwarded || 0) > 0 ||
          (summary.totalUsedInBatches || 0) > 0)
      ) {
        toast.error(
          `Cannot delete item "${deleteModalItem.name}" because it has recorded batch, receipt, or assembly history.`,
          'Item Deletion Blocked'
        );
        setDeleteModalItem(null);
        return;
      }

      // Check DB for any linked receipts, batches, or allocations
      const [receiptRes, batchRes, allocRes] = await Promise.all([
        supabase.from('item_stock_receipts').select('id', { count: 'exact', head: true }).eq('item_id', itemId),
        supabase
          .from('inward_batches')
          .select('id', { count: 'exact', head: true })
          .or(`item_id.eq.${itemId},cap_item_id.eq.${itemId},atomizer_item_id.eq.${itemId},box_item_id.eq.${itemId}`),
        supabase.from('material_allocations').select('id', { count: 'exact', head: true }).eq('stock_item_id', itemId),
      ]);

      if (
        (receiptRes.count && receiptRes.count > 0) ||
        (batchRes.count && batchRes.count > 0) ||
        (allocRes.count && allocRes.count > 0)
      ) {
        toast.error(
          `Cannot delete item "${deleteModalItem.name}" because it is linked to existing inventory records.`,
          'Item Deletion Blocked'
        );
        setDeleteModalItem(null);
        return;
      }

      // Delete the unused item
      const { error: deleteErr } = await supabase.from('items').delete().eq('id', itemId);
      if (deleteErr) throw deleteErr;

      toast.success(`Item "${deleteModalItem.name}" deleted.`, 'Item Removed');
      setDeleteModalItem(null);
      await load(true);
    } catch (err) {
      const msg = getErrorMessage(err, 'Failed to delete item');
      toast.error(msg, 'Delete Blocked');
    } finally {
      setDeletingItem(false);
    }
  };

  // Delete Inward Batch handler (Clean delete for unused batches)
  const executeDeleteBatch = async () => {
    if (!deleteModalBatch) return;
    if (role !== 'admin') {
      toast.error('Only Plant General Managers (admin) are authorized to delete inward batches.');
      setDeleteModalBatch(null);
      return;
    }
    setDeletingBatch(true);
    try {
      const batchId = deleteModalBatch.id;

      if (canForceDelete) {
        if (deleteModalBatch.image_url) {
          try {
            const u = new URL(deleteModalBatch.image_url);
            const parts = u.pathname.split('batch-images/');
            if (parts[1]) {
              await supabase.storage.from('batch-images').remove([decodeURIComponent(parts[1])]).catch(() => {});
            }
          } catch {
            // ignore
          }
        }
        const res = await forceDeleteRecord('inward_batches', batchId);
        toast.success(
          `Batch "${deleteModalBatch.batch_no}" force-deleted${formatForceDeleteCascadeNote(res)}.`,
          'Batch Removed'
        );
        setDeleteModalBatch(null);
        await load(true);
        return;
      }

      // Pre-check for any movements, dispatches, or allocations
      const [moveRes, dispRes, allocRes] = await Promise.all([
        supabase.from('stage_movements').select('id', { count: 'exact', head: true }).eq('batch_id', batchId),
        supabase.from('dispatches').select('id', { count: 'exact', head: true }).eq('batch_id', batchId),
        supabase
          .from('batch_allocations')
          .select('id', { count: 'exact', head: true })
          .or(`source_batch_id.eq.${batchId},destination_batch_id.eq.${batchId}`),
      ]);

      if (
        (moveRes.count && moveRes.count > 0) ||
        (dispRes.count && dispRes.count > 0) ||
        (allocRes.count && allocRes.count > 0)
      ) {
        toast.error(
          `Cannot delete batch "${deleteModalBatch.batch_no}" because it has recorded movement, dispatch, or allocation history.`,
          'Batch Deletion Blocked'
        );
        setDeleteModalBatch(null);
        return;
      }

      if (deleteModalBatch.image_url) {
        try {
          const u = new URL(deleteModalBatch.image_url);
          const parts = u.pathname.split('batch-images/');
          if (parts[1]) {
            await supabase.storage.from('batch-images').remove([decodeURIComponent(parts[1])]).catch(() => {});
          }
        } catch {
          // ignore
        }
      }

      // Delete the empty/unused batch record
      const { error: deleteErr } = await supabase.from('inward_batches').delete().eq('id', batchId);
      if (deleteErr) throw deleteErr;

      toast.success(`Batch "${deleteModalBatch.batch_no}" deleted successfully.`, 'Batch Removed');
      setDeleteModalBatch(null);
      await load(true);
    } catch (err) {
      const msg = getErrorMessage(err, 'Failed to delete batch');
      toast.error(msg, 'Delete Blocked');
    } finally {
      setDeletingBatch(false);
    }
  };

  // Calculate category aggregates from live stock summary
  const categoryAggregates: CategoryAggregates = useMemo(() => {
    return (items ?? []).reduce((acc, item) => {
      const cat = item.category || 'Bottle';
      const sum = stockSummaryMap.get(item.id);
      if (!acc[cat]) {
        acc[cat] = { skuCount: 0, available: 0, inwarded: 0, inFactory: 0, dispatched: 0, scrapped: 0, used: 0 };
      }
      acc[cat].skuCount += 1;
      if (sum) {
        acc[cat].available += sum.availableStock;
        acc[cat].inwarded += sum.totalInwarded;
        acc[cat].inFactory += sum.totalInFactoryAssembled;
        acc[cat].dispatched += sum.totalDispatchedInOrders;
        acc[cat].scrapped += sum.totalScrapped;
        acc[cat].used += sum.totalUsedInBatches;
      }
      return acc;
    }, {} as CategoryAggregates);
  }, [items, stockSummaryMap]);

  return (
    <div className="space-y-6">
      {/* PAGE HEADER */}
      <PageHeader
        title="Items & Stock Management"
        subtitle="Manage master catalogue SKUs, receive stock batches with brand name tagging, and launch batches directly into the production pipeline."
        action={
          <div className="flex items-center gap-2">
            {canPerform('manage_items') && (
              <Button
                variant="outline"
                onClick={() => {
                  if (batches && batches.length > 0) {
                    setAllocateModalBatch(batches[0]);
                  }
                }}
                className="font-bold bg-teal-50/80 hover:bg-teal-100 text-teal-900 border-teal-300 shadow-2xs py-2 px-3.5 rounded-xl flex items-center gap-1.5 text-xs cursor-pointer"
                title="Transfer / Allocate stock between batches"
              >
                <ArrowRightLeft className="h-4 w-4 text-teal-600" />
                <span>Allocate Stock</span>
              </Button>
            )}
            {canPerform('inward') && (
              <Button
                variant="primary"
                onClick={() => openInwardStockModal()}
                className="font-bold bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm py-2 px-4 rounded-xl flex items-center gap-2 text-xs cursor-pointer"
              >
                <PackagePlus className="h-4 w-4 text-emerald-100" />
                <span>Inward Stock & Batch</span>
              </Button>
            )}
          </div>
        }
      />

      {error && <ErrorBanner message={error} />}

      {/* SUB-TABS NAVIGATION: CATALOGUE VS INWARD BATCHES */}
      <div className="flex items-center justify-between border-b border-slate-200 bg-white px-2 rounded-t-2xl shadow-2xs">
        <div className="flex gap-1">
          <button
            type="button"
            onClick={() => setActiveTab('catalogue')}
            className={`flex items-center gap-2 py-3.5 px-4 text-xs font-black border-b-2 transition-all cursor-pointer ${
              activeTab === 'catalogue'
                ? 'border-indigo-600 text-indigo-900 bg-indigo-50/40 rounded-t-xl'
                : 'border-transparent text-slate-500 hover:text-slate-900 hover:bg-slate-50'
            }`}
          >
            <Tag className="h-4 w-4 text-indigo-600" />
            <span>Master Catalogue & Stock Balances</span>
            <span className="bg-indigo-100 text-indigo-900 text-[10px] font-black px-2 py-0.5 rounded-full">
              {items?.length || 0} SKUs
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('batches')}
            className={`flex items-center gap-2 py-3.5 px-4 text-xs font-black border-b-2 transition-all cursor-pointer ${
              activeTab === 'batches'
                ? 'border-emerald-600 text-emerald-950 bg-emerald-50/40 rounded-t-xl'
                : 'border-transparent text-slate-500 hover:text-slate-900 hover:bg-slate-50'
            }`}
          >
            <Boxes className="h-4 w-4 text-emerald-600" />
            <span>Inward Batches & Receipts Ledger</span>
            <span className="bg-emerald-100 text-emerald-900 text-[10px] font-black px-2 py-0.5 rounded-full">
              {batches?.length || 0} Batches
            </span>
          </button>
        </div>
      </div>

      {/* TAB 1: MASTER CATALOGUE & STOCK BALANCES */}
      {activeTab === 'catalogue' && (
        <ItemCatalogueTab
          items={items ?? []}
          stockSummaryMap={stockSummaryMap}
          categoryAggregates={categoryAggregates}
          selectedCategoryFilter={selectedCategoryFilter}
          onSelectCategoryFilter={setSelectedCategoryFilter}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          loading={loading}
          onOpenAddModal={() => setShowAddModal(true)}
          onOpenEditModal={(item) => setEditingItem(item)}
          onOpenDeleteModal={(item) => setDeleteModalItem(item)}
          onOpenAuditModal={(summary) => setInspectedItemSummary(summary)}
          canForceDelete={canForceDelete}
        />
      )}

      {/* TAB 2: INWARD BATCHES & RECEIPTS LEDGER */}
      {activeTab === 'batches' && (
        <InwardBatchesTab
          batches={batches}
          allocations={allocations}
          usedBatchIds={usedBatchIds}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          loading={loading}
          onOpenInwardModal={() => openInwardStockModal()}
          onOpenDeleteBatchModal={(batch) => setDeleteModalBatch(batch)}
          onOpenAllocateModal={(batch) => setAllocateModalBatch(batch)}
          onViewChange={onViewChange}
          onBatchUpdated={() => load(true)}
          canForceDelete={canForceDelete}
        />
      )}

      {/* MODAL 1: UNIFIED INWARD STOCK & BATCH MODAL */}
      {showInwardModal && (
        <InwardStockModal
          isOpen={showInwardModal}
          onClose={() => {
            setShowInwardModal(false);
            setPreselectedInwardItemId('');
          }}
          items={items ?? []}
          suppliers={suppliers}
          batches={batches ?? []}
          caps={caps}
          atomizers={atomizers}
          boxes={boxes}
          stockSummaryMap={stockSummaryMap}
          preselectedItemId={preselectedInwardItemId}
          onBatchCreated={() => load(true)}
          onSupplierCreated={(newSupp) => {
            setSuppliers((prev) => [...prev, newSupp].sort((a, b) => a.name.localeCompare(b.name)));
          }}
          onItemCreated={(newItem) => {
            if (newItem) {
              setItems((prev) => (prev ? [newItem, ...prev] : [newItem]));
            }
            load(true);
          }}
        />
      )}

      {/* MODAL 2: ADD NEW SKU MODAL */}
      {showAddModal && (
        <AddItemModal
          isOpen={showAddModal}
          onClose={() => setShowAddModal(false)}
          onItemCreated={(newItem) => {
            if (newItem) {
              setItems((prev) => (prev ? [newItem, ...prev] : [newItem]));
            }
            load(true);
          }}
          existingItems={items ?? []}
        />
      )}

      {/* MODAL 3: EDIT ITEM SKU MODAL */}
      {editingItem && (
        <EditItemModal
          item={editingItem}
          onClose={() => setEditingItem(null)}
          onItemUpdated={() => load(true)}
        />
      )}

      {/* MODAL 4: 360° ITEM AUDIT DRILLDOWN */}
      {inspectedItemSummary && (
        <ItemAuditModal
          summary={inspectedItemSummary}
          onClose={() => setInspectedItemSummary(null)}
        />
      )}

      {/* MODAL 5: ALLOCATE STOCK BETWEEN BATCHES */}
      {allocateModalBatch && (
        <AllocateModal
          isOpen={Boolean(allocateModalBatch)}
          onClose={() => setAllocateModalBatch(null)}
          sourceBatch={allocateModalBatch}
          allBatches={batches}
          onAllocationComplete={() => load(true)}
        />
      )}

      {/* MODAL 6: CONFIRM DELETE ITEM */}
      {deleteModalItem && (
        <ConfirmModal
          isOpen={Boolean(deleteModalItem)}
          onClose={() => setDeleteModalItem(null)}
          onConfirm={executeDeleteItem}
          title={canForceDelete ? 'Force Delete Component SKU' : 'Delete Component SKU'}
          message={
            canForceDelete
              ? `Are you sure you want to permanently force-delete SKU "${deleteModalItem.name}"? All linked inward batches, stock receipts, stage movements, and dispatches referencing this SKU will also be permanently deleted. This cannot be undone.`
              : `Are you sure you want to delete SKU "${deleteModalItem.name}"? If this item is linked to inward batches or movements, the database will block deletion.`
          }
          confirmText={canForceDelete ? 'Force Delete SKU' : 'Delete SKU'}
          loading={deletingItem}
          variant="danger"
        />
      )}

      {/* MODAL 7: CONFIRM DELETE INWARD BATCH */}
      {deleteModalBatch && (
        <ConfirmModal
          isOpen={Boolean(deleteModalBatch)}
          onClose={() => setDeleteModalBatch(null)}
          onConfirm={executeDeleteBatch}
          title={canForceDelete ? 'Force Delete Inward Batch' : 'Delete Inward Batch'}
          message={
            canForceDelete
              ? `Are you sure you want to permanently force-delete Batch "${deleteModalBatch.batch_no}" (${deleteModalBatch.item?.name})? All linked stage movements, dispatches, finishing receipts, and allocations will also be permanently deleted. This cannot be undone.`
              : `Are you sure you want to delete Batch "${deleteModalBatch.batch_no}" (${deleteModalBatch.item?.name})? Batches with existing stage movements cannot be deleted.`
          }
          confirmText={canForceDelete ? 'Force Delete Batch' : 'Delete Batch'}
          loading={deletingBatch}
          variant="danger"
        />
      )}
    </div>
  );
}
