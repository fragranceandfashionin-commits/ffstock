import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Layers,
  MessageSquare,
  Package,
  Phone,
  Printer,
  SlidersHorizontal,
} from 'lucide-react';
import { Button, Card, EmptyState, Modal, SearchInput, inputClass } from '@/components/ui';
import { useToast } from '@/components/Toast';
import type {
  Client,
  Item,
  MaterialAllocationWithVendorRelations,
  Supplier,
} from '@/lib/types/database';
import { formatDate, getTodayDateString, normalizePhoneForWhatsApp } from '@/lib/utils';
import {
  getVendorOrderGroupKey,
  groupVendorPendingAllocations,
  type VendorPendingGroup,
} from '../vendor-pending/vendorPendingGrouping';
import { BulkVendorReceiveModal } from './BulkVendorReceiveModal';
import { isServiceComponent } from './orderBomUtils';

export type PendingBySupplierPanelProps = {
  items: MaterialAllocationWithVendorRelations[];
  suppliers: Supplier[];
  clients: Client[];
  itemsCatalog: Item[];
  canEditOrders: boolean;
  canAccessClients: boolean;
  initialVendorId?: string;
  initialOrderId?: string;
  initialClientId?: string;
  initialUrgencyFilter?: 'all' | 'overdue' | 'upcoming' | 'no_timeline';
  urgencyFilterNonce?: number;
  navKey?: number;
  onFocusOrder: (orderId: string) => void;
  onOpenClient: (clientId: string) => void;
  onInitiateReceive: (alloc: MaterialAllocationWithVendorRelations) => void;
  onOpenCustomReceive: (alloc: MaterialAllocationWithVendorRelations) => void;
  onBulkReceive: (
    vendor: Supplier,
    targetItems: MaterialAllocationWithVendorRelations[],
    skuMappings: Record<string, string>,
    location: string
  ) => Promise<boolean>;
  onReassignVendor: (allocationId: string, newVendorId: string | null) => Promise<boolean>;
  onItemsCreated: (newItems: Item[]) => void;
  onPrintVendorSheet: (groups: VendorPendingGroup[], totalPendingCount: number) => void;
};

