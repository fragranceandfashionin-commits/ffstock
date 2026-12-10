import { useState, useEffect, useCallback, useRef } from 'react';
import {
  fetchStages,
  fetchBatches,
  fetchMovements,
  fetchDispatches,
  fetchLocationStock,
  fetchSuppliers,
  fetchItems,
  fetchComponentStockSummary,
  fetchBatchAllocations,
  fetchItemStockReceipts,
} from '@/lib/queries';
import { invalidateCache } from '@/lib/cache';
import type {
  Stage,
  BatchWithRelations,
  MovementWithRelations,
  Dispatch,
  Supplier,
  Item,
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
  const [componentStocks, setComponentStocks] = useState<ComponentStockSummary[]>([]);
  const [allocations, setAllocations] = useState<BatchAllocationWithRelations[]>([]);
  const [vendorPortalMetrics, setVendorPortalMetrics] = useState<VendorPortalMetrics>({
    activeOrdersCount: 0,
    pendingVendorAllocationsCount: 0,
    clientsCount: 0,
  });

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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
      ]);

      const componentStocksData = await fetchComponentStockSummary(asOfDate || null, {
        items: itemsData,
        stages: stagesData,
        batches: batchesData,
        movements: movementsData,
        dispatches: dispatchesData,
        allocations: allocationsData,
        receipts: receiptsData,
      }).catch(() => [] as ComponentStockSummary[]);

      setStages(stagesData);
      setBatches(batchesData);
      setMovements(movementsData as MovementWithRelations[]);
      setDispatches(dispatchesData);
      setLocations(locationsData);
      setSuppliers(suppliersData);
      setItems(itemsData);
      setComponentStocks(componentStocksData);
      setAllocations(allocationsData);
      setVendorPortalMetrics(metricsData);
    } catch (err) {
      const msg = getErrorMessage(err, 'Failed to load factory dashboard records');
      setError(msg);
      if (onToastErrorRef.current) onToastErrorRef.current(msg, 'Data sync failed');
    } finally {
      setLoading(false);
    }
  }, [asOfDate, fetchVendorPortalMetrics]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Realtime live syncing with accumulated dirty-prefix invalidation
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const dirtyPrefixes = new Set<string>();
    let needsInventoryReload = false;
    let needsMetricsOnly = false;

    const scheduleReload = (opts: { prefix?: string; metricsOnly?: boolean }) => {
      if (opts.prefix) {
        dirtyPrefixes.add(opts.prefix);
      }
      if (opts.metricsOnly) {
        needsMetricsOnly = true;
      } else {
        needsInventoryReload = true;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const prefixes = Array.from(dirtyPrefixes);
        dirtyPrefixes.clear();
        const runFull = needsInventoryReload;
        const runMetrics = needsMetricsOnly;
        needsInventoryReload = false;
        needsMetricsOnly = false;

        for (const prefix of prefixes) {
          invalidateCache(prefix);
        }

        if (runFull) {
          void loadData();
        } else if (runMetrics) {
          void fetchVendorPortalMetrics()
            .then((m) => setVendorPortalMetrics(m))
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
        scheduleReload({ prefix: 'suppliers' })
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'items' }, () =>
        scheduleReload({ prefix: 'items' })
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
      .subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [loadData, fetchVendorPortalMetrics]);

  return {
    stages,
    batches,
    movements,
    dispatches,
    locations,
    suppliers,
    items,
    componentStocks,
    setComponentStocks,
    allocations,
    vendorPortalMetrics,
    loading,
    error,
    loadData,
  };
}
