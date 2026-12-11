import { useMemo } from 'react';
import { CompactSearchSelect, inputClass, type SearchSelectOption } from '@/components/ui';
import type { Supplier } from '@/lib/supabase';

const IN_HOUSE_LABEL = 'In-House / Internal';

/**
 * Builds grouped CompactSearchSelect options for Coloring / Coating vendors,
 * prioritizing suppliers tagged with Coating/Coloring categories.
 */
function buildColoringVendorOptions(suppliers: Supplier[]): SearchSelectOption[] {
  const recommended: Supplier[] = [];
  const others: Supplier[] = [];

  for (const s of suppliers) {
    const cats = s.categories_supplied ?? [];
    if (cats.some((c) => /coat|color/i.test(c))) {
      recommended.push(s);
    } else {
      others.push(s);
    }
  }

  const sortByName = (a: Supplier, b: Supplier) => a.name.localeCompare(b.name);
  recommended.sort(sortByName);
  others.sort(sortByName);

  const toOption = (s: Supplier, group: string): SearchSelectOption => ({
    value: s.id,
    label: s.name,
    sublabel: s.contact_person || s.phone || s.contact || s.specific_materials || undefined,
    group,
    searchText: `${(s.categories_supplied ?? []).join(' ')} ${s.specific_materials ?? ''}`.trim(),
  });

  return [
    ...recommended.map((s) => toOption(s, 'Recommended Coloring Vendors')),
    ...others.map((s) => toOption(s, 'All Suppliers / Vendors')),
  ];
}

export type ColoringVendorFieldProps = {
  suppliers: Supplier[];
  vendorId: string;
  vendorName: string;
  onChange: (nextVendorId: string, nextVendorName: string) => void;
  disabled?: boolean;
  required?: boolean;
  size?: 'xs' | 'sm' | 'md';
  idPrefix?: string;
  hasError?: boolean;
  compact?: boolean;
};

/**
 * Reusable Coloring Vendor / Job-Worker selector combining a portal-backed supplier
 * directory combobox, an "In-House / Internal" quick chip, and a custom name input
 * with an FK-consistency guard that clears stale supplier IDs on manual edits.
 */
export function ColoringVendorField({
  suppliers,
  vendorId,
  vendorName,
  onChange,
  disabled = false,
  required = false,
  size = 'sm',
  idPrefix = 'coloring-vendor',
  hasError = false,
  compact = false,
}: ColoringVendorFieldProps) {
  const options = useMemo(() => buildColoringVendorOptions(suppliers), [suppliers]);

  const handleSelectSupplier = (selectedId: string) => {
    if (!selectedId) {
      onChange('', '');
      return;
    }
    const found = suppliers.find((s) => s.id === selectedId);
    onChange(selectedId, found?.name ?? vendorName);
  };

  const handleCustomNameChange = (nextText: string) => {
    const matched = vendorId ? suppliers.find((s) => s.id === vendorId) : undefined;
    // Clear supplier FK whenever the typed name diverges from the selected supplier
    const nextId = matched && nextText === matched.name ? vendorId : '';
    onChange(nextId, nextText);
  };

  const isInHouse = !vendorId && vendorName.trim().toLowerCase() === IN_HOUSE_LABEL.toLowerCase();

  return (
    <div className={compact ? 'space-y-1.5' : 'space-y-2'}>
      <div className={compact ? 'grid grid-cols-1 sm:grid-cols-12 gap-1.5 items-center' : 'grid grid-cols-1 sm:grid-cols-2 gap-2'}>
        <div className={compact ? 'sm:col-span-6' : ''}>
          <CompactSearchSelect
            id={`${idPrefix}-select`}
            options={options}
            value={vendorId}
            onChange={handleSelectSupplier}
            placeholder="Select coloring vendor / job-worker…"
            emptyOptionLabel="Clear vendor selection"
            searchPlaceholder="Search vendors or coating suppliers…"
            disabled={disabled}
            size={size}
            hasError={hasError && !vendorId && !vendorName.trim()}
            ariaLabel="Coloring Vendor"
          />
        </div>
        <div className={compact ? 'sm:col-span-6 flex items-center gap-1.5' : 'flex items-center gap-1.5'}>
          <input
            id={`${idPrefix}-custom`}
            type="text"
            value={vendorName}
            onChange={(e) => handleCustomNameChange(e.target.value)}
            placeholder="Or custom / unlisted vendor name…"
            disabled={disabled}
            aria-label="Custom coloring vendor name"
            className={`${inputClass} ${compact ? 'text-[11px] py-1.5 px-2.5' : 'text-xs font-semibold'} ${
              required && !vendorId && !vendorName.trim() ? 'border-amber-300 bg-amber-50/30' : ''
            }`}
          />
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange('', IN_HOUSE_LABEL)}
            className={`shrink-0 rounded-lg border px-2 py-1.5 text-[10px] font-bold transition cursor-pointer whitespace-nowrap ${
              isInHouse
                ? 'bg-teal-600 text-white border-teal-600 shadow-2xs'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-teal-50 hover:border-teal-300'
            } disabled:opacity-50 disabled:cursor-not-allowed`}
            title="Use In-House / Internal coloring team"
          >
            🏭 In-House
          </button>
        </div>
      </div>
    </div>
  );
}
