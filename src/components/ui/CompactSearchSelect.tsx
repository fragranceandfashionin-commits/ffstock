import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Plus, Search, X } from 'lucide-react';
import { classNames } from '@/lib/utils';

export type SearchSelectOption = {
  value: string;
  label: string;
  sublabel?: string;
  group?: string;
  title?: string;
  searchText?: string;
};

export type CompactSearchSelectProps = {
  id?: string;
  options: SearchSelectOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  emptyOptionLabel?: string;
  searchPlaceholder?: string;
  onCreateNew?: {
    label: string;
    onClick: () => void;
  };
  disabled?: boolean;
  size?: 'xs' | 'sm' | 'md';
  ariaLabel?: string;
  className?: string;
  triggerClassName?: string;
  hasError?: boolean;
};

/**
 * Portal-backed searchable combobox that renders cleanly inside overflow-x-auto
 * tables and modals without clipping, while remaining compact on dense rows.
 */
export function CompactSearchSelect({
  id,
  options,
  value,
  onChange,
  placeholder = 'Select...',
  emptyOptionLabel,
  searchPlaceholder = 'Type to search...',
  onCreateNew,
  disabled = false,
  size = 'sm',
  ariaLabel,
  className = '',
  triggerClassName = '',
  hasError = false,
}: CompactSearchSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    width: number;
    openUpward: boolean;
  }>({ top: 0, left: 0, width: 260, openUpward: false });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value]
  );

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((opt) => {
      const haystack = `${opt.label} ${opt.sublabel ?? ''} ${opt.group ?? ''} ${opt.searchText ?? ''}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [options, query]);

  const groupedEntries = useMemo(() => {
    const groups: Array<{ group: string | null; items: Array<{ option: SearchSelectOption; flatIdx: number }> }> = [];
    const groupMap = new Map<string, number>();

    filteredOptions.forEach((option, flatIdx) => {
      const gKey = option.group ?? '';
      let gIdx = groupMap.get(gKey);
      if (gIdx === undefined) {
        gIdx = groups.length;
        groupMap.set(gKey, gIdx);
        groups.push({ group: option.group ?? null, items: [] });
      }
      groups[gIdx].items.push({ option, flatIdx });
    });

    return groups;
  }, [filteredOptions]);

  useEffect(() => {
    setHighlightedIdx(0);
  }, [query, isOpen]);

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const menuWidth = Math.min(Math.max(rect.width, 250), Math.max(window.innerWidth - 16, 250));
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUpward = spaceBelow < 260 && rect.top > 260;
    const clampedLeft = Math.max(8, Math.min(rect.left, window.innerWidth - menuWidth - 8));
    const nextTop = openUpward ? Math.max(8, rect.top - 4) : rect.bottom + 4;

    setCoords((prev) => {
      if (
        prev &&
        prev.top === nextTop &&
        prev.left === clampedLeft &&
        prev.width === menuWidth &&
        prev.openUpward === openUpward
      ) {
        return prev;
      }
      return {
        top: nextTop,
        left: clampedLeft,
        width: menuWidth,
        openUpward,
      };
    });
  };

  useEffect(() => {
    if (!isOpen) return;
    updatePosition();

    const raf = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });

    let scrollRaf: number | null = null;

    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setIsOpen(false);
    };

    const handleScrollOrResize = () => {
      if (scrollRaf !== null) return;
      scrollRaf = window.requestAnimationFrame(() => {
        scrollRaf = null;
        updatePosition();
      });
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);

    return () => {
      window.cancelAnimationFrame(raf);
      if (scrollRaf !== null) window.cancelAnimationFrame(scrollRaf);
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [isOpen]);

  const handleSelect = (nextValue: string) => {
    onChange(nextValue);
    setIsOpen(false);
    setQuery('');
    triggerRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
        e.preventDefault();
        if (!disabled) {
          setQuery('');
          setIsOpen(true);
        }
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setIsOpen(false);
      triggerRef.current?.focus();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filteredOptions.length === 0) return;
      setHighlightedIdx((prev) => (prev + 1) % filteredOptions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filteredOptions.length === 0) return;
      setHighlightedIdx((prev) => (prev - 1 < 0 ? filteredOptions.length - 1 : prev - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = filteredOptions[highlightedIdx];
      if (target) {
        handleSelect(target.value);
      }
    }
  };

  const sizeCls =
    size === 'xs'
      ? 'text-xs px-2 py-1.5 lg:px-1.5 lg:py-1 rounded min-h-[40px] lg:min-h-0'
      : size === 'md'
      ? 'text-sm px-3 py-2 rounded-xl min-h-[40px]'
      : 'text-xs px-2.5 py-1.5 rounded-lg min-h-[40px] lg:min-h-[34px]';

  const menuNode = isOpen ? (
    <div
      ref={menuRef}
      role="listbox"
      aria-label={ariaLabel || placeholder}
      style={{
        position: 'fixed',
        top: coords.top,
        left: coords.left,
        width: coords.width,
        transform: coords.openUpward ? 'translateY(-100%)' : undefined,
      }}
      className="z-[90] rounded-xl border border-slate-200 bg-white shadow-2xl p-2 flex flex-col gap-1.5 max-h-72 animate-dialog-in"
      onKeyDown={handleKeyDown}
    >
      <div className="relative flex items-center">
        <Search className="absolute left-2.5 h-3.5 w-3.5 text-slate-400 pointer-events-none" />
        <input
          ref={searchInputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={searchPlaceholder}
          aria-label={`Search ${ariaLabel || placeholder}`}
          className="w-full rounded-lg border border-slate-200 bg-slate-50/70 pl-8 pr-7 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none"
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              searchInputRef.current?.focus();
            }}
            className="absolute right-1.5 p-0.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
            aria-label="Clear search"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {onCreateNew && (
        <button
          type="button"
          onClick={() => {
            setIsOpen(false);
            setQuery('');
            onCreateNew.onClick();
          }}
          className="w-full text-left px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-xs font-bold flex items-center gap-1.5 transition cursor-pointer shrink-0"
        >
          <Plus className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{onCreateNew.label}</span>
        </button>
      )}

      <div className="overflow-y-auto flex-1 divide-y divide-slate-100/70 space-y-0.5 pr-0.5">
        {emptyOptionLabel && !query.trim() && (
          <button
            type="button"
            role="option"
            aria-selected={value === ''}
            onClick={() => handleSelect('')}
            className={classNames(
              'w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition cursor-pointer flex items-center justify-between gap-2',
              value === ''
                ? 'bg-slate-100 font-semibold text-slate-900'
                : 'text-slate-500 hover:bg-slate-50'
            )}
          >
            <span className="truncate">{emptyOptionLabel}</span>
            {value === '' && <Check className="h-3.5 w-3.5 text-slate-700 shrink-0" />}
          </button>
        )}

        {filteredOptions.length === 0 ? (
          <div className="py-5 px-2 text-center text-xs text-slate-400">
            No matching results
          </div>
        ) : (
          groupedEntries.map((grp) => (
            <div key={grp.group ?? '__default'} className="py-0.5">
              {grp.group && (
                <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  {grp.group}
                </div>
              )}
              {grp.items.map(({ option, flatIdx }) => {
                const isSelected = option.value === value;
                const isHighlighted = flatIdx === highlightedIdx;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    title={option.title || option.label}
                    onMouseEnter={() => setHighlightedIdx(flatIdx)}
                    onClick={() => handleSelect(option.value)}
                    className={classNames(
                      'w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition cursor-pointer flex items-center justify-between gap-2',
                      isSelected
                        ? 'bg-indigo-50 text-indigo-900 font-semibold'
                        : isHighlighted
                        ? 'bg-slate-100 text-slate-900'
                        : 'text-slate-700 hover:bg-slate-50'
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate">{option.label}</div>
                      {option.sublabel && (
                        <div className="text-[10px] text-slate-500 truncate">{option.sublabel}</div>
                      )}
                    </div>
                    {isSelected && <Check className="h-3.5 w-3.5 text-indigo-600 shrink-0" />}
                  </button>
                );
              })}
            </div>
          ))
        )}
      </div>
    </div>
  ) : null;

  return (
    <div className={classNames('relative min-w-0', className)} onKeyDown={handleKeyDown}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        title={selectedOption?.title || selectedOption?.label || placeholder}
        onClick={() => {
          if (disabled) return;
          setQuery('');
          setIsOpen((prev) => !prev);
        }}
        className={classNames(
          'w-full min-w-0 flex items-center justify-between gap-1.5 border bg-white text-left transition focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500',
          sizeCls,
          hasError
            ? 'border-amber-400 bg-amber-50/50 text-amber-950 font-semibold'
            : 'border-slate-200 text-slate-800',
          disabled
            ? 'bg-slate-50 text-slate-500 opacity-75 cursor-not-allowed'
            : 'cursor-pointer hover:border-slate-300',
          triggerClassName
        )}
      >
        <span className={classNames('truncate min-w-0 flex-1', !selectedOption && 'text-slate-400')}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown
          className={classNames(
            'h-3.5 w-3.5 text-slate-400 shrink-0 transition-transform',
            isOpen && 'rotate-180 text-indigo-600'
          )}
        />
      </button>
      {menuNode && typeof document !== 'undefined' ? createPortal(menuNode, document.body) : null}
    </div>
  );
}
