import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  FileText,
  Filter,
  Layers,
  Lock,
  MessageCircle,
  MoreVertical,
  Package,
  Pencil,
  Plus,
  Printer,
  Repeat,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import { Button, Card } from '@/components/ui';
import type { NavigationContext } from '@/components/AppShell';
import type { View } from '@/lib/types';
import type {
  FollowUpStatus,
  Item,
  MaterialAllocation,
  OrderBatchDetail,
  OrderBatchDetailVariant,
  Supplier,
  UnifiedProductionOrder,
} from '@/lib/types/database';
import { classNames, formatDate, getTodayDateString, normalizePhoneForWhatsApp } from '@/lib/utils';
import { useMediaQuery } from '@/lib/useMediaQuery';
import { FollowUpStepRow } from '../follow-up/FollowUpStepRow';
import { buildWhatsAppFollowUpMessage, computeOrderFollowUpStats, sortFollowUpSteps } from '../follow-up/followUpUtils';
import { BatchDetailsPanel } from './BatchDetailsPanel';
import { BomAllocationList } from './BomAllocationList';
import {
  groupOrderIntoContextualSections,
  type ContextualSectionId,
} from './orderContextualSections';
import type { AllocationDraftOverride } from './useUnifiedOrdersData';

export type UnifiedOrderCardProps = {
  order: UnifiedProductionOrder;
  isExpanded: boolean;
  items: Item[];
  suppliers: Supplier[];
  canEditOrders: boolean;
  canEditFollowUps: boolean;
  canAllocateStockBom: boolean;
  canReverseAllocation: boolean;
  canAccessView: (view: View) => boolean;
  duplicatingAllocId: string | null;
  onToggleExpand: (orderId: string) => void;
  onViewChange?: (view: View, context?: NavigationContext) => void;
  onStepStatusChange: (orderId: string, stepId: string, nextStatus: FollowUpStatus) => void;
  onStepMessageSave: (orderId: string, stepId: string, nextMessage: string) => Promise<boolean>;
  onAllocationFieldChange: (
    allocationId: string,
    field: keyof MaterialAllocation,
    value: string | number | null
  ) => Promise<boolean>;
  onDuplicateAllocationRow: (orderId: string, alloc: MaterialAllocation) => void;
  onAddCustomRow: (orderId: string, componentName: string) => Promise<boolean>;
  onDeleteAllocationRow: (allocationId: string, componentName: string) => void;
  onAddBatchDetail: (
    orderId: string,
    payload: {
      fragrance_name: string;
      party_name?: string | null;
      variants: OrderBatchDetailVariant[];
    }
  ) => Promise<boolean>;
  onUpdateBatchDetail: (
    orderId: string,
    batchDetailId: string,
    patch: Partial<Pick<OrderBatchDetail, 'fragrance_name' | 'party_name' | 'variants'>>
  ) => Promise<boolean>;
  onDeleteBatchDetail: (orderId: string, batchDetailId: string) => Promise<boolean>;
  onInitiateReceive: (
    alloc: MaterialAllocation,
    order: UnifiedProductionOrder,
    drafts?: AllocationDraftOverride
  ) => void;
  onOpenCustomReceive: (
    alloc: MaterialAllocation,
    order: UnifiedProductionOrder,
    drafts?: AllocationDraftOverride
  ) => void;
  onRevertAllocation: (
    alloc: MaterialAllocation,
    orderStatus: UnifiedProductionOrder['status']
  ) => void;
  onOpenNewSkuModal: (target: {
    id: string;
    component_name: string;
    initialCategory: string;
    initialName: string;
  }) => void;
  onCopySummary: (message: string) => void;
  onPrintOrder: (order: UnifiedProductionOrder, mode: 'job_card' | 'follow_up' | 'combined') => void;
  onInitFollowUpSteps: (orderId: string) => Promise<boolean>;
  onRequestEditOrder: (order: UnifiedProductionOrder) => void;
  onRequestCompleteOrder: (order: UnifiedProductionOrder) => void;
  onRequestCancelOrder: (order: UnifiedProductionOrder) => void;
  onRequestReopenOrder: (order: UnifiedProductionOrder) => void;
  onRequestRepeatOrder: (order: UnifiedProductionOrder) => void;
  onRequestDeleteOrder: (order: UnifiedProductionOrder) => void;
};