export function PendingBySupplierPanel({
  items,
  suppliers,
  clients,
  itemsCatalog,
  canEditOrders,
  canAccessClients,
  initialVendorId,
  initialOrderId,
  initialClientId,
  initialUrgencyFilter,
  urgencyFilterNonce,
  navKey,
  onFocusOrder,
  onOpenClient,
  onInitiateReceive,
  onOpenCustomReceive,
  onBulkReceive,
  onReassignVendor,
  onItemsCreated,
  onPrintVendorSheet,
}: PendingBySupplierPanelProps) {
  const toast = useToast();
  const today = getTodayDateString();

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedVendorId, setSelectedVendorId] = useState<string>(initialVendorId || 'all');
  const [selectedClientId, setSelectedClientId] = useState<string>(initialClientId || 'all');
  const [urgencyFilter, setUrgencyFilter] = useState<
    'all' | 'overdue' | 'upcoming' | 'no_timeline'
  >(initialUrgencyFilter ?? 'all');

  const [expandedGroupKeys, setExpandedGroupKeys] = useState<Set<string>>(new Set());
  const [hasInitializedExpansion, setHasInitializedExpansion] = useState(false);

  const [bulkTarget, setBulkTarget] = useState<{
    vendor: Supplier;
    items: MaterialAllocationWithVendorRelations[];
  } | null>(null);

  const [reassignItem, setReassignItem] = useState<MaterialAllocationWithVendorRelations | null>(
    null
  );
  const [newVendorId, setNewVendorId] = useState('');
  const [reassigning, setReassigning] = useState(false);

  const lastNavKeyRef = useRef<number | undefined>(navKey);
  const lastUrgencyNonceRef = useRef<number | undefined>(urgencyFilterNonce);

  useEffect(() => {
    if (urgencyFilterNonce !== undefined && urgencyFilterNonce !== lastUrgencyNonceRef.current) {
      lastUrgencyNonceRef.current = urgencyFilterNonce;
      if (initialUrgencyFilter) {
        setUrgencyFilter(initialUrgencyFilter);
      }
      setHasInitializedExpansion(false);
    }
  }, [initialUrgencyFilter, urgencyFilterNonce]);

  useEffect(() => {
    const navChanged = navKey !== undefined && navKey !== lastNavKeyRef.current;
    if (navChanged) {
      lastNavKeyRef.current = navKey;
      setSelectedVendorId(initialVendorId || 'all');
      setSelectedClientId(initialClientId || 'all');
      setSearchQuery('');
      setUrgencyFilter(initialUrgencyFilter ?? 'all');
      setHasInitializedExpansion(false);
      return;
    }

    if (initialVendorId) {
      setSelectedVendorId(initialVendorId);
    }
    if (initialClientId) {
      setSelectedClientId(initialClientId);
    }
    if (initialOrderId || initialVendorId) {
      setHasInitializedExpansion(false);
    }
  }, [initialVendorId, initialClientId, initialOrderId, initialUrgencyFilter, navKey]);

  const unassignedCount = useMemo(() => items.filter((i) => !i.vendor_id).length, [items]);

  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      if (selectedVendorId === 'unassigned') {
        if (item.vendor_id) return false;
      } else if (selectedVendorId !== 'all' && item.vendor_id !== selectedVendorId) {
        return false;
      }
      if (selectedClientId !== 'all') {
        const itemClientId = item.client?.id || item.order?.client_id;
        if (itemClientId !== selectedClientId) return false;
      }
      if (urgencyFilter === 'overdue') {
        if (!item.timeline || item.timeline >= today) return false;
      } else if (urgencyFilter === 'upcoming') {
        if (!item.timeline || item.timeline < today) return false;
      } else if (urgencyFilter === 'no_timeline') {
        if (item.timeline) return false;
      }

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchVendor = item.vendor?.name?.toLowerCase().includes(q);
        const matchComp = item.component_name.toLowerCase().includes(q);
        const matchOrder = item.order?.order_no?.toLowerCase().includes(q);
        const matchProd = item.order?.product_name?.toLowerCase().includes(q);
        const matchDesc = item.description?.toLowerCase().includes(q);
        const matchClientName =
          item.client?.name?.toLowerCase().includes(q) ||
          item.order?.client?.name?.toLowerCase().includes(q);
        const matchClientCompany =
          item.client?.company_name?.toLowerCase().includes(q) ||
          item.order?.client?.company_name?.toLowerCase().includes(q);
        return Boolean(
          matchVendor ||
            matchComp ||
            matchOrder ||
            matchProd ||
            matchDesc ||
            matchClientName ||
            matchClientCompany
        );
      }

      return true;
    });
  }, [items, selectedVendorId, selectedClientId, urgencyFilter, searchQuery, today]);

  const groupedByVendor = useMemo(
    () => groupVendorPendingAllocations(filteredItems, today),
    [filteredItems, today]
  );

  useEffect(() => {
    if (!hasInitializedExpansion && groupedByVendor.length > 0) {
      const initialKeys = new Set<string>();
      if (initialOrderId) {
        for (const vg of groupedByVendor) {
          const matchedOg = vg.orderGroups.find((og) => og.orderId === initialOrderId);
          if (matchedOg) {
            initialKeys.add(getVendorOrderGroupKey(vg.vendor.id, matchedOg.orderId));
          }
        }
      }
      if (initialKeys.size === 0) {
        const firstVendor = groupedByVendor[0];
        if (firstVendor && firstVendor.orderGroups.length > 0) {
          const priorityOrder =
            firstVendor.orderGroups.find((og) => og.hasOverdue) || firstVendor.orderGroups[0];
          initialKeys.add(getVendorOrderGroupKey(firstVendor.vendor.id, priorityOrder.orderId));
        }
      }
      setExpandedGroupKeys(initialKeys);
      setHasInitializedExpansion(true);
    }
  }, [groupedByVendor, hasInitializedExpansion, initialOrderId]);

  useEffect(() => {
    if (searchQuery.trim()) {
      const searchKeys = new Set<string>();
      groupedByVendor.forEach((vg) => {
        vg.orderGroups.forEach((og) => {
          searchKeys.add(getVendorOrderGroupKey(vg.vendor.id, og.orderId));
        });
      });
      setExpandedGroupKeys(searchKeys);
    }
  }, [searchQuery, groupedByVendor]);

  const toggleGroupExpand = (groupKey: string) => {
    setExpandedGroupKeys((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  };

  const toggleAllForVendor = (vendorId: string) => {
    const vg = groupedByVendor.find((g) => g.vendor.id === vendorId);
    if (!vg) return;
    const vendorKeys = vg.orderGroups.map((og) => getVendorOrderGroupKey(vendorId, og.orderId));
    const allExpanded =
      vendorKeys.length > 0 && vendorKeys.every((k) => expandedGroupKeys.has(k));

    setExpandedGroupKeys((prev) => {
      const next = new Set(prev);
      if (allExpanded) vendorKeys.forEach((k) => next.delete(k));
      else vendorKeys.forEach((k) => next.add(k));
      return next;
    });
  };

  const expandAll = () => {
    const allKeys = new Set<string>();
    groupedByVendor.forEach((vg) => {
      vg.orderGroups.forEach((og) => {
        allKeys.add(getVendorOrderGroupKey(vg.vendor.id, og.orderId));
      });
    });
    setExpandedGroupKeys(allKeys);
  };

  const collapseAll = () => setExpandedGroupKeys(new Set());

  const generateWhatsAppMessage = (
    vendor: Supplier,
    vendorItems: MaterialAllocationWithVendorRelations[]
  ): string => {
    const todayFormatted = new Date().toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
    const lines = [
      `*FRAGRANCE & FASHION - PENDING RAW MATERIALS STATUS*`,
      `Vendor: ${vendor.name}`,
      `Date: ${todayFormatted}`,
      ``,
      `Dear ${vendor.name},`,
      `Please find below the list of pending components awaiting delivery at our factory:`,
      ``,
    ];

    vendorItems.forEach((item, idx) => {
      const orderNo = item.order?.order_no || 'PO-XXXX';
      const prodName = item.order?.product_name || 'Product';
      const clientName = item.client?.name || item.order?.client?.name || 'Direct Order';
      const desc = item.description ? ` (${item.description})` : '';
      const qty = item.qty || item.order?.total_qty || 0;
      const due = item.timeline ? ` | Target Due: ${formatDate(item.timeline)}` : '';
      lines.push(`${idx + 1}. *${item.component_name}*${desc}`);
      lines.push(
        `   Order: ${orderNo} [${prodName} - Client: ${clientName}] | Qty: ${
          qty > 0 ? qty.toLocaleString() : 'TBD'
        }${due}`
      );
    });

    lines.push(``);
    lines.push(
      `Kindly let us know the delivery vehicle/tracking details as soon as possible. Thank you!`
    );
    return lines.join('\n');
  };

  const handleCopyWhatsAppMessage = async (
    vendor: Supplier,
    vendorItems: MaterialAllocationWithVendorRelations[]
  ) => {
    const message = generateWhatsAppMessage(vendor, vendorItems);
    try {
      await navigator.clipboard.writeText(message);
      toast.success(`WhatsApp follow-up message copied for ${vendor.name}!`);
    } catch {
      toast.error('Unable to access clipboard. Please copy manually.');
    }
  };

  const handleConfirmReassign = async () => {
    if (!reassignItem) return;
    const normalizedTarget = newVendorId || null;
    if (normalizedTarget === (reassignItem.vendor_id || null)) return;
    setReassigning(true);
    try {
      const ok = await onReassignVendor(reassignItem.id, normalizedTarget);
      if (ok) {
        setReassignItem(null);
        setNewVendorId('');
      }
    } finally {
      setReassigning(false);
    }
  };

  const overdueCount = items.filter((i) => i.timeline && i.timeline < today).length;
  const upcomingCount = items.filter((i) => i.timeline && i.timeline >= today).length;
  const noTimelineCount = items.filter((i) => !i.timeline).length;

  return (
    <div className="space-y-5">
      {/* Search & Urgency Filter Bar */}
      <Card className="p-4 bg-white/95 border border-slate-200/80 shadow-xs rounded-2xl">
        <div className="flex flex-col xl:flex-row gap-3 items-stretch xl:items-center justify-between">
          <div className="flex-1 max-w-lg">
            <SearchInput
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Search by supplier, component, order #, product, or client..."
            />
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex flex-wrap rounded-xl bg-slate-100 p-1 text-xs font-semibold text-slate-600">
              <button
                type="button"
                className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                  urgencyFilter === 'all' ? 'bg-white text-slate-900 shadow-sm' : 'hover:text-slate-900'
                }`}
                onClick={() => setUrgencyFilter('all')}
              >
                All Pending ({items.length})
              </button>
              <button
                type="button"
                className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                  urgencyFilter === 'overdue'
                    ? 'bg-white text-rose-700 shadow-sm'
                    : 'hover:text-slate-900'
                }`}
                onClick={() => setUrgencyFilter('overdue')}
              >
                Overdue ({overdueCount})
              </button>
              <button
                type="button"
                className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                  urgencyFilter === 'upcoming'
                    ? 'bg-white text-indigo-700 shadow-sm'
                    : 'hover:text-slate-900'
                }`}
                onClick={() => setUrgencyFilter('upcoming')}
              >
                Upcoming ({upcomingCount})
              </button>
              <button
                type="button"
                className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                  urgencyFilter === 'no_timeline'
                    ? 'bg-white text-amber-700 shadow-sm'
                    : 'hover:text-slate-900'
                }`}
                onClick={() => setUrgencyFilter('no_timeline')}
              >
                No Due Date ({noTimelineCount})
              </button>
            </div>

            <select
              className="rounded-xl border border-slate-200 text-xs py-2 px-3 bg-white text-slate-800 min-h-[40px] sm:min-h-0"
              value={selectedVendorId}
              onChange={(e) => setSelectedVendorId(e.target.value)}
              title="Filter by Supplier"
              aria-label="Filter by Supplier"
            >
              <option value="all">All Suppliers ({suppliers.length})</option>
              <option value="unassigned">Unassigned Supplier ({unassignedCount})</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>

            <select
              className="rounded-xl border border-slate-200 text-xs py-2 px-3 bg-white text-slate-800 min-h-[40px] sm:min-h-0"
              value={selectedClientId}
              onChange={(e) => setSelectedClientId(e.target.value)}
              title="Filter by Client"
              aria-label="Filter by Client"
            >
              <option value="all">All Clients ({clients.length})</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} {c.company_name ? `(${c.company_name})` : ''}
                </option>
              ))}
            </select>

            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={groupedByVendor.length === 0}
              onClick={() => onPrintVendorSheet(groupedByVendor, filteredItems.length)}
              title="Print supplier expediting sheet"
            >
              <Printer className="h-4 w-4" />
              Print Sheet
            </Button>

            <div className="flex items-center gap-1 border-l border-slate-200 pl-2">
              <button
                type="button"
                className="text-xs text-slate-500 hover:text-slate-900 px-2 py-1 rounded hover:bg-slate-100 transition cursor-pointer font-medium"
                onClick={expandAll}
              >
                Expand All
              </button>
              <button
                type="button"
                className="text-xs text-slate-500 hover:text-slate-900 px-2 py-1 rounded hover:bg-slate-100 transition cursor-pointer font-medium"
                onClick={collapseAll}
              >
                Collapse
              </button>
            </div>
          </div>
        </div>
      </Card>

      {/* Grouped Vendor Sections */}
      {groupedByVendor.length === 0 ? (
        <EmptyState
          icon={CheckCircle2}
          title="No pending vendor components!"
          description={
            searchQuery ||
            selectedVendorId !== 'all' ||
            selectedClientId !== 'all' ||
            urgencyFilter !== 'all'
              ? 'No components match your filter criteria.'
              : 'All outsourced materials for active production orders have been inwarded.'
          }
        />
      ) : (
        <div className="space-y-6">
          {groupedByVendor.map(({ vendor, items: vItems, orderGroups }) => {
            const vendorOverdue = vItems.filter((i) => i.timeline && i.timeline < today).length;
            const isUnassigned = vendor.id === 'unassigned';
            const rawPhone = vendor.phone || vendor.contact;
            const cleanPhone = normalizePhoneForWhatsApp(rawPhone);

            return (
              <Card
                key={vendor.id}
                className="overflow-hidden border border-slate-200 shadow-xs rounded-2xl bg-white"
              >
                {isUnassigned && (
                  <div className="bg-amber-50 border-b border-amber-200 px-4 py-2.5 flex items-center justify-between text-xs text-amber-800">
                    <span className="font-semibold flex items-center gap-1.5">
                      <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                      {vItems.length} component(s) have no supplier assigned yet. Assign suppliers
                      below to enable bulk intake.
                    </span>
                  </div>
                )}

                {/* Vendor Card Header */}
                <div className="p-4 sm:p-5 bg-slate-50/80 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h3 className="text-base font-bold text-slate-900">{vendor.name}</h3>
                      <span className="font-mono text-xs font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                        {vItems.length} Pending
                      </span>
                      {vendorOverdue > 0 && (
                        <span className="font-mono text-xs font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-800">
                          {vendorOverdue} Overdue
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-4 mt-1 text-xs text-slate-500">
                      {rawPhone && (
                        <span className="flex items-center gap-1">
                          <Phone className="h-3 w-3 text-slate-400" />
                          {rawPhone}
                        </span>
                      )}
                      <span className="flex items-center gap-1.5 font-medium text-slate-600">
                        <Layers className="h-3.5 w-3.5 text-slate-400" />
                        <span>
                          {orderGroups.length}{' '}
                          {orderGroups.length === 1 ? 'Order Sub-Group' : 'Order Sub-Groups'}
                        </span>
                        {orderGroups.length > 1 && (
                          <button
                            type="button"
                            onClick={() => toggleAllForVendor(vendor.id)}
                            className="ml-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800 hover:underline cursor-pointer"
                          >
                            {orderGroups.every((og) =>
                              expandedGroupKeys.has(getVendorOrderGroupKey(vendor.id, og.orderId))
                            )
                              ? 'Collapse Orders'
                              : 'Expand Orders'}
                          </button>
                        )}
                      </span>
                    </div>
                  </div>

                  {!isUnassigned && (
                    <div className="flex flex-wrap items-center gap-2">
                      {cleanPhone ? (
                        <a
                          href={`https://wa.me/${cleanPhone}?text=${encodeURIComponent(
                            generateWhatsAppMessage(vendor, vItems)
                          )}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 shadow-2xs transition cursor-pointer"
                        >
                          <MessageSquare className="h-4 w-4" />
                          WhatsApp Vendor
                        </a>
                      ) : (
                        <span className="text-xs px-2.5 py-1 bg-slate-100 text-slate-500 rounded-lg border border-slate-200">
                          No Phone on File
                        </span>
                      )}

                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void handleCopyWhatsAppMessage(vendor, vItems)}
                      >
                        <Copy className="h-4 w-4" />
                        Copy
                      </Button>

                      {canEditOrders && (
                        <Button
                          variant="primary"
                          size="sm"
                          className="bg-indigo-600 hover:bg-indigo-700 text-white shadow-2xs"
                          onClick={() => setBulkTarget({ vendor, items: vItems })}
                        >
                          <Check className="h-4 w-4" />
                          Mark All ({vItems.length}) Received
                        </Button>
                      )}
                    </div>
                  )}
                </div>

                {/* Order Sub-Groups */}
                <div className="p-4 sm:p-5 space-y-3.5 bg-slate-50/50">
                  {orderGroups.map((og) => {
                    const groupKey = getVendorOrderGroupKey(vendor.id, og.orderId);
                    const isExpanded = expandedGroupKeys.has(groupKey);
                    const orderAllocations = og.items;

                    return (
                      <div
                        key={groupKey}
                        className={`rounded-2xl border bg-white overflow-hidden shadow-2xs transition-all ${
                          isExpanded
                            ? 'border-indigo-200/90 shadow-xs'
                            : 'border-slate-200/90 hover:border-slate-300'
                        }`}
                      >
                        <div
                          className={`p-3.5 sm:p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 cursor-pointer select-none transition-colors ${
                            isExpanded
                              ? 'bg-gradient-to-r from-indigo-50/70 via-white to-indigo-50/30 border-b border-indigo-100/80'
                              : 'bg-white hover:bg-slate-50/90'
                          }`}
                          onClick={() => toggleGroupExpand(groupKey)}
                          onKeyDown={(e) => {
                            if (e.target !== e.currentTarget) return;
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              toggleGroupExpand(groupKey);
                            }
                          }}
                          role="button"
                          tabIndex={0}
                          aria-expanded={isExpanded}
                        >
                          <div className="flex items-start sm:items-center gap-3">
                            <span className="mt-0.5 sm:mt-0 p-1.5 rounded-lg bg-white border border-slate-200 text-slate-700 shadow-2xs">
                              {isExpanded ? (
                                <ChevronUp className="h-4 w-4 text-indigo-700" />
                              ) : (
                                <ChevronDown className="h-4 w-4 text-slate-600" />
                              )}
                            </span>

                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono text-xs font-bold bg-slate-900 text-white px-2.5 py-0.5 rounded-lg">
                                  {og.order?.order_no || 'Direct / General'}
                                </span>
                                <h4 className="text-sm font-bold text-slate-900">
                                  {og.order?.product_name || 'General Inventory Allocation'}
                                </h4>
                                {og.client &&
                                  (canAccessClients ? (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onOpenClient(og.client!.id);
                                      }}
                                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200/80 px-2 py-0.5 rounded-md hover:bg-indigo-100 cursor-pointer"
                                    >
                                      <Building2 className="h-3 w-3" />
                                      {og.client.name}{' '}
                                      {og.client.company_name ? `(${og.client.company_name})` : ''}
                                    </button>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200/80 px-2 py-0.5 rounded-md">
                                      <Building2 className="h-3 w-3" />
                                      {og.client.name}{' '}
                                      {og.client.company_name ? `(${og.client.company_name})` : ''}
                                    </span>
                                  ))}
                              </div>

                              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1 text-xs text-slate-600">
                                {og.order?.total_qty ? (
                                  <span className="flex items-center gap-1">
                                    <Package className="h-3.5 w-3.5 text-slate-400" />
                                    <span className="font-semibold text-slate-800 font-mono">
                                      {og.order.total_qty.toLocaleString()}
                                    </span>{' '}
                                    batch units
                                  </span>
                                ) : null}
                                {og.order?.due_date && (
                                  <span className="flex items-center gap-1">
                                    <Calendar className="h-3.5 w-3.5 text-slate-400" />
                                    Target:{' '}
                                    <span className="font-medium text-slate-800">
                                      {formatDate(og.order.due_date)}
                                    </span>
                                  </span>
                                )}
                                <span className="font-medium text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded text-[11px]">
                                  {orderAllocations.length} pending component
                                  {orderAllocations.length > 1 ? 's' : ''}
                                </span>
                                {og.overdueCount > 0 && (
                                  <span className="font-medium text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded text-[11px] flex items-center gap-1">
                                    <AlertTriangle className="h-3 w-3 text-rose-600" />
                                    {og.overdueCount} overdue
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          <div
                            className="flex items-center gap-2 self-end md:self-center"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {og.order && (
                              <button
                                type="button"
                                onClick={() => onFocusOrder(og.orderId)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold text-indigo-700 bg-white border border-slate-200 hover:bg-indigo-50 hover:border-indigo-200 transition cursor-pointer shadow-2xs"
                              >
                                View Order
                                <ExternalLink className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </div>

                        {isExpanded && (
                          <>
                            {/* Mobile stacked cards (< md) */}
                            <div className="md:hidden divide-y divide-slate-100 border-t border-slate-100 bg-white">
                              {orderAllocations.map((item, idx) => {
                                const isOverdue = item.timeline && item.timeline < today;
                                const isService = isServiceComponent(item.component_name);
                                const matchedSku =
                                  item.stock_item ||
                                  itemsCatalog.find((cat) => cat.id === item.stock_item_id);

                                return (
                                  <div key={`m-${item.id}`} className="p-3.5 space-y-2.5 text-xs">
                                    <div className="flex items-start justify-between gap-2">
                                      <div className="min-w-0">
                                        <span className="text-[11px] font-mono text-slate-400 mr-1.5">
                                          #{idx + 1}
                                        </span>
                                        <span className="font-bold text-slate-900">
                                          {item.component_name}
                                        </span>
                                        {item.description && (
                                          <p className="text-slate-600 mt-0.5">{item.description}</p>
                                        )}
                                      </div>
                                      <span className="font-mono font-bold text-slate-800 shrink-0">
                                        {(item.qty || og.order?.total_qty || 1).toLocaleString()} units
                                      </span>
                                    </div>

                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div>
                                        {isService ? (
                                          <span className="text-[11px] text-indigo-700 font-medium bg-indigo-50 border border-indigo-200/80 px-2 py-0.5 rounded">
                                            Uses Order Bottles (No Inward)
                                          </span>
                                        ) : matchedSku ? (
                                          <span className="text-slate-800 font-semibold">
                                            {matchedSku.name}
                                            {matchedSku.color ? ` [${matchedSku.color}]` : ''}
                                          </span>
                                        ) : (
                                          <span className="text-[11px] text-amber-700 font-semibold bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                                            Not Linked (Prompt on Receive)
                                          </span>
                                        )}
                                      </div>

                                      {item.timeline && (
                                        <span
                                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono text-[11px] font-semibold ${
                                            isOverdue
                                              ? 'bg-rose-100 text-rose-800 border border-rose-200'
                                              : 'bg-slate-100 text-slate-700'
                                          }`}
                                        >
                                          {isOverdue && (
                                            <AlertTriangle className="h-3 w-3 text-rose-600" />
                                          )}
                                          {formatDate(item.timeline)}
                                        </span>
                                      )}
                                    </div>

                                    <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                                      {isUnassigned ? (
                                        canEditOrders ? (
                                          <Button
                                            variant="secondary"
                                            size="sm"
                                            className="min-h-[40px] bg-amber-100 text-amber-900 hover:bg-amber-200 border-amber-300"
                                            onClick={() => {
                                              setReassignItem(item);
                                              setNewVendorId('');
                                            }}
                                          >
                                            <ArrowRightLeft className="h-4 w-4" />
                                            Assign Supplier
                                          </Button>
                                        ) : (
                                          <span className="text-slate-400 text-xs italic">
                                            Unassigned
                                          </span>
                                        )
                                      ) : canEditOrders ? (
                                        <>
                                          <button
                                            type="button"
                                            className="min-w-[40px] min-h-[40px] p-2 text-slate-500 hover:text-slate-700 hover:bg-slate-100 rounded-lg border border-slate-200 transition cursor-pointer flex items-center justify-center"
                                            onClick={() => {
                                              setReassignItem(item);
                                              setNewVendorId(item.vendor_id || '');
                                            }}
                                            title="Reassign to another vendor"
                                            aria-label={`Reassign supplier for ${item.component_name}`}
                                          >
                                            <ArrowRightLeft className="h-4 w-4" />
                                          </button>
                                          <button
                                            type="button"
                                            className="min-w-[40px] min-h-[40px] p-2 text-slate-500 hover:text-slate-700 hover:bg-slate-100 rounded-lg border border-slate-200 transition cursor-pointer flex items-center justify-center"
                                            onClick={() => onOpenCustomReceive(item)}
                                            title="Custom Qty / Storage Bay / Link SKU"
                                            aria-label={`Custom receive options for ${item.component_name}`}
                                          >
                                            <SlidersHorizontal className="h-4 w-4" />
                                          </button>
                                          <Button
                                            variant="primary"
                                            size="sm"
                                            className={`min-h-[40px] ${
                                              isService
                                                ? 'bg-indigo-600 hover:bg-indigo-700 text-white'
                                                : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                                            }`}
                                            onClick={() => onInitiateReceive(item)}
                                          >
                                            <Check className="h-4 w-4" />
                                            {isService ? 'Mark Done' : 'Receive'}
                                          </Button>
                                        </>
                                      ) : (
                                        <span className="text-slate-400 text-xs italic">Pending</span>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>

                            {/* Desktop table (>= md) */}
                            <div className="hidden md:block overflow-x-auto border-t border-slate-100 bg-white">
                              <table className="w-full text-left text-xs border-collapse">
                                <thead>
                                  <tr className="bg-slate-100/60 text-slate-600 font-semibold border-b border-slate-200/80">
                                    <th className="py-2.5 px-3 w-10 text-center text-slate-400">#</th>
                                    <th className="py-2.5 px-4 w-40">Component</th>
                                    <th className="py-2.5 px-4 min-w-[180px]">Specification</th>
                                    <th className="py-2.5 px-4 min-w-[180px]">Warehouse SKU</th>
                                    <th className="py-2.5 px-4 w-24 text-center">Planned Qty</th>
                                    <th className="py-2.5 px-4 w-28 text-center">Expected Due</th>
                                    <th className="py-2.5 px-4 w-48 text-right">Quick Actions</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                  {orderAllocations.map((item, idx) => {
                                    const isOverdue = item.timeline && item.timeline < today;
                                    const isService = isServiceComponent(item.component_name);
                                    const matchedSku =
                                      item.stock_item ||
                                      itemsCatalog.find((cat) => cat.id === item.stock_item_id);

                                    return (
                                      <tr key={item.id} className="hover:bg-slate-50/80 transition">
                                        <td className="py-2.5 px-3 text-center text-slate-400 font-mono">
                                          {idx + 1}
                                        </td>
                                        <td className="py-2.5 px-4 font-bold text-slate-900">
                                          {item.component_name}
                                        </td>
                                        <td className="py-2.5 px-4 text-slate-600">
                                          {item.description || (
                                            <span className="italic text-slate-400">
                                              No details specified
                                            </span>
                                          )}
                                        </td>
                                        <td className="py-2.5 px-4">
                                          {isService ? (
                                            <span className="text-[11px] text-indigo-700 font-medium bg-indigo-50 border border-indigo-200/80 px-2 py-0.5 rounded">
                                              Uses Order Bottles (No Inward)
                                            </span>
                                          ) : matchedSku ? (
                                            <div className="text-slate-800">
                                              <span className="font-semibold">{matchedSku.name}</span>
                                              {matchedSku.color && (
                                                <span className="text-[10px] text-slate-500 ml-1">
                                                  [{matchedSku.color}]
                                                </span>
                                              )}
                                            </div>
                                          ) : (
                                            <span className="text-[11px] text-amber-700 font-semibold bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                                              Not Linked (Prompt on Receive)
                                            </span>
                                          )}
                                        </td>
                                        <td className="py-2.5 px-4 text-center font-mono font-semibold text-slate-700">
                                          {(item.qty || og.order?.total_qty || 1).toLocaleString()}
                                        </td>
                                        <td className="py-2.5 px-4 text-center">
                                          {item.timeline ? (
                                            <span
                                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono text-[11px] font-semibold ${
                                                isOverdue
                                                  ? 'bg-rose-100 text-rose-800 border border-rose-200'
                                                  : 'bg-slate-100 text-slate-700'
                                              }`}
                                            >
                                              {isOverdue && (
                                                <AlertTriangle className="h-3 w-3 text-rose-600" />
                                              )}
                                              {formatDate(item.timeline)}
                                            </span>
                                          ) : (
                                            <span className="text-slate-400">-</span>
                                          )}
                                        </td>
                                        <td className="py-2.5 px-4 text-right">
                                          <div className="flex items-center justify-end gap-1.5">
                                            {isUnassigned ? (
                                              canEditOrders ? (
                                                <Button
                                                  variant="secondary"
                                                  size="sm"
                                                  className="bg-amber-100 text-amber-900 hover:bg-amber-200 border-amber-300"
                                                  onClick={() => {
                                                    setReassignItem(item);
                                                    setNewVendorId('');
                                                  }}
                                                >
                                                  <ArrowRightLeft className="h-4 w-4" />
                                                  Assign Supplier
                                                </Button>
                                              ) : (
                                                <span className="text-slate-400 text-xs italic">
                                                  Unassigned
                                                </span>
                                              )
                                            ) : canEditOrders ? (
                                              <>
                                                <button
                                                  type="button"
                                                  className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition cursor-pointer"
                                                  onClick={() => {
                                                    setReassignItem(item);
                                                    setNewVendorId(item.vendor_id || '');
                                                  }}
                                                  title="Reassign to another vendor"
                                                >
                                                  <ArrowRightLeft className="h-4 w-4" />
                                                </button>
                                                <button
                                                  type="button"
                                                  className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition cursor-pointer"
                                                  onClick={() => onOpenCustomReceive(item)}
                                                  title="Custom Qty / Storage Bay / Link SKU"
                                                >
                                                  <SlidersHorizontal className="h-4 w-4" />
                                                </button>
                                                <Button
                                                  variant="primary"
                                                  size="sm"
                                                  className={
                                                    isService
                                                      ? 'bg-indigo-600 hover:bg-indigo-700 text-white'
                                                      : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                                                  }
                                                  onClick={() => onInitiateReceive(item)}
                                                >
                                                  <Check className="h-4 w-4" />
                                                  {isService ? 'Mark Done' : 'Receive'}
                                                </Button>
                                              </>
                                            ) : (
                                              <span className="text-slate-400 text-xs italic">
                                                Pending
                                              </span>
                                            )}
                                          </div>
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Bulk Intake Modal */}
      <BulkVendorReceiveModal
        target={bulkTarget}
        itemsCatalog={itemsCatalog}
        onClose={() => setBulkTarget(null)}
        onItemsCreated={onItemsCreated}
        onConfirm={onBulkReceive}
      />

      {/* Reassign Vendor Modal */}
      <Modal
        isOpen={Boolean(reassignItem)}
        onClose={() => setReassignItem(null)}
        loading={reassigning}
        title={reassignItem?.vendor_id ? 'Reassign Supplier' : 'Assign Supplier'}
        maxWidthClass="max-w-md"
      >
        {reassignItem && (
          <div className="space-y-4">
            <p className="text-xs text-slate-600">
              {reassignItem.vendor_id ? 'Change or unassign supplier for' : 'Select supplier for'}{' '}
              <strong className="text-slate-900">{reassignItem.component_name}</strong> on order{' '}
              <span className="font-mono font-bold text-indigo-700">
                {reassignItem.order?.order_no}
              </span>
            </p>
            <div>
              <label
                htmlFor="reassign-vendor-select"
                className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1"
              >
                Select Supplier
              </label>
              <select
                id="reassign-vendor-select"
                className={inputClass}
                value={newVendorId}
                onChange={(e) => setNewVendorId(e.target.value)}
              >
                <option value="">
                  {reassignItem.vendor_id ? '-- Unassign Supplier --' : '-- Choose Supplier --'}
                </option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} {s.contact ? `(${s.contact})` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setReassignItem(null)} disabled={reassigning}>
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                loading={reassigning}
                disabled={
                  (!newVendorId && !reassignItem.vendor_id) ||
                  (newVendorId || null) === (reassignItem.vendor_id || null)
                }
                onClick={() => void handleConfirmReassign()}
              >
                {!newVendorId && reassignItem.vendor_id
                  ? 'Unassign Supplier'
                  : reassignItem.vendor_id
                  ? 'Confirm Reassign'
                  : 'Assign Supplier'}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
