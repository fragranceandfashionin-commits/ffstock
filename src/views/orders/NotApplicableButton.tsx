import { useEffect, useRef, useState } from 'react';
import { Ban } from 'lucide-react';
import { classNames } from '@/lib/utils';

export type NotApplicableButtonProps = {
  componentName: string;
  onTrigger: () => Promise<boolean> | void;
  size?: 'xs' | 'sm' | 'touch';
  className?: string;
};

/**
 * Shared action button for marking a BOM component line Not Applicable,
 * guarding against double-clicks across desktop and mobile surfaces.
 */
export function NotApplicableButton({
  componentName,
  onTrigger,
  size = 'xs',
  className,
}: NotApplicableButtonProps) {
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleClick = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onTrigger();
    } finally {
      if (mountedRef.current) {
        setBusy(false);
      }
    }
  };

  const isCompact = size === 'xs';
  const sizeClass =
    size === 'touch'
      ? 'px-2.5 py-1.5 rounded-lg text-[11px] min-h-[40px]'
      : size === 'sm'
      ? 'px-2 py-1 lg:py-0.5 rounded-md text-[10px] min-h-[40px] sm:min-h-[30px]'
      : 'px-2 py-1 rounded-md text-[10px] min-h-[28px]';

  const visibleLabel = busy ? (isCompact ? '…' : 'Updating…') : isCompact ? 'N/A' : 'Not Applicable';

  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void handleClick()}
      className={classNames(
        'inline-flex items-center gap-1 border border-slate-200 bg-slate-50 font-semibold text-slate-600 hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 transition whitespace-nowrap',
        sizeClass,
        busy ? 'opacity-50 cursor-wait' : 'cursor-pointer',
        className
      )}
      title={`Mark ${componentName} as Not Applicable for this order`}
      aria-label={`Mark ${componentName} as Not Applicable`}
    >
      <Ban className="h-3 w-3 shrink-0" />
      <span>{visibleLabel}</span>
    </button>
  );
}