const ORDER_STATUS_BADGE: Record<
  UnifiedProductionOrder['status'],
  { label: string; cls: string }
> = {
  planning: { label: 'Planning', cls: 'bg-amber-100 text-amber-800 border-amber-200' },
  in_progress: { label: 'In Progress', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  completed: { label: 'Completed (Read-Only)', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  cancelled: { label: 'Cancelled (Read-Only)', cls: 'bg-slate-100 text-slate-700 border-slate-300' },
};

export function UnifiedOrderCard({
  order,
  isExpanded,
  items,
  suppliers,
  canEditOrders,
  canEditFollowUps,
  canAllocateStockBom,
  canReverseAllocation,
  canAccessView,
  duplicatingAllocId,
  onToggleExpand,
  onViewChange,
  onStepStatusChange,
  onStepMessageSave,
  onAllocationFieldChange,
  onDuplicateAllocationRow,
  onAddCustomRow,
  onDeleteAllocationRow,
  onAddBatchDetail,
  onUpdateBatchDetail,
  onDeleteBatchDetail,
  onInitiateReceive,
  onOpenCustomReceive,
  onRevertAllocation,
  onOpenNewSkuModal,
  onCopySummary,
  onPrintOrder,
  onInitFollowUpSteps,
  onRequestEditOrder,
  onRequestCompleteOrder,
  onRequestCancelOrder,
  onRequestReopenOrder,
  onRequestRepeatOrder,
  onRequestDeleteOrder,
}: UnifiedOrderCardProps) {
  const [actionNeededOnly, setActionNeededOnly] = useState(false);
  const [collapsedSections, setCollapsedSections] = useState<Set<ContextualSectionId>>(new Set());
  const [customRowName, setCustomRowName] = useState('');
  const [printMenuOpen, setPrintMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [initializingSteps, setInitializingSteps] = useState(false);

  const printMenuRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const isDesktopLayout = useMediaQuery('(min-width: 1024px)');

  useEffect(() => {
    if (!printMenuOpen && !moreMenuOpen) return;
    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (printMenuOpen && printMenuRef.current && target && !printMenuRef.current.contains(target)) {
        setPrintMenuOpen(false);
      }
      if (moreMenuOpen && moreMenuRef.current && target && !moreMenuRef.current.contains(target)) {
        setMoreMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPrintMenuOpen(false);
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [printMenuOpen, moreMenuOpen]);

  const today = getTodayDateString();
  const isArchived = order.status === 'completed' || order.status === 'cancelled';
  const isOrderReadOnly = !canEditOrders || isArchived;
  const isFollowUpReadOnly = !canEditFollowUps || isArchived;
  const isOrderOverdue = !isArchived && Boolean(order.due_date && order.due_date < today);

  const allocations = order.material_allocations;
  const steps = sortFollowUpSteps(order.follow_up_steps);
  const followUpStats = computeOrderFollowUpStats(steps);

  const totalBom = allocations.length;
  const receivedBom = allocations.filter((a) => a.status === 'received').length;
  const bomPct = totalBom > 0 ? Math.round((receivedBom / totalBom) * 100) : 0;
  const allBomReceived = totalBom > 0 && receivedBom === totalBom;

  const grouped = groupOrderIntoContextualSections(allocations, steps);
  const visibleSections = actionNeededOnly
    ? grouped.sections.filter((s) => s.hasActionNeeded)
    : grouped.sections;

  const statusMeta = ORDER_STATUS_BADGE[order.status];
  const waPhone = normalizePhoneForWhatsApp(order.client?.phone);
  const summaryMessage = buildWhatsAppFollowUpMessage(order);
  const waHref = waPhone
    ? `https://wa.me/${waPhone}?text=${encodeURIComponent(summaryMessage)}`
    : undefined;

  const toggleSection = (sectionId: ContextualSectionId) => {
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      if (next.has(sectionId)) next.delete(sectionId);
      else next.add(sectionId);
      return next;
    });
  };

  const handleExpandAllSections = () => setCollapsedSections(new Set());
  const handleCollapseAllSections = () =>
    setCollapsedSections(new Set(grouped.sections.map((s) => s.id)));

  const handleSubmitCustomRow = async () => {
    if (!customRowName.trim()) return;
    const ok = await onAddCustomRow(order.id, customRowName);
    if (ok) {
      setCustomRowName('');
    }
  };

  return (
    <Card className="overflow-hidden border border-slate-200/90 shadow-sm rounded-2xl bg-white transition-all hover:border-slate-300">
      {/* Top Client & Dual Progress Banner */}
      <div className="bg-gradient-to-r from-indigo-50/90 via-indigo-50/40 to-slate-50 border-b border-indigo-100/80 px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-1.5 bg-indigo-600 text-white rounded-lg shadow-xs shrink-0">
            <Building2 className="h-4 w-4" />
          </div>
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            {canAccessView('clients') && order.client_id ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onViewChange?.('clients', { clientId: order.client_id });
                }}
                className="text-base sm:text-lg font-black tracking-tight text-indigo-950 hover:text-indigo-700 hover:underline cursor-pointer text-left truncate"
                title="View client profile and order history"
              >
                {order.client?.name || 'Direct / Internal Order'}
              </button>
            ) : (
              <span className="text-base sm:text-lg font-black tracking-tight text-indigo-950 truncate">
                {order.client?.name || 'Direct / Internal Order'}
              </span>
            )}
            {order.client?.company_name && (
              <span className="text-xs font-semibold text-indigo-700 bg-indigo-100/80 border border-indigo-200/80 px-2 py-0.5 rounded-md">
                {order.client.company_name}
              </span>
            )}
          </div>
        </div>

        {/* Dual Progress Pills: Follow-Ups + BOM */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2 bg-white/90 px-3 py-1.5 rounded-xl border border-indigo-100 shadow-2xs">
            <div className="text-right">
              <div className="text-[11px] font-bold text-slate-800">
                Follow-Ups {followUpStats.yesCount}/{followUpStats.totalSteps}
              </div>
              <div className="text-[10px] text-slate-500">{followUpStats.completionPct}% Yes</div>
            </div>
            <div className="w-14 bg-slate-200 rounded-full h-2 overflow-hidden">
              <div
                className={classNames(
                  'h-full rounded-full transition-all duration-300',
                  followUpStats.isFullyReady
                    ? 'bg-emerald-500'
                    : followUpStats.isBlocked
                    ? 'bg-rose-500'
                    : 'bg-indigo-600'
                )}
                style={{ width: `${followUpStats.completionPct}%` }}
              />
            </div>
          </div>

          <div className="flex items-center gap-2 bg-white/90 px-3 py-1.5 rounded-xl border border-indigo-100 shadow-2xs">
            <div className="text-right">
              <div className="text-[11px] font-bold text-slate-800">
                BOM {receivedBom}/{totalBom}
              </div>
              <div className="text-[10px] text-slate-500">{bomPct}% received</div>
            </div>
            <div className="w-14 bg-slate-200 rounded-full h-2 overflow-hidden">
              <div
                className={classNames(
                  'h-full rounded-full transition-all duration-300',
                  allBomReceived ? 'bg-emerald-500' : 'bg-amber-500'
                )}
                style={{ width: `${bomPct}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Order Summary Header */}
      <div className="p-4 sm:p-5 bg-gradient-to-r from-slate-50/70 via-white to-slate-50/40 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <button
          type="button"
          aria-expanded={isExpanded}
          onClick={() => onToggleExpand(order.id)}
          className="flex-1 text-left flex items-start sm:items-center gap-3.5 min-w-0 cursor-pointer group focus:outline-none"
        >
          <span className="mt-0.5 sm:mt-0 p-1.5 rounded-lg border border-slate-200 bg-white text-slate-500 group-hover:text-slate-800 group-hover:bg-slate-100 transition shrink-0">
            {isExpanded ? <ChevronUp className="h-5 w-5" /> : <ChevronDown className="h-5 w-5" />}
          </span>

          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-sm font-bold bg-slate-900 text-white px-2.5 py-0.5 rounded-lg tracking-wide shadow-xs">
                {order.order_no}
              </span>

              <h3 className="text-base font-bold text-slate-900">{order.product_name}</h3>

              <span
                className={classNames(
                  'text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border',
                  statusMeta.cls
                )}
              >
                {statusMeta.label}
              </span>

              {/* Order Confirmation Status Pill */}
              {steps.length > 0 ? (
                <span
                  className={classNames(
                    'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-bold',
                    followUpStats.orderConfirmedStatus === 'yes'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : followUpStats.orderConfirmedStatus === 'no'
                      ? 'bg-rose-50 text-rose-700 border-rose-200'
                      : 'bg-amber-50 text-amber-800 border-amber-200'
                  )}
                >
                  {followUpStats.orderConfirmedStatus === 'yes' ? (
                    <CheckCircle2 className="h-3 w-3" />
                  ) : followUpStats.orderConfirmedStatus === 'no' ? (
                    <XCircle className="h-3 w-3" />
                  ) : (
                    <Clock className="h-3 w-3" />
                  )}
                  Confirmed:{' '}
                  {followUpStats.orderConfirmedStatus === 'yes'
                    ? 'Yes'
                    : followUpStats.orderConfirmedStatus === 'no'
                    ? 'No'
                    : 'Pending'}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-600">
                  <Clock className="h-3 w-3" />
                  Checkpoints Unseeded
                </span>
              )}

              {followUpStats.noCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-rose-600 px-2.5 py-0.5 text-[11px] font-bold text-white">
                  <AlertTriangle className="h-3 w-3" />
                  {followUpStats.noCount} Blocked
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
              <span className="flex items-center gap-1">
                <Package className="h-3.5 w-3.5 text-slate-400" />
                <span className="font-semibold text-slate-800 font-mono">
                  {order.total_qty.toLocaleString()}
                </span>{' '}
                units
              </span>
              {order.due_date && (
                <span
                  className={classNames(
                    'flex items-center gap-1',
                    isOrderOverdue ? 'text-rose-700 font-bold' : ''
                  )}
                >
                  <Calendar
                    className={classNames(
                      'h-3.5 w-3.5',
                      isOrderOverdue ? 'text-rose-600' : 'text-slate-400'
                    )}
                  />
                  Target:{' '}
                  <span className={isOrderOverdue ? 'text-rose-700' : 'font-medium text-slate-800'}>
                    {formatDate(order.due_date)}
                  </span>
                  {isOrderOverdue && (
                    <span className="ml-1 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-700 border border-rose-200">
                      Overdue
                    </span>
                  )}
                </span>
              )}
              <span className="text-slate-400">Created {formatDate(order.created_at)}</span>
            </div>

            {Array.isArray(order.variants) && order.variants.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-500 font-medium">Variants:</span>
                {order.variants.map((variant, idx) => (
                  <span
                    key={idx}
                    className="text-[11px] font-medium bg-slate-100 text-slate-700 px-2 py-0.5 rounded border border-slate-200/80"
                  >
                    {String(variant)}
                  </span>
                ))}
              </div>
            )}
          </div>
        </button>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2 lg:justify-end shrink-0">
          {waHref ? (
            <a
              href={waHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-700 hover:bg-emerald-100 transition min-h-[40px] sm:min-h-0"
              title="Send follow-up summary on WhatsApp"
            >
              <MessageCircle className="h-3.5 w-3.5" />
              <span>WhatsApp</span>
            </a>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-[40px] sm:min-h-0"
              disabled
              title="Client phone number is missing or invalid"
            >
              <MessageCircle className="h-3.5 w-3.5" />
              <span>WhatsApp</span>
            </Button>
          )}

          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-[40px] sm:min-h-0"
            onClick={() => onCopySummary(summaryMessage)}
            title="Copy follow-up summary to clipboard"
          >
            <Copy className="h-3.5 w-3.5" />
            <span>Copy</span>
          </Button>

          {/* Accessible Print Menu */}
          <div className="relative" ref={printMenuRef}>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="min-h-[40px] sm:min-h-0"
              aria-haspopup="menu"
              aria-expanded={printMenuOpen}
              onClick={() => {
                setMoreMenuOpen(false);
                setPrintMenuOpen((o) => !o);
              }}
              title="Print Job Card, Follow-Up Sheet, or Combined Dossier"
            >
              <Printer className="h-3.5 w-3.5" />
              <span>Print</span>
              <ChevronDown className="h-3 w-3" />
            </Button>
            {printMenuOpen && (
              <div
                role="menu"
                aria-label="Print options"
                className="absolute right-0 mt-1 w-52 rounded-xl border border-slate-200 bg-white py-1 shadow-xl z-20 text-xs"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setPrintMenuOpen(false);
                    onPrintOrder(order, 'combined');
                  }}
                  className="w-full text-left px-3 py-2.5 sm:py-2 font-semibold text-slate-800 hover:bg-indigo-50 hover:text-indigo-700 cursor-pointer"
                >
                  Combined Order Dossier
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setPrintMenuOpen(false);
                    onPrintOrder(order, 'job_card');
                  }}
                  className="w-full text-left px-3 py-2.5 sm:py-2 font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Factory Job Card (BOM)
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setPrintMenuOpen(false);
                    onPrintOrder(order, 'follow_up');
                  }}
                  className="w-full text-left px-3 py-2.5 sm:py-2 font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Follow-Up Sheet
                </button>
              </div>
            )}
          </div>

          {canEditOrders && !isArchived && (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-[40px] sm:min-h-0"
                onClick={() => onRequestEditOrder(order)}
                title="Edit product name, target quantity, due date, variants, or notes"
              >
                <Pencil className="h-3.5 w-3.5" />
                <span>Edit</span>
              </Button>
              <Button
                type="button"
                variant={allBomReceived ? 'success' : 'primary'}
                size="sm"
                className="min-h-[40px] sm:min-h-0"
                onClick={() => onRequestCompleteOrder(order)}
                title="Complete order and move to Order History"
              >
                <CheckCircle2 className="h-4 w-4" />
                Complete Order
              </Button>
            </>
          )}

          {canEditOrders && isArchived && (
            <>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="min-h-[40px] sm:min-h-0"
                onClick={() => onRequestReopenOrder(order)}
                title="Reopen order and restore to active pipeline"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reopen
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                className="min-h-[40px] sm:min-h-0 bg-indigo-600 hover:bg-indigo-700"
                onClick={() => onRequestRepeatOrder(order)}
                title="Clone this order into a new pending production order"
              >
                <Repeat className="h-3.5 w-3.5" />
                Repeat
              </Button>
            </>
          )}

          {canEditOrders && (
            <div className="relative" ref={moreMenuRef}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-[40px] min-w-[40px] sm:min-h-0 sm:min-w-0 px-2"
                aria-haspopup="menu"
                aria-expanded={moreMenuOpen}
                aria-label={`More actions for ${order.order_no}`}
                onClick={() => {
                  setPrintMenuOpen(false);
                  setMoreMenuOpen((o) => !o);
                }}
                title="Order lifecycle & delete actions"
              >
                <MoreVertical className="h-4 w-4" />
              </Button>
              {moreMenuOpen && (
                <div
                  role="menu"
                  aria-label="Order lifecycle actions"
                  className="absolute right-0 mt-1 w-48 rounded-xl border border-slate-200 bg-white py-1 shadow-xl z-20 text-xs"
                >
                  {!isArchived && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onRequestCancelOrder(order);
                      }}
                      className="w-full text-left px-3 py-2.5 sm:py-2 font-semibold text-amber-700 hover:bg-amber-50 flex items-center gap-2 cursor-pointer"
                    >
                      <Ban className="h-3.5 w-3.5" />
                      Cancel Order
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      onRequestDeleteOrder(order);
                    }}
                    className="w-full text-left px-3 py-2.5 sm:py-2 font-semibold text-rose-600 hover:bg-rose-50 flex items-center gap-2 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete Order
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Expanded Contextual Workspace */}
      {isExpanded && (
        <div className="p-4 sm:p-5 bg-slate-50/70 space-y-5">
          {/* Archived / Read-Only Notice */}
          {(isArchived || (isOrderReadOnly && isFollowUpReadOnly)) && (
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-600">
              <Lock className="h-4 w-4 text-slate-500 shrink-0" />
              <span>
                {isArchived
                  ? `This order is ${order.status}. Both BOM allocations and follow-up steps are locked in read-only audit mode.`
                  : 'Read-only workstation mode — only Admin and Procurement Officer can modify BOM allocations or follow-up steps.'}
              </span>
            </div>
          )}

          {/* Production Notes Callout (if present) */}
          {order.notes && order.notes.trim() && (
            <div className="flex items-start gap-2.5 rounded-xl border border-indigo-100 bg-white px-3.5 py-2.5 text-xs text-slate-700 shadow-2xs">
              <FileText className="h-4 w-4 text-indigo-600 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <span className="font-bold text-indigo-950 mr-1.5">Production Notes:</span>
                <span className="whitespace-pre-line">{order.notes}</span>
              </div>
            </div>
          )}

          {/* Missing Checkpoints State vs Unconfirmed Order Alert (active orders only) */}
          {!isArchived && steps.length === 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-900">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                <span>
                  Follow-up checkpoints have not been initialized for this order yet.
                </span>
              </div>
              {canEditFollowUps && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  loading={initializingSteps}
                  onClick={() => {
                    setInitializingSteps(true);
                    void onInitFollowUpSteps(order.id).finally(() => setInitializingSteps(false));
                  }}
                >
                  Initialize Checkpoints
                </Button>
              )}
            </div>
          ) : (
            !isArchived &&
            !followUpStats.isConfirmed && (
              <div
                className={classNames(
                  'flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs font-semibold',
                  followUpStats.orderConfirmedStatus === 'no'
                    ? 'border-rose-200 bg-rose-50 text-rose-800'
                    : 'border-amber-200 bg-amber-50 text-amber-800'
                )}
              >
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  Order confirmation is currently{' '}
                  <strong>{followUpStats.orderConfirmedStatus === 'no' ? 'No' : 'Pending'}</strong>{' '}
                  &mdash; confirm commercial specs with party. Component preparation remains editable
                  on active orders.
                </span>
              </div>
            )
          )}

          {/* Order Commercial Gate Strip (Step #1) */}
          {grouped.orderConfirmationStep && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between px-1">
                <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-700">
                  Commercial Confirmation Gate
                </span>
              </div>
              <FollowUpStepRow
                step={grouped.orderConfirmationStep}
                isReadOnly={isFollowUpReadOnly}
                onStatusChange={(stepId, nextStatus) =>
                  onStepStatusChange(order.id, stepId, nextStatus)
                }
                onMessageSave={(stepId, nextMessage) =>
                  onStepMessageSave(order.id, stepId, nextMessage)
                }
              />
            </div>
          )}

          {/* Contextual Sections Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200/80">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                <Layers className="h-3.5 w-3.5 text-indigo-600" />
                Contextual Component Sections
              </span>
              <button
                type="button"
                onClick={() => setActionNeededOnly((prev) => !prev)}
                className={classNames(
                  'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition cursor-pointer',
                  actionNeededOnly
                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-2xs'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                )}
              >
                <Filter className="h-3 w-3" />
                {actionNeededOnly ? 'Showing Action Needed Only' : 'Show Action Needed Only'}
              </button>
            </div>

            <div className="flex items-center gap-1.5 text-xs">
              <button
                type="button"
                onClick={handleExpandAllSections}
                className="text-slate-600 hover:text-slate-900 px-2 py-1 rounded hover:bg-slate-200/60 cursor-pointer font-medium"
              >
                Expand Sections
              </button>
              <button
                type="button"
                onClick={handleCollapseAllSections}
                className="text-slate-600 hover:text-slate-900 px-2 py-1 rounded hover:bg-slate-200/60 cursor-pointer font-medium"
              >
                Collapse Sections
              </button>
            </div>
          </div>

          {/* 6 Contextual Component Sections */}
          {visibleSections.length === 0 ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-6 text-center text-xs font-semibold text-emerald-800">
              All BOM allocations and follow-up checkpoints are completed for this order! Disable
              &ldquo;Action Needed Only&rdquo; to inspect all sections.
            </div>
          ) : (
            <div className="space-y-4">
              {visibleSections.map((section) => {
                const isSecCollapsed = collapsedSections.has(section.id);

                return (
                  <div
                    key={section.id}
                    className="rounded-2xl border border-slate-200 bg-white shadow-2xs overflow-hidden"
                  >
                    {/* Section Header */}
                    <button
                      type="button"
                      onClick={() => toggleSection(section.id)}
                      aria-expanded={!isSecCollapsed}
                      className="w-full px-3 sm:px-4 py-3 bg-slate-50/90 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-2 text-left cursor-pointer hover:bg-slate-100/70 transition min-w-0"
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white text-[11px] font-bold">
                          {section.number}
                        </span>
                        <div className="min-w-0 flex-1">
                          <h4 className="text-sm font-bold text-slate-900 break-words">{section.title}</h4>
                          <p className="text-[11px] text-slate-500 line-clamp-2 sm:truncate">{section.subtitle}</p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 max-w-full min-w-0">
                        {section.bomTotalCount > 0 && (
                          <span
                            className={classNames(
                              'px-2 py-0.5 rounded-full text-[11px] font-bold border',
                              section.bomPendingCount === 0
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : 'bg-amber-50 text-amber-800 border-amber-200'
                            )}
                          >
                            BOM: {section.bomReceivedCount}/{section.bomTotalCount} Received
                          </span>
                        )}
                        {section.stepsTotalCount > 0 && (
                          <span
                            className={classNames(
                              'px-2 py-0.5 rounded-full text-[11px] font-bold border',
                              section.stepsNoCount > 0
                                ? 'bg-rose-50 text-rose-700 border-rose-200'
                                : section.stepsPendingCount === 0
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                            )}
                          >
                            {section.stepsNoCount > 0
                              ? `${section.stepsNoCount} Blocked`
                              : `Follow-Ups: ${section.stepsYesCount}/${section.stepsTotalCount} Yes`}
                          </span>
                        )}
                        {isSecCollapsed ? (
                          <ChevronDown className="h-4 w-4 text-slate-500 shrink-0" />
                        ) : (
                          <ChevronUp className="h-4 w-4 text-slate-500 shrink-0" />
                        )}
                      </div>
                    </button>

                    {/* Section Body: Interleaved orderedSlots */}
                    {!isSecCollapsed && (
                      <div className="p-3.5 sm:p-4 space-y-3.5">
                        {section.orderedSlots.map((slot) => {
                          if (slot.kind === 'bom_group' || slot.kind === 'custom_allocations') {
                            const displayList = actionNeededOnly
                              ? slot.allocations.filter((a) => a.status === 'pending')
                              : slot.allocations;
                            if (displayList.length === 0) return null;

                            return (
                              <BomAllocationList
                                key={
                                  slot.kind === 'bom_group'
                                    ? `bom-${slot.componentKey}`
                                    : 'bom-custom'
                                }
                                allocations={displayList}
                                allAllocations={allocations}
                                order={order}
                                items={items}
                                suppliers={suppliers}
                                today={today}
                                isDesktopLayout={isDesktopLayout}
                                displayIndexStart={slot.displayIndexStart}
                                canEditOrders={canEditOrders}
                                canAllocateStockBom={canAllocateStockBom}
                                canReverseAllocation={canReverseAllocation}
                                canAccessItems={canAccessView('items')}
                                isArchived={isArchived}
                                duplicatingAllocId={duplicatingAllocId}
                                onFieldChange={onAllocationFieldChange}
                                onDuplicateRow={onDuplicateAllocationRow}
                                onDeleteRow={onDeleteAllocationRow}
                                onInitiateReceive={onInitiateReceive}
                                onOpenCustomReceive={onOpenCustomReceive}
                                onRevertAllocation={onRevertAllocation}
                                onOpenNewSkuModal={onOpenNewSkuModal}
                                onViewChange={onViewChange}
                              />
                            );
                          }

                          if (slot.kind === 'follow_up_step') {
                            if (actionNeededOnly && slot.step.status === 'yes') return null;
                            return (
                              <FollowUpStepRow
                                key={slot.step.id}
                                step={slot.step}
                                isReadOnly={isFollowUpReadOnly}
                                onStatusChange={(stepId, nextStatus) =>
                                  onStepStatusChange(order.id, stepId, nextStatus)
                                }
                                onMessageSave={(stepId, nextMessage) =>
                                  onStepMessageSave(order.id, stepId, nextMessage)
                                }
                              />
                            );
                          }

                          return (
                            <BatchDetailsPanel
                              key="batch-details-slot"
                              order={order}
                              items={items}
                              isReadOnly={isOrderReadOnly}
                              onAddBatchDetail={onAddBatchDetail}
                              onUpdateBatchDetail={onUpdateBatchDetail}
                              onDeleteBatchDetail={onDeleteBatchDetail}
                            />
                          );
                        })}

                        {/* Add Custom Component Row (Section 6) */}
                        {section.id === 'raw_material_custom' && !isOrderReadOnly && (
                          <div className="pt-1 flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              placeholder="+ Add custom component name (e.g. Velvet Ribbon, Pump)..."
                              className="text-xs px-3 py-1.5 rounded-lg border border-slate-200 bg-white w-72 focus:border-indigo-500"
                              value={customRowName}
                              onChange={(e) => setCustomRowName(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void handleSubmitCustomRow();
                                }
                              }}
                            />
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => void handleSubmitCustomRow()}
                              disabled={!customRowName.trim()}
                            >
                              <Plus className="h-4 w-4" />
                              Add Component
                            </Button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
