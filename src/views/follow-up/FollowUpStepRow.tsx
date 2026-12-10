import { memo, useEffect, useRef, useState } from 'react';
import { CheckCircle2, XCircle, Clock, Save, Check } from 'lucide-react';
import { classNames, formatDate } from '@/lib/utils';
import type { FollowUpPartyType, FollowUpStatus, OrderFollowUpStep } from '@/lib/types/database';

export type FollowUpStepRowProps = {
  step: OrderFollowUpStep;
  orderId?: string;
  isReadOnly: boolean;
  compact?: boolean;
  onStatusChange: (stepId: string, nextStatus: FollowUpStatus, orderId?: string) => void;
  onMessageSave: (stepId: string, nextMessage: string, orderId?: string) => Promise<boolean>;
};

const PARTY_BADGES: Record<FollowUpPartyType, { label: string; cls: string }> = {
  client: {
    label: 'Party',
    cls: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  },
  vendor: {
    label: 'Vendor',
    cls: 'bg-orange-50 text-orange-700 border-orange-200',
  },
  internal: {
    label: 'Internal',
    cls: 'bg-slate-100 text-slate-700 border-slate-200',
  },
};

const STATUS_OPTIONS: Array<{
  value: FollowUpStatus;
  label: string;
  activeCls: string;
  inactiveCls: string;
  Icon: typeof CheckCircle2;
}> = [
  {
    value: 'yes',
    label: 'Yes',
    activeCls: 'bg-emerald-600 text-white border-emerald-600 shadow-sm',
    inactiveCls:
      'bg-white text-slate-600 border-slate-200 hover:border-emerald-300 hover:text-emerald-700',
    Icon: CheckCircle2,
  },
  {
    value: 'no',
    label: 'No',
    activeCls: 'bg-rose-600 text-white border-rose-600 shadow-sm',
    inactiveCls:
      'bg-white text-slate-600 border-slate-200 hover:border-rose-300 hover:text-rose-700',
    Icon: XCircle,
  },
  {
    value: 'pending',
    label: 'Pending',
    activeCls: 'bg-amber-600 text-white border-amber-600 shadow-sm',
    inactiveCls:
      'bg-white text-slate-600 border-slate-200 hover:border-amber-300 hover:text-amber-700',
    Icon: Clock,
  },
];

