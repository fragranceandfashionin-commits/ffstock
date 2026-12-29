import { useState, useEffect, useRef } from 'react';
import {
  Search,
  Box,
  Tag,
  Truck,
  Boxes,
  X,
  CornerDownLeft,
  Activity,
  ClipboardList,
  Users,
} from 'lucide-react';
import {
  fetchGlobalSearchResults,
  fetchGlobalSearchSuggestions,
  type GlobalSearchResult,
  type GlobalSearchSuggestions,
  type SearchFilterCategory,
} from '@/lib/queries/search';
import { classNames } from '@/lib/utils';
import type { View } from '@/lib/types';
import type { NavigationContext } from '@/components/AppShell';
import { useAuth } from '@/lib/auth';

export type { GlobalSearchResult };

export type GlobalSearchModalProps = {
  isOpen: boolean;
  onClose: () => void;
  onNavigate: (view: View, context?: NavigationContext) => void;
};

type FilterCategory = SearchFilterCategory;

export function GlobalSearchModal({ isOpen, onClose, onNavigate }: GlobalSearchModalProps) {
  const { canAccessView } = useAuth();
  const [query, setQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<FilterCategory>('ALL');
  const [selectedIndex, setSelectedIndex] = useState(0);

  const [results, setResults] = useState<GlobalSearchResult[]>([]);
  const [suggestions, setSuggestions] = useState<GlobalSearchSuggestions>({
    orders: [],
    batches: [],
    clients: [],
  });
  const [loading, setLoading] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchEpochRef = useRef(0);

  const canAccessOrders = canAccessView('orders') || canAccessView('order-history');
  const canAccessClients = canAccessView('clients');
  const canAccessDashboard = canAccessView('dashboard');
  const canAccessItems = canAccessView('items');
  const canAccessOutward = canAccessView('outward');
  const canAccessSuppliers = canAccessView('suppliers');

  // Focus and load lightweight quick suggestions when modal opens (no full-table downloads)
  useEffect(() => {
    if (!isOpen) {
      setQuery('');
      setActiveCategory('ALL');
      setSelectedIndex(0);
      setResults([]);
      setLoading(false);
      return;
    }

    let isSubscribed = true;
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 50);

    void fetchGlobalSearchSuggestions({
      orders: canAccessOrders,
      dashboard: canAccessDashboard,
      clients: canAccessClients,
    })
      .then((next) => {
        if (isSubscribed) setSuggestions(next);
      })
      .catch(() => {
        // Non-blocking: quick suggestions are optional
      });

    return () => {
      isSubscribed = false;
      window.clearTimeout(focusTimer);
    };
  }, [isOpen, canAccessOrders, canAccessDashboard, canAccessClients]);

  // Debounced server-side search
  useEffect(() => {
    if (!isOpen) return;
    const trimmed = query.trim();
    if (!trimmed) {
      searchEpochRef.current += 1;
      setResults([]);
      setLoading(false);
      return;
    }

    const epoch = ++searchEpochRef.current;
    setLoading(true);

    const timer = window.setTimeout(() => {
      void fetchGlobalSearchResults(trimmed, activeCategory, {
        orders: canAccessOrders,
        clients: canAccessClients,
        dashboard: canAccessDashboard,
        items: canAccessItems,
        outward: canAccessOutward,
        suppliers: canAccessSuppliers,
      })
        .then((res) => {
          if (searchEpochRef.current !== epoch) return;
          setResults(res);
        })
        .catch(() => {
          if (searchEpochRef.current !== epoch) return;
          setResults([]);
        })
        .finally(() => {
          if (searchEpochRef.current !== epoch) return;
          setLoading(false);
        });
    }, 200);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    isOpen,
    query,
    activeCategory,
    canAccessOrders,
    canAccessClients,
    canAccessDashboard,
    canAccessItems,
    canAccessOutward,
    canAccessSuppliers,
  ]);

  // Keep selection within bounds
  useEffect(() => {
    setSelectedIndex(0);
  }, [query, activeCategory]);

  // Action Dispatcher
  const handleSelectResult = (item: GlobalSearchResult) => {
    if (item.type === 'order') {
      if (item.order.status === 'completed' && canAccessView('order-history')) {
        onNavigate('order-history', { orderId: item.order.id });
      } else if (canAccessView('orders')) {
        onNavigate('orders', { orderId: item.order.id });
      }
    } else if (item.type === 'client' && canAccessView('clients')) {
      onNavigate('clients', { clientId: item.client.id });
    } else if (item.type === 'batch' && canAccessView('dashboard')) {
      onNavigate('dashboard', { inspectBatch: item.batch, batchId: item.batch.id });
    } else if (item.type === 'item' && canAccessView('items')) {
      onNavigate('items', { itemId: item.item.id });
    } else if (item.type === 'dispatch' && canAccessView('dashboard')) {
      onNavigate('dashboard', { openChallan: item.dispatch, invoiceNo: item.dispatch.invoice_no });
    } else if (item.type === 'supplier' && canAccessView('suppliers')) {
      onNavigate('suppliers', { supplierId: item.supplier.id });
    } else if (item.type === 'movement' && canAccessView('outward')) {
      onNavigate('outward', { batchId: item.movement.batch_id, movementId: item.movement.id });
    }
  };

  // Keyboard navigation
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev < results.length - 1 ? prev + 1 : prev));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : 0));
    } else if (e.key === 'Enter' && results[selectedIndex]) {
      e.preventDefault();
      handleSelectResult(results[selectedIndex]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation();
      onClose();
    }
  };

  // Scroll active item into view
  useEffect(() => {
    if (listRef.current) {
      const activeEl = listRef.current.querySelector(`[data-index="${selectedIndex}"]`);
      if (activeEl) {
        activeEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
  }, [selectedIndex]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 sm:p-6 md:p-14 overflow-y-auto">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm transition-opacity animate-in fade-in duration-150"
        onClick={onClose}
      />

      {/* Modal Card */}
      <div
        className="relative w-full max-w-3xl overflow-hidden rounded-2xl bg-white shadow-2xl border border-slate-200/90 transition-all animate-in zoom-in-95 duration-150 flex flex-col max-h-[85vh]"
        onKeyDown={handleKeyDown}
      >
        {/* Search Header Bar */}
        <div className="flex items-center gap-3 border-b border-slate-200/80 px-4 py-3.5 bg-slate-50/60">
          <Search className="h-5 w-5 text-slate-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search orders (PO-), clients, batches, items, suppliers... (e.g. PO-2026, Oud, Amber)"
            className="w-full bg-transparent text-base font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-600 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          )}
          <kbd className="hidden sm:inline-flex items-center gap-1 rounded bg-slate-200/70 px-2 py-0.5 text-[11px] font-semibold text-slate-600 border border-slate-300">
            ESC
          </kbd>
        </div>

        {/* Category Filters Bar */}
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-slate-100 px-4 py-2 bg-white text-xs font-semibold text-slate-600 shrink-0 scrollbar-none">
          <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider mr-1">Filter:</span>
          {(
            [
              { id: 'ALL', label: 'All Results', visible: true },
              {
                id: 'order',
                label: '📋 Orders',
                visible: canAccessView('orders') || canAccessView('order-history'),
              },
              { id: 'client', label: '👥 Clients', visible: canAccessView('clients') },
              { id: 'batch', label: '📦 Batches', visible: canAccessView('dashboard') },
              { id: 'item', label: '🏷️ Catalog Items', visible: canAccessView('items') },
              { id: 'dispatch', label: '📄 Invoices / Dispatches', visible: canAccessView('dashboard') || canAccessView('outward') },
              { id: 'supplier', label: '🏢 Suppliers', visible: canAccessView('suppliers') },
              { id: 'movement', label: '⚡ Movements', visible: canAccessView('outward') },
            ] as const
          )
            .filter((c) => c.visible)
            .map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setActiveCategory(cat.id as FilterCategory)}
                className={classNames(
                  'rounded-lg px-2.5 py-1 transition cursor-pointer whitespace-nowrap',
                  activeCategory === cat.id
                    ? 'bg-slate-900 text-white font-bold shadow-xs'
                    : 'hover:bg-slate-100 text-slate-600',
                )}
              >
                {cat.label}
              </button>
            ))}
        </div>

        {/* Results Container */}
        <div ref={listRef} className="overflow-y-auto p-2 flex-1 divide-y divide-slate-100">
          {loading ? (
            <div className="p-10 text-center text-sm text-slate-400 flex items-center justify-center gap-2">
              <Activity className="h-4 w-4 animate-spin text-slate-500" />
              Loading factory ledger records...
            </div>
          ) : query.trim() === '' ? (
            <div className="p-8 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 border border-indigo-200 text-indigo-600 mb-3">
                <Search className="h-6 w-6" />
              </div>
              <p className="text-sm font-bold text-slate-800">Omni-Search Factory &amp; Production Portal</p>
              <p className="text-xs text-slate-500 max-w-md mx-auto mt-1">
                Type any order number (PO-), client name, batch code, component, supplier, or invoice to retrieve records instantly.
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-xs text-slate-500">
                <span className="font-medium">Quick suggestions:</span>
                {suggestions.orders.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => setQuery(o.order_no)}
                    className="rounded-md bg-slate-100 px-2 py-0.5 font-mono font-bold text-slate-700 hover:bg-slate-200 cursor-pointer border border-slate-200"
                  >
                    {o.order_no}
                  </button>
                ))}
                {suggestions.batches.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => setQuery(b.batch_no)}
                    className="rounded-md bg-slate-100 px-2 py-0.5 font-mono font-bold text-slate-700 hover:bg-slate-200 cursor-pointer border border-slate-200"
                  >
                    {b.batch_no}
                  </button>
                ))}
                {suggestions.clients.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setQuery(c.name)}
                    className="rounded-md bg-slate-100 px-2 py-0.5 font-semibold text-slate-700 hover:bg-slate-200 cursor-pointer border border-slate-200"
                  >
                    {c.name}
                  </button>
                ))}
              </div>
            </div>
          ) : results.length === 0 ? (
            <div className="p-10 text-center">
              <p className="text-sm font-bold text-slate-700">No records found for "{query}"</p>
              <p className="text-xs text-slate-400 mt-1">
                Try searching with partial terms, order numbers, SKU names, or changing your filter category.
              </p>
            </div>
          ) : (
            results.map((item, idx) => {
              const isSelected = idx === selectedIndex;
              return (
                <div
                  key={item.id}
                  data-index={idx}
                  onClick={() => handleSelectResult(item)}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  className={classNames(
                    'flex items-center justify-between p-3 rounded-xl cursor-pointer transition-all gap-3',
                    isSelected
                      ? 'bg-indigo-50/80 border border-indigo-300/80 shadow-xs'
                      : 'hover:bg-slate-50 border border-transparent',
                  )}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {/* Category Icon */}
                    <div
                      className={classNames(
                        'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl font-bold border',
                        item.type === 'order' && 'bg-indigo-100/80 border-indigo-300 text-indigo-800',
                        item.type === 'client' && 'bg-teal-100/80 border-teal-300 text-teal-800',
                        item.type === 'batch' && 'bg-amber-100/70 border-amber-300 text-amber-800',
                        item.type === 'item' && 'bg-blue-100/70 border-blue-300 text-blue-800',
                        item.type === 'dispatch' && 'bg-emerald-100/70 border-emerald-300 text-emerald-800',
                        item.type === 'supplier' && 'bg-purple-100/70 border-purple-300 text-purple-800',
                        item.type === 'movement' && 'bg-violet-100/70 border-violet-300 text-violet-800',
                      )}
                    >
                      {item.type === 'order' && <ClipboardList className="h-5 w-5" />}
                      {item.type === 'client' && <Users className="h-5 w-5" />}
                      {item.type === 'batch' && <Box className="h-5 w-5" />}
                      {item.type === 'item' && <Tag className="h-5 w-5" />}
                      {item.type === 'dispatch' && <Truck className="h-5 w-5" />}
                      {item.type === 'supplier' && <Boxes className="h-5 w-5" />}
                      {item.type === 'movement' && <Activity className="h-5 w-5" />}
                    </div>

                    {/* Text Details */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-slate-900 tracking-tight font-mono">
                          {item.title}
                        </span>
                        {item.tag && (
                          <span className="rounded-md bg-slate-200/70 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                            {item.tag}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-600 truncate mt-0.5 font-medium">{item.subtitle}</p>
                    </div>
                  </div>

                  {/* Metadata & Enter Prompt */}
                  <div className="flex items-center flex-wrap justify-end gap-2 sm:gap-3 shrink-0 text-right">
                    {item.meta && (
                      <span className="hidden sm:inline-block text-[11px] font-medium text-slate-400">
                        {item.meta}
                      </span>
                    )}
                    {item.type === 'order' &&
                      item.order.status === 'completed' &&
                      canAccessView('orders') && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onNavigate('orders', { orderId: item.order.id });
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100 transition cursor-pointer"
                          title="Open complete BOM & Follow-Up Dossier in Orders"
                        >
                          <ClipboardList className="h-3 w-3" />
                          <span>Open Dossier</span>
                        </button>
                      )}
                    <div
                      className={classNames(
                        'flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-bold transition',
                        isSelected
                          ? 'bg-indigo-600 text-white shadow-2xs'
                          : 'bg-slate-100 text-slate-500 opacity-80 sm:opacity-100',
                      )}
                    >
                      <span>Open</span>
                      <CornerDownLeft className="h-3 w-3" />
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer Navigation Bar */}
        <div className="flex items-center justify-between border-t border-slate-200/80 px-4 py-2.5 bg-slate-50 text-[11px] font-semibold text-slate-500 shrink-0">
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1">
              <kbd className="rounded bg-white px-1.5 py-0.5 font-bold shadow-2xs border border-slate-200">↑</kbd>
              <kbd className="rounded bg-white px-1.5 py-0.5 font-bold shadow-2xs border border-slate-200">↓</kbd>
              Navigate
            </span>
            <span className="flex items-center gap-1">
              <kbd className="rounded bg-white px-1.5 py-0.5 font-bold shadow-2xs border border-slate-200">↵</kbd>
              Inspect
            </span>
          </div>
          <div>
            Showing <strong className="text-slate-800">{results.length}</strong> matching records
          </div>
        </div>
      </div>
    </div>
  );
}
