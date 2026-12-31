import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  fetchStages,
  fetchBatches,
  fetchMovements,
  fetchDispatches,
  fetchLocationStock,
  fetchSuppliers,
  fetchItems,
  normalizeComponentEntities,
  computeComponentStockSummary,
  fetchBatchAllocations,
  fetchItemStockReceipts,
  fetchFinishingLotStatuses,
  groupFinishingLotsByBatchId,
} from '@/lib/queries';
import { invalidateCache } from '@/lib/cache';
import type {
  Stage,
  BatchWithRelations,
  MovementWithRelations,
  Dispatch,
  FinishingLotStatus,
  Supplier,
  Item,
  ItemStockReceipt,
  ComponentStockSummary,
  BatchAllocationWithRelations,
} from '@/lib/supabase';
import { supabase } from '@/lib/supabase';
import type { LocationStock } from '@/lib/types';
import { getErrorMessage } from '@/lib/utils';

export type VendorPortalMetrics = {
  activeOrdersCount: number;
  pendingVendorAllocationsCount: number;
  clientsCount: number;
};

export function useDashboardData(
  asOfDate: string,
  onToastError?: (message: string, title?: string) => void
) {
  const [stages, setStages] = useState<Stage[] | null>(null);
  const [batches, setBatches] = useState<BatchWithRelations[] | null>(null);
  const [movements, setMovements] = useState<MovementWithRelations[]>([]);
  const [dispatches, setDispatches] = useState<Dispatch[]>([]);
  const [locations, setLocations] = useState<LocationStock[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [receipts, setReceipts] = useState<ItemStockReceipt[]>([]);
  const [allocations, setAllocations] = useState<BatchAllocationWithRelations[]>([]);
  const [finishingLots, setFinishingLots] = useState<FinishingLotStatus[]>([]);
  const [vendorPortalMetrics, setVendorPortalMetrics] = useState<VendorPortalMetrics>({
    activeOrdersCount: 0,
    pendingVendorAllocationsCount: 0,
    clientsCount: 0,
  });

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const onToastErrorRef = useRef(onToastError);
  useEffect(() => {
    onToastErrorRef.current = onToastError;
  }, [onToastError]);

  const fetchVendorPortalMetrics = useCallback(async (): Promise<VendorPortalMetrics> => {
    const [activeOrdersRes, pendingVendorRes, activeClientsRes] = await Promise.all([
      supabase
        .from('production_orders')
        .select('id', { count: 'exact', head: true })
        .in('status', ['planning', 'in_progress']),
      supabase
        .from('material_allocations')
        .select('id, order:production_orders!inner(status)', { count: 'exact', head: true })
        .eq('status', 'pending')
        .eq('source', 'vendor')
        .in('order.status', ['planning', 'in_progress']),
      supabase
        .from('clients')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'active'),
    ]);

    return {
      activeOrdersCount: activeOrdersRes.count ?? 0,
      pendingVendorAllocationsCount: pendingVendorRes.count ?? 0,
      clientsCount: activeClientsRes.count ?? 0,
    };
  }, []);

  const loadData = useCallback(async () => {
    try {
      setError(null);
      const [
        stagesData,
        batchesData,
        movementsData,
        dispatchesData,
        locationsData,
        suppliersData,
        itemsData,
        allocationsData,
        metricsData,
        receiptsData,
        finishingLotsData,
      ] = await Promise.all([
        fetchStages(),
        fetchBatches(),
        fetchMovements(),
        fetchDispatches(),
        fetchLocationStock(),
        fetchSuppliers(),
        fetchItems(),
        fetchBatchAllocations().catch(() => [] as BatchAllocationWithRelations[]),
        fetchVendorPortalMetrics().catch(() => ({
          activeOrdersCount: 0,
          pendingVendorAllocationsCount: 0,
          clientsCount: 0,
        })),
        fetchItemStockReceipts().catch(() => []),
        fetchFinishingLotStatuses().catch(() => [] as FinishingLotStatus[]),
      ]);

      if (!isMountedRef.current) return;

      setStages(stagesData);
      setBatches(batchesData);
      setMovements(movementsData as MovementWithRelations[]);
      setDispatches(dispatchesData);
      setLocations(locationsData);
      setSuppliers(suppliersData);
      setItems(itemsData);
      setReceipts(receiptsData);
      setAllocations(allocationsData);
      setFinishingLots(finishingLotsData);
      setVendorPortalMetrics(metricsData);
    } catch (err) {
      if (!isMountedRef.current) return;
      const msg = getErrorMessage(err, 'Failed to load factory dashboard records');
      setError(msg);
      if (onToastErrorRef.current) onToastErrorRef.current(msg, 'Data sync failed');
    } finally {
      if (isMountedRef.current) {
        setLoading(false);
      }
    }
  }, [fetchVendorPortalMetrics]);

  const normalizedComponentEntities = useMemo(() => {
    if (!stages || !batches) return null;
    return normalizeComponentEntities({
      items,
      stages,
      batches,
      movements,
      dispatches,
      receipts,
      allocations,
    });
  }, [items, stages, batches, movements, dispatches, receipts, allocations]);

  const componentStocks = useMemo<ComponentStockSummary[]>(() => {
    if (!normalizedComponentEntities) return [];
    return computeComponentStockSummary(asOfDate || null, normalizedComponentEntities);
  }, [asOfDate, normalizedComponentEntities]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Realtime live syncing with accumulated dirty-prefix invalidation & surgical patching
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const dirtyPrefixes = new Set<string>();
    let needsInventoryReload = false;
    let needsMetricsOnly = false;
    let needsSuppliersPatch = false;
    let needsItemsPatch = false;

    const scheduleReload = (opts: {
      prefix?: string;
      metricsOnly?: boolean;
      suppliersPatch?: boolean;
      itemsPatch?: boolean;
    }) => {
      if (opts.prefix) {
        dirtyPrefixes.add(opts.prefix);
      }
      if (opts.suppliersPatch) {
        needsSuppliersPatch = true;
      } else if (opts.itemsPatch) {
        needsItemsPatch = true;
      } else if (opts.metricsOnly) {
        needsMetricsOnly = true;
      } else {
        needsInventoryReload = true;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (!isMountedRef.current) return;
        const prefixes = Array.from(dirtyPrefixes);
        dirtyPrefixes.clear();
        const runFull = needsInventoryReload;
        const runMetrics = needsMetricsOnly;
        const runSuppliers = needsSuppliersPatch;
        const runItems = needsItemsPatch;
        needsInventoryReload = false;
        needsMetricsOnly = false;
        needsSuppliersPatch = false;
        needsItemsPatch = false;

        for (const prefix of prefixes) {
          invalidateCache(prefix);
        }

        if (runFull) {
          void loadData();
          return;
        }
        if (runSuppliers) {
          // Keep future route navigations fresh without refetching 11 tables here
          invalidateCache('batches');
          invalidateCache('movements');
          void fetchSuppliers()
            .then((nextSuppliers) => {
              if (!isMountedRef.current) return;
              const supplierMap = new Map(nextSuppliers.map((s) => [s.id, s]));
              setSuppliers(nextSuppliers);
              setBatches((prev) =>
                prev
                  ? prev.map((b) => ({
                      ...b,
                      supplier: b.supplier_id ? supplierMap.get(b.supplier_id) ?? null : null,
                    }))
                  : prev
              );
              setMovements((prev) =>
                prev.map((m) => ({
                  ...m,
                  coloring_vendor: m.coloring_vendor_id
                    ? supplierMap.get(m.coloring_vendor_id) ?? null
                    : null,
                }))
              );
            })
            .catch(() => {});
        }
        if (runItems) {
          invalidateCache('batches');
          invalidateCache('allocations');
          void fetchItems()
            .then((nextItems) => {
              if (!isMountedRef.current) return;
              const itemMap = new Map(nextItems.map((i) => [i.id, i]));
              setItems(nextItems);
              setBatches((prev) =>
                prev
                  ? prev.map((b) => ({
                      ...b,
                      item: b.item_id ? itemMap.get(b.item_id) ?? null : null,
                      cap_item: b.cap_item_id ? itemMap.get(b.cap_item_id) ?? null : null,
                      atomizer_item: b.atomizer_item_id
                        ? itemMap.get(b.atomizer_item_id) ?? null
                        : null,
                      box_item: b.box_item_id ? itemMap.get(b.box_item_id) ?? null : null,
                    }))
                  : prev
              );
              setAllocations((prev) =>
                prev.map((a) => ({
                  ...a,
                  item: a.item_id ? itemMap.get(a.item_id) ?? null : null,
                }))
              );
            })
            .catch(() => {});
        }
        if (runMetrics) {
          void fetchVendorPortalMetrics()
            .then((m) => {
              if (isMountedRef.current) setVendorPortalMetrics(m);
            })
            .catch(() => {});
        }
      }, 350);
    };

    const channel = supabase
      .channel('dashboard-realtime-sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inward_batches' }, () => {
        invalidateCache('location_stock');
        scheduleReload({ prefix: 'batches' });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'batch_allocations' }, () =>
        scheduleReload({ prefix: 'allocations' })
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'stage_movements' }, () => {
        invalidateCache('location_stock');
        scheduleReload({ prefix: 'movements' });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'dispatches' }, () => {
        invalidateCache('location_stock');
        scheduleReload({ prefix: 'dispatches' });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'item_stock_receipts' }, () =>
        scheduleReload({ prefix: 'item_stock_receipts' })
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'suppliers' }, () =>
        scheduleReload({ prefix: 'suppliers', suppliersPatch: true })
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'items' }, () =>
        scheduleReload({ prefix: 'items', itemsPatch: true })
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'production_orders' }, () =>
        scheduleReload({ metricsOnly: true })
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'material_allocations' }, () =>
        scheduleReload({ metricsOnly: true })
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'clients' }, () =>
        scheduleReload({ prefix: 'clients', metricsOnly: true })
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'finishing_receipts' }, () =>
        scheduleReload({ prefix: 'finishing_lots' })
      )
      .subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [loadData, fetchVendorPortalMetrics]);

  const finishingLotsByBatchId = useMemo(
    () => groupFinishingLotsByBatchId(finishingLots),
    [finishingLots]
  );

  return {
    stages,
    batches,
    movements,
    dispatches,
    locations,
    suppliers,
    items,
    receipts,
    componentStocks,
    allocations,
    finishingLots,
    finishingLotsByBatchId,
    vendorPortalMetrics,
    loading,
    error,
    loadData,
  };
}