export const FollowUpStepRow = memo(function FollowUpStepRow({
  step,
  orderId,
  isReadOnly,
  compact = false,
  onStatusChange,
  onMessageSave,
}: FollowUpStepRowProps) {
  const savedMessage = step.custom_message ?? '';
  const [draftMessage, setDraftMessage] = useState(savedMessage);
  const [isFocused, setIsFocused] = useState(false);
  const [savingMessage, setSavingMessage] = useState(false);
  const [justSaved, setJustSaved] = useState(false);

  const isMountedRef = useRef(true);
  const lastSyncedSavedRef = useRef(savedMessage);
  const skipNextBlurSaveRef = useRef(false);
  const savedBadgeTimerRef = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const isDirty = draftMessage !== lastSyncedSavedRef.current;

  const latestDraftRef = useRef({
    draftMessage,
    savedMessage,
    stepId: step.id,
    orderId,
    isReadOnly,
    onMessageSave,
  });
  latestDraftRef.current = {
    draftMessage,
    savedMessage,
    stepId: step.id,
    orderId,
    isReadOnly,
    onMessageSave,
  };

  useEffect(() => {
    if (!isFocused && !isDirty && savedMessage !== lastSyncedSavedRef.current) {
      lastSyncedSavedRef.current = savedMessage;
      setDraftMessage(savedMessage);
    }
  }, [savedMessage, isFocused, isDirty]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (savedBadgeTimerRef.current !== null) {
        window.clearTimeout(savedBadgeTimerRef.current);
      }
      const cur = latestDraftRef.current;
      if (cur.isReadOnly) return;
      const trimmed = cur.draftMessage.trim();
      if (trimmed !== lastSyncedSavedRef.current && trimmed !== cur.savedMessage) {
        lastSyncedSavedRef.current = trimmed;
        if (cur.orderId !== undefined) {
          void cur.onMessageSave(cur.stepId, trimmed, cur.orderId);
        } else {
          void cur.onMessageSave(cur.stepId, trimmed);
        }
      }
    };
  }, []);

  const commitMessage = async () => {
    if (isReadOnly || savingMessage) return;

    const trimmed = draftMessage.trim();
    if (trimmed === lastSyncedSavedRef.current && trimmed === savedMessage) {
      if (draftMessage !== savedMessage) {
        setDraftMessage(savedMessage);
      }
      return;
    }

    const prevSynced = lastSyncedSavedRef.current;
    lastSyncedSavedRef.current = trimmed;
    setDraftMessage(trimmed);
    setSavingMessage(true);
    const ok =
      orderId !== undefined
        ? await onMessageSave(step.id, trimmed, orderId)
        : await onMessageSave(step.id, trimmed);
    if (!isMountedRef.current) return;
    setSavingMessage(false);

    if (ok) {
      setJustSaved(true);
      if (savedBadgeTimerRef.current !== null) {
        window.clearTimeout(savedBadgeTimerRef.current);
      }
      savedBadgeTimerRef.current = window.setTimeout(() => {
        if (isMountedRef.current) setJustSaved(false);
      }, 1800);
    } else {
      lastSyncedSavedRef.current = prevSynced;
    }
  };

  const handleStatusClick = (nextStatus: FollowUpStatus) => {
    if (isReadOnly || step.status === nextStatus) return;
    if (orderId !== undefined) {
      onStatusChange(step.id, nextStatus, orderId);
    } else {
      onStatusChange(step.id, nextStatus);
    }
  };

  const partyBadge = PARTY_BADGES[step.party_type] ?? PARTY_BADGES.internal;
  const hasAudit = Boolean(step.updated_by || step.updated_by_user_id);

  return (
    <div
      className={classNames(
        'grid grid-cols-1 gap-2 items-start rounded-xl border border-slate-200/80 bg-white shadow-sm min-w-0',
        compact
          ? 'sm:grid-cols-12 sm:items-center px-2.5 py-1.5 gap-1.5'
          : 'lg:grid-cols-12 lg:items-center px-2.5 sm:px-3 py-2'
      )}
    >
      {/* Step Number, Label & Counterparty */}
      <div
        className={classNames(
          'flex items-center justify-between gap-2 min-w-0',
          compact ? 'sm:col-span-4 sm:justify-start' : 'lg:col-span-4 lg:justify-start'
        )}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-slate-100 text-[10px] font-bold text-slate-700 border border-slate-200">
            {step.sort_order}
          </span>
          <span
            className={classNames(
              'font-semibold text-slate-800 leading-snug break-words',
              compact ? 'text-xs' : 'text-xs sm:text-sm'
            )}
          >
            {step.label}
          </span>
        </div>
        <span
          className={classNames(
            'inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-bold shrink-0',
            partyBadge.cls
          )}
        >
          {partyBadge.label}
        </span>
      </div>

      {/* 3-State Segmented Status Control */}
      <div
        role="radiogroup"
        aria-label={`${step.label} status`}
        className={classNames(
          'grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.4fr)] sm:grid-cols-3 gap-1 w-full min-w-0',
          compact
            ? 'sm:col-span-3 sm:grid-cols-[minmax(0,0.85fr)_minmax(0,0.85fr)_minmax(0,1.25fr)]'
            : 'lg:col-span-3 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,0.85fr)_minmax(0,1.3fr)]'
        )}
      >
        {STATUS_OPTIONS.map((opt) => {
          const isSelected = step.status === opt.value;
          const Icon = opt.Icon;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={isSelected}
              disabled={isReadOnly}
              onClick={() => handleStatusClick(opt.value)}
              className={classNames(
                'inline-flex items-center justify-center gap-1 rounded-lg border px-1 sm:px-1.5 font-bold transition min-w-0 focus:outline-none focus:ring-2 focus:ring-slate-900/20',
                compact
                  ? 'py-0.5 text-[11px] min-h-[32px] sm:min-h-[28px]'
                  : 'py-1 text-[11px] min-h-[40px] sm:min-h-[34px]',
                isSelected ? opt.activeCls : opt.inactiveCls,
                isReadOnly ? 'opacity-75 cursor-default' : 'cursor-pointer'
              )}
            >
              <Icon className="h-3 w-3 shrink-0" />
              <span className="truncate">{opt.label}</span>
            </button>
          );
        })}
      </div>

      {/* Inline Custom Message & Audit Meta */}
      <div className={classNames('space-y-1 w-full min-w-0', compact ? 'sm:col-span-5' : 'lg:col-span-5')}>
        <div className="relative flex items-center">
          <input
            ref={inputRef}
            type="text"
            maxLength={1000}
            disabled={isReadOnly || savingMessage}
            value={draftMessage}
            aria-label={`Custom message for ${step.label}`}
            placeholder={
              isReadOnly ? 'No custom message' : 'Add custom message / note…'
            }
            onFocus={() => setIsFocused(true)}
            onBlur={() => {
              setIsFocused(false);
              if (skipNextBlurSaveRef.current) {
                skipNextBlurSaveRef.current = false;
                return;
              }
              void commitMessage();
            }}
            onChange={(e) => {
              setJustSaved(false);
              setDraftMessage(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void commitMessage();
              } else if (e.key === 'Escape') {
                const wasDirty =
                  draftMessage !== lastSyncedSavedRef.current || draftMessage !== savedMessage;
                e.preventDefault();
                if (wasDirty) {
                  e.stopPropagation();
                }
                skipNextBlurSaveRef.current = true;
                lastSyncedSavedRef.current = savedMessage;
                latestDraftRef.current.draftMessage = savedMessage;
                setDraftMessage(savedMessage);
                inputRef.current?.blur();
              }
            }}
            className={classNames(
              'w-full rounded-xl border bg-white pl-2.5 text-xs text-slate-900 placeholder:text-slate-400 transition focus:outline-none focus:ring-2 focus:ring-slate-900/10',
              compact ? 'py-1 min-h-[32px] sm:min-h-[28px]' : 'py-1.5 min-h-[40px] sm:min-h-[34px]',
              !isReadOnly && isDirty ? 'pr-16' : 'pr-2.5',
              isReadOnly
                ? 'border-slate-200 bg-slate-50 text-slate-600 opacity-75 cursor-default'
                : isDirty
                  ? 'border-indigo-400 focus:border-indigo-600'
                  : 'border-slate-300 focus:border-slate-800'
            )}
          />

          {!isReadOnly && isDirty && (
            <button
              type="button"
              disabled={savingMessage}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void commitMessage()}
              className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2 py-1 text-[10px] font-bold text-white hover:bg-slate-800 transition cursor-pointer disabled:opacity-50"
            >
              <Save className="h-3 w-3" />
              <span>{savingMessage ? 'Saving…' : 'Save'}</span>
            </button>
          )}
        </div>

        {(hasAudit || draftMessage.length > 850 || justSaved || savingMessage) && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-[11px] text-slate-500">
            <div className="flex items-center gap-2 min-w-0">
              {hasAudit && (
                <span className="truncate">
                  Updated by <strong className="font-semibold text-slate-700">{step.updated_by || 'Operator'}</strong>{' '}
                  &bull; {formatDate(step.updated_at)}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0" aria-live="polite">
              {savingMessage && <span className="text-indigo-600 font-semibold">Saving…</span>}
              {!savingMessage && justSaved && (
                <span className="inline-flex items-center gap-0.5 text-emerald-700 font-semibold">
                  <Check className="h-3 w-3" /> Saved
                </span>
              )}
              {draftMessage.length > 850 && (
                <span
                  className={
                    draftMessage.length >= 980 ? 'text-rose-600 font-semibold' : 'text-slate-500'
                  }
                >
                  {draftMessage.length}/1000
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
