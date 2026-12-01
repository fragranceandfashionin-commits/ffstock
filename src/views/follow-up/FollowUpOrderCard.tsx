import {
  ChevronDown,
  ChevronUp,
  MessageCircle,
  Copy,
  Layers,
  Printer,
  AlertTriangle,
  Lock,
  CheckCircle2,
  Clock,
  XCircle,
  Calendar,
  Building2,
  Package,
} from 'lucide-react';
import { Button, Card } from '@/components/ui';
import { classNames, formatDate, normalizePhoneForWhatsApp } from '@/lib/utils';
import type { View } from '@/lib/types';
import type { NavigationContext } from '@/components/AppShell';
import type { FollowUpStatus, ProductionOrderWithFollowUp } from '@/lib/types/database';
import {
  buildWhatsAppFollowUpMessage,
  computeOrderFollowUpStats,
  groupStepsByPhase,
} from './followUpUtils';
import { FollowUpStepRow } from './FollowUpStepRow';

export type FollowUpOrderCardProps = {
  order: ProductionOrderWithFollowUp;
  isExpanded: boolean;
  canEdit: boolean;
  canAccessView: (view: View) => boolean;
  onToggleExpand: (orderId: string) => void;
  onStatusChange: (orderId: string, stepId: string, nextStatus: FollowUpStatus) => void;
  onMessageSave: (orderId: string, stepId: string, nextMessage: string) => Promise<boolean>;
  onCopySummary: (message: string) => void;
  onPrint: (order: ProductionOrderWithFollowUp) => void;
  onViewChange?: (view: View, context?: NavigationContext) => void;
};

const ORDER_STATUS_BADGE: Record<
  ProductionOrderWithFollowUp['status'],
  { label: string; cls: string }
> = {
  planning: { label: 'Planning', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  in_progress: { label: 'In Progress', cls: 'bg-indigo-50 text-indigo-800 border-indigo-200' },
  completed: { label: 'Completed (Read-Only)', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  cancelled: { label: 'Cancelled (Read-Only)', cls: 'bg-slate-100 text-slate-700 border-slate-300' },
};

export function FollowUpOrderCard({
  order,
  isExpanded,
  canEdit,
  canAccessView,
  onToggleExpand,
  onStatusChange,
  onMessageSave,
  onCopySummary,
  onPrint,
  onViewChange,
}: FollowUpOrderCardProps) {
  const steps = order.follow_up_steps ?? [];
  const stats = computeOrderFollowUpStats(steps);
  const phases = groupStepsByPhase(steps);
  const isArchived = order.status === 'completed' || order.status === 'cancelled';
  const isReadOnly = !canEdit || isArchived;

  const waPhone = normalizePhoneForWhatsApp(order.client?.phone);
  const summaryMessage = buildWhatsAppFollowUpMessage(order);
  const waHref = waPhone
    ? `https://wa.me/${waPhone}?text=${encodeURIComponent(summaryMessage)}`
    : undefined;

  const bomTargetView: View = order.status === 'completed' ? 'order-history' : 'orders';
  const showBomButton = Boolean(onViewChange && canAccessView(bomTargetView));
  const statusMeta = ORDER_STATUS_BADGE[order.status];

  return (
    <Card className="p-0 overflow-hidden">
      {/* Order Summary Header */}
      <div className="p-4 sm:p-5 bg-white flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <button
          type="button"
          aria-expanded={isExpanded}
          onClick={() => onToggleExpand(order.id)}
          className="flex-1 text-left flex items-start gap-3 min-w-0 cursor-pointer group focus:outline-none"
        >
          <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-600 group-hover:bg-slate-100">
            {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </span>

          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-sm font-black text-slate-900 bg-slate-100 border border-slate-200 px-2.5 py-0.5 rounded-lg">
                {order.order_no}
              </span>

              <span
                className={classNames(
                  'inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold',
                  statusMeta.cls
                )}
              >
                {statusMeta.label}
              </span>

              {/* Order Confirmed Pill */}
              <span
                className={classNames(
                  'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold',
                  stats.orderConfirmedStatus === 'yes'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : stats.orderConfirmedStatus === 'no'
                      ? 'bg-rose-50 text-rose-700 border-rose-200'
                      : 'bg-amber-50 text-amber-800 border-amber-200'
                )}
              >
                {stats.orderConfirmedStatus === 'yes' ? (
                  <CheckCircle2 className="h-3 w-3" />
                ) : stats.orderConfirmedStatus === 'no' ? (
                  <XCircle className="h-3 w-3" />
                ) : (
                  <Clock className="h-3 w-3" />
                )}
                Order Confirmed:{' '}
                {stats.orderConfirmedStatus === 'yes'
                  ? 'Yes'
                  : stats.orderConfirmedStatus === 'no'
                    ? 'No'
                    : 'Pending'}
              </span>

              {stats.noCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-rose-600 px-2.5 py-0.5 text-[11px] font-bold text-white">
                  <AlertTriangle className="h-3 w-3" />
                  {stats.noCount} Blocked
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1.5 font-bold text-slate-900">
                <Package className="h-3.5 w-3.5 text-slate-400" />
                {order.product_name}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Building2 className="h-3.5 w-3.5 text-slate-400" />
                {order.client?.name || 'Unknown Party'}
                {order.client?.company_name ? ` (${order.client.company_name})` : ''}
              </span>
              <span className="font-semibold text-slate-700">
                Qty: <span className="font-mono">{order.total_qty.toLocaleString()}</span>
              </span>
              {order.due_date && (
                <span className="inline-flex items-center gap-1 text-slate-600">
                  <Calendar className="h-3.5 w-3.5 text-slate-400" />
                  Due: {formatDate(order.due_date)}
                </span>
              )}
            </div>

            {Array.isArray(order.variants) && order.variants.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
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

        {/* Progress Bar & Card Actions */}
        <div className="flex flex-col sm:flex-row lg:flex-col items-stretch sm:items-center lg:items-end gap-3 shrink-0">
          <div className="w-full sm:w-48">
            <div className="flex items-center justify-between text-xs font-bold text-slate-700 mb-1">
              <span>Checklist Progress</span>
              <span className="font-mono">
                {stats.yesCount}/{stats.totalSteps} Yes ({stats.completionPct}%)
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden border border-slate-200/70">
              <div
                className={classNames(
                  'h-full transition-all duration-300',
                  stats.isFullyReady
                    ? 'bg-emerald-600'
                    : stats.isBlocked
                      ? 'bg-rose-500'
                      : 'bg-indigo-600'
                )}
                style={{ width: `${stats.completionPct}%` }}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {waHref ? (
              <a
                href={waHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-700 hover:bg-emerald-100 transition"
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
                disabled
                title="Client phone number is missing or invalid for WhatsApp"
              >
                <MessageCircle className="h-3.5 w-3.5" />
                <span>WhatsApp</span>
              </Button>
            )}

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onCopySummary(summaryMessage)}
              title="Copy follow-up summary to clipboard"
            >
              <Copy className="h-3.5 w-3.5" />
              <span>Copy</span>
            </Button>

            {showBomButton && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  if (order.status === 'completed') {
                    onViewChange?.('order-history', { clientId: order.client_id });
                  } else {
                    onViewChange?.('orders', { orderId: order.id });
                  }
                }}
                title={order.status === 'completed' ? 'Open Order History' : 'View BOM in Orders'}
              >
                <Layers className="h-3.5 w-3.5" />
                <span>View BOM</span>
              </Button>
            )}

            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => onPrint(order)}
              title="Print Follow-Up Sheet"
            >
              <Printer className="h-3.5 w-3.5" />
              <span>Print</span>
            </Button>
          </div>
        </div>
      </div>

      {/* Expanded 4-Phase Checklist */}
      {isExpanded && (
        <div className="border-t border-slate-200/80 bg-slate-50/70 p-4 sm:p-5 space-y-5">
          {!stats.isConfirmed && (
            <div
              className={classNames(
                'flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs font-semibold',
                stats.orderConfirmedStatus === 'no'
                  ? 'border-rose-200 bg-rose-50 text-rose-800'
                  : 'border-amber-200 bg-amber-50 text-amber-800'
              )}
            >
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>
                Order confirmation is currently{' '}
                <strong>{stats.orderConfirmedStatus === 'no' ? 'No' : 'Pending'}</strong> — confirm
                commercial specs with party. Downstream preparation steps remain editable on active orders.
              </span>
            </div>
          )}

          {isReadOnly && (
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-600">
              <Lock className="h-3.5 w-3.5 text-slate-500 shrink-0" />
              <span>
                {isArchived
                  ? `This order is ${order.status}. Follow-up steps are locked in read-only audit mode.`
                  : 'Read-only workstation mode — only Admin and Procurement Officer can update follow-up steps.'}
              </span>
            </div>
          )}

          {steps.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-600">
              No follow-up checklist steps are currently seeded for this order.
            </div>
          ) : (
            <div className="space-y-5">
              {phases.map((group) => (
                <div key={group.phase} className="space-y-2.5">
                  <div className="flex items-center justify-between px-1">
                    <h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Phase {group.phaseNumber}: {group.phase}
                    </h3>
                    <span className="text-[11px] font-semibold text-slate-500">
                      {group.steps.filter((s) => s.status === 'yes').length}/{group.steps.length} Yes
                    </span>
                  </div>
                  <div className="space-y-2">
                    {group.steps.map((step) => (
                      <FollowUpStepRow
                        key={step.id}
                        step={step}
                        isReadOnly={isReadOnly}
                        onStatusChange={(stepId, nextStatus) =>
                          onStatusChange(order.id, stepId, nextStatus)
                        }
                        onMessageSave={(stepId, nextMessage) =>
                          onMessageSave(order.id, stepId, nextMessage)
                        }
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
