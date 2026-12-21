// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BatchDetailsPanel } from '../BatchDetailsPanel';
import type { Item, OrderBatchDetail, UnifiedProductionOrder } from '@/lib/types/database';

const { toastMock, downloadBatchDetailsExcelMock } = vi.hoisted(() => ({
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
  downloadBatchDetailsExcelMock: vi.fn().mockResolvedValue('PO-2026-001_Batch_Details.xlsx'),
}));

vi.mock('@/components/Toast', () => ({
  useToast: () => toastMock,
}));

vi.mock('../orderExcelExports', async () => {
  const actual = await vi.importActual<typeof import('../orderExcelExports')>('../orderExcelExports');
  return {
    ...actual,
    downloadBatchDetailsExcel: downloadBatchDetailsExcelMock,
  };
});

const ITEMS: Item[] = [
  {
    id: 'frag-1',
    name: 'Royal Oud Oil',
    category: 'Fragrance',
    unit: 'ml',
    created_at: '2026-12-01T00:00:00Z',
  },
  {
    id: 'frag-2',
    name: 'White Ambergris',
    category: 'Fragrance',
    unit: 'ml',
    created_at: '2026-12-01T00:00:00Z',
  },
];

function makeOrder(batchDetails: OrderBatchDetail[] = []): UnifiedProductionOrder {
  return {
    id: 'ord-1',
    order_no: 'PO-2026-001',
    client_id: 'cli-1',
    product_name: 'Signature Collection',
    variants: ['30ml', '50ml'],
    total_qty: 1000,
    due_date: null,
    status: 'planning',
    notes: null,
    completed_at: null,
    created_at: '2026-12-01T00:00:00Z',
    client: {
      id: 'cli-1',
      name: 'Aurora Perfumes',
      company_name: 'Aurora',
      email: null,
      phone: null,
      preferences: null,
      status: 'active',
      created_at: '2026-12-01T00:00:00Z',
    },
    material_allocations: [],
    follow_up_steps: [],
    batch_details: batchDetails,
  };
}

describe('BatchDetailsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('adds a multi-variant fragrance draft with empty Variants Name (no party prefill) and submits on Save', async () => {
    const onAdd = vi.fn().mockResolvedValue(true);
    const onUpdate = vi.fn().mockResolvedValue(true);
    const onDelete = vi.fn().mockResolvedValue(true);

    render(
      <BatchDetailsPanel
        order={makeOrder()}
        items={ITEMS}
        isReadOnly={false}
        onAddBatchDetail={onAdd}
        onUpdateBatchDetail={onUpdate}
        onDeleteBatchDetail={onDelete}
      />
    );

    expect(screen.getByText(/No fragrance batch details recorded yet/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Add Fragrance/i }));

    // Variants Name must start empty and NOT prefill order.client.name
    const variantsNameInput = screen.getByLabelText(/Variants Name/i) as HTMLInputElement;
    expect(variantsNameInput.value).toBe('');

    const fragInput = screen.getByPlaceholderText(/Enter fragrance name/i);
    fireEvent.change(fragInput, { target: { value: 'Royal Oud Oil' } });

    const qty1 = screen.getByLabelText('Draft variant quantity 1');
    fireEvent.change(qty1, { target: { value: '400' } });

    // Add second variant via quick preset chip
    fireEvent.click(screen.getByRole('button', { name: '+ 50ml' }));
    const qty2 = screen.getByLabelText('Draft variant quantity 2');
    fireEvent.change(qty2, { target: { value: '600' } });

    expect(screen.getByText('Subtotal: 1,000')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Save Fragrance/i }));

    await waitFor(() => {
      expect(onAdd).toHaveBeenCalledWith('ord-1', {
        fragrance_name: 'Royal Oud Oil',
        party_name: null,
        variants: [
          { variant: '30ml', qty: 400 },
          { variant: '50ml', qty: 600 },
        ],
      });
    });
  });

  it('validates missing fragrance name, duplicate variant labels, and invalid quantities without calling API', () => {
    const onAdd = vi.fn().mockResolvedValue(true);

    render(
      <BatchDetailsPanel
        order={makeOrder()}
        items={ITEMS}
        isReadOnly={false}
        onAddBatchDetail={onAdd}
        onUpdateBatchDetail={vi.fn()}
        onDeleteBatchDetail={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Add Fragrance/i }));
    fireEvent.click(screen.getByRole('button', { name: /Save Fragrance/i }));
    expect(screen.getByText('Fragrance name is required.')).toBeInTheDocument();
    expect(onAdd).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText(/Enter fragrance name/i), { target: { value: 'Ambergris' } });
    fireEvent.change(screen.getByLabelText('Draft variant quantity 1'), { target: { value: '200' } });
    fireEvent.click(screen.getByRole('button', { name: /Add Variant/i }));
    fireEvent.change(screen.getByLabelText('Draft variant label 2'), { target: { value: '30ml' } });
    fireEvent.change(screen.getByLabelText('Draft variant quantity 2'), { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Fragrance/i }));

    expect(screen.getByText(/Duplicate variant "30ml"/i)).toBeInTheDocument();
    expect(onAdd).not.toHaveBeenCalled();
  });

  it('supports editing persisted rows on blur and deleting persisted rows', async () => {
    const existing: OrderBatchDetail = {
      id: 'bd-1',
      order_id: 'ord-1',
      sort_order: 1,
      fragrance_name: 'Royal Oud Oil',
      party_name: 'Aurora Perfumes',
      variants: [{ variant: '100ml', qty: 500 }],
      total_qty: 500,
      updated_by: 'Admin',
      updated_by_user_id: null,
      updated_at: '2026-12-01T12:00:00Z',
      created_at: '2026-12-01T10:00:00Z',
    };
    const onUpdate = vi.fn().mockResolvedValue(true);
    const onDelete = vi.fn().mockResolvedValue(true);

    render(
      <BatchDetailsPanel
        order={makeOrder([existing])}
        items={ITEMS}
        isReadOnly={false}
        onAddBatchDetail={vi.fn()}
        onUpdateBatchDetail={onUpdate}
        onDeleteBatchDetail={onDelete}
      />
    );

    expect(screen.getByText('1 fragrance')).toBeInTheDocument();
    expect(screen.getByText('500 / 1,000 units')).toBeInTheDocument();
    expect(screen.getByText('500 remaining')).toBeInTheDocument();

    const variantsNameInput = screen.getByLabelText('Variants name for Royal Oud Oil');
    fireEvent.change(variantsNameInput, { target: { value: 'Maison Luxe' } });
    fireEvent.blur(variantsNameInput);

    await waitFor(() => {
      expect(onUpdate).toHaveBeenCalledWith('ord-1', 'bd-1', { party_name: 'Maison Luxe' });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Remove fragrance Royal Oud Oil' }));
    await waitFor(() => {
      expect(onDelete).toHaveBeenCalledWith('ord-1', 'bd-1');
    });
  });

  it('does not flush dirty edits on unmount after deleting a persisted row', async () => {
    const existing: OrderBatchDetail = {
      id: 'bd-1',
      order_id: 'ord-1',
      sort_order: 1,
      fragrance_name: 'Royal Oud Oil',
      party_name: 'Aurora Perfumes',
      variants: [{ variant: '100ml', qty: 500 }],
      total_qty: 500,
      updated_by: 'Admin',
      updated_by_user_id: null,
      updated_at: '2026-12-01T12:00:00Z',
      created_at: '2026-12-01T10:00:00Z',
    };
    const onUpdate = vi.fn().mockResolvedValue(true);
    const onDelete = vi.fn().mockResolvedValue(true);

    const { unmount } = render(
      <BatchDetailsPanel
        order={makeOrder([existing])}
        items={ITEMS}
        isReadOnly={false}
        isDesktopLayout={true}
        onAddBatchDetail={vi.fn()}
        onUpdateBatchDetail={onUpdate}
        onDeleteBatchDetail={onDelete}
      />
    );

    const variantsNameInput = screen.getByLabelText('Variants name for Royal Oud Oil');
    fireEvent.change(variantsNameInput, { target: { value: 'Unsaved Edit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove fragrance Royal Oud Oil' }));

    await waitFor(() => {
      expect(onDelete).toHaveBeenCalledWith('ord-1', 'bd-1');
    });

    unmount();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('locks inputs and hides mutation controls in read-only mode', () => {
    const existing: OrderBatchDetail = {
      id: 'bd-1',
      order_id: 'ord-1',
      sort_order: 1,
      fragrance_name: 'Royal Oud Oil',
      party_name: 'Aurora Perfumes',
      variants: [{ variant: '100ml', qty: 1000 }],
      total_qty: 1000,
      updated_by: 'Admin',
      updated_by_user_id: null,
      updated_at: '2026-12-01T12:00:00Z',
      created_at: '2026-12-01T10:00:00Z',
    };

    render(
      <BatchDetailsPanel
        order={makeOrder([existing])}
        items={ITEMS}
        isReadOnly={true}
        isDesktopLayout={true}
        onAddBatchDetail={vi.fn()}
        onUpdateBatchDetail={vi.fn()}
        onDeleteBatchDetail={vi.fn()}
      />
    );

    expect(screen.queryByRole('button', { name: /Add Fragrance/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add Variant/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove fragrance/i })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Fragrance name #1')).toBeDisabled();
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('does not submit draft on plain Enter in Fragrance Name, submitting only on Save or Ctrl+Enter', async () => {
    const onAdd = vi.fn().mockResolvedValue(true);

    render(
      <BatchDetailsPanel
        order={makeOrder()}
        items={ITEMS}
        isReadOnly={false}
        onAddBatchDetail={onAdd}
        onUpdateBatchDetail={vi.fn()}
        onDeleteBatchDetail={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Add Fragrance/i }));
    const fragInput = screen.getByPlaceholderText(/Enter fragrance name/i);

    fireEvent.keyDown(fragInput, { key: 'Enter' });
    expect(screen.queryByText('Fragrance name is required.')).not.toBeInTheDocument();
    expect(onAdd).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByLabelText(/Variants Name/i));

    fireEvent.change(fragInput, { target: { value: 'Royal Oud Oil' } });
    fireEvent.change(screen.getByLabelText(/Variants Name/i), { target: { value: 'Amber Reserve' } });
    fireEvent.change(screen.getByLabelText('Draft variant quantity 1'), { target: { value: '300' } });
    fireEvent.keyDown(fragInput, { key: 'Enter', ctrlKey: true });

    await waitFor(() => {
      expect(onAdd).toHaveBeenCalledWith('ord-1', {
        fragrance_name: 'Royal Oud Oil',
        party_name: 'Amber Reserve',
        variants: [{ variant: '30ml', qty: 300 }],
      });
    });
  });

  it('renders persisted and draft entries as a horizontal table on desktop and falls back to cards on mobile', () => {
    const existing: OrderBatchDetail = {
      id: 'bd-1',
      order_id: 'ord-1',
      sort_order: 1,
      fragrance_name: 'Royal Oud Oil',
      party_name: 'Aurora Perfumes',
      variants: [{ variant: '100ml', qty: 500 }],
      total_qty: 500,
      updated_by: 'Admin',
      updated_by_user_id: null,
      updated_at: '2026-12-01T12:00:00Z',
      created_at: '2026-12-01T10:00:00Z',
    };

    const { rerender } = render(
      <BatchDetailsPanel
        order={makeOrder([existing])}
        items={ITEMS}
        isReadOnly={false}
        isDesktopLayout={true}
        onAddBatchDetail={vi.fn()}
        onUpdateBatchDetail={vi.fn()}
        onDeleteBatchDetail={vi.fn()}
      />
    );

    const table = screen.getByRole('table');
    expect(table).toBeInTheDocument();
    expect(table.className).toContain('min-w-[880px]');
    expect(screen.getByRole('columnheader', { name: '#' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Fragrance' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Variants Name' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Qty & Variants' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Subtotal' })).toBeInTheDocument();
    const actionsHeader = screen.getByRole('columnheader', { name: 'Actions' });
    expect(actionsHeader).toBeInTheDocument();
    expect(actionsHeader.className).toContain('w-[17%]');

    fireEvent.click(screen.getByRole('button', { name: /Add Fragrance/i }));
    const rows = screen.getAllByRole('row');
    // 1 header row + 1 persisted row + 1 draft row
    expect(rows.length).toBe(3);
    expect(screen.getByRole('button', { name: /Save Fragrance/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Discard new fragrance draft/i })).toBeInTheDocument();

    const emptyPartyRow: OrderBatchDetail = {
      ...existing,
      party_name: null,
    };

    rerender(
      <BatchDetailsPanel
        order={makeOrder([emptyPartyRow])}
        items={ITEMS}
        isReadOnly={false}
        isDesktopLayout={false}
        onAddBatchDetail={vi.fn()}
        onUpdateBatchDetail={vi.fn()}
        onDeleteBatchDetail={vi.fn()}
      />
    );

    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Fragrance name #1')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Enter fragrance name/i)).toBeInTheDocument();
    expect(screen.getAllByText('Variants Name')).toHaveLength(2);
    const mobileVariantsInputs = screen.getAllByLabelText('Variants Name', {
      selector: 'input',
    }) as HTMLInputElement[];
    expect(mobileVariantsInputs).toHaveLength(2);
    expect(mobileVariantsInputs.every((el) => el.value === '')).toBe(true);
  });

  it('renders Download Excel in read-only mode, disables when empty, and warns on unsaved or focused edits without mutating', async () => {
    const onAdd = vi.fn().mockResolvedValue(true);
    const onUpdate = vi.fn(() => new Promise<boolean>(() => {})); // keeps saving in-flight
    const onDelete = vi.fn().mockResolvedValue(true);

    const { rerender } = render(
      <BatchDetailsPanel
        order={makeOrder([])}
        items={ITEMS}
        isReadOnly={true}
        isDesktopLayout={true}
        onAddBatchDetail={onAdd}
        onUpdateBatchDetail={onUpdate}
        onDeleteBatchDetail={onDelete}
      />
    );

    const emptyDownloadBtn = screen.getByRole('button', {
      name: /Download Batch Details Excel for PO-2026-001/i,
    });
    expect(emptyDownloadBtn).toBeDisabled();

    // Untouched legacy row with variants: [] must NOT false-trigger unsaved warning
    const legacyRow: OrderBatchDetail = {
      id: 'bd-legacy',
      order_id: 'ord-1',
      sort_order: 1,
      fragrance_name: 'Legacy Rose',
      party_name: 'Aurora Perfumes',
      variants: [],
      total_qty: 400,
      updated_by: null,
      updated_by_user_id: null,
      updated_at: '2026-12-01T12:00:00Z',
      created_at: '2026-12-01T10:00:00Z',
    };

    rerender(
      <BatchDetailsPanel
        order={makeOrder([legacyRow])}
        items={ITEMS}
        isReadOnly={true}
        isDesktopLayout={true}
        onAddBatchDetail={onAdd}
        onUpdateBatchDetail={onUpdate}
        onDeleteBatchDetail={onDelete}
      />
    );

    const readOnlyDownloadBtn = screen.getByRole('button', {
      name: /Download Batch Details Excel for PO-2026-001/i,
    });
    expect(readOnlyDownloadBtn).toBeEnabled();
    fireEvent.click(readOnlyDownloadBtn);
    await waitFor(() => {
      expect(downloadBatchDetailsExcelMock).toHaveBeenCalledTimes(1);
    });
    expect(toastMock.warning).not.toHaveBeenCalled();

    // Switch to editable with persisted row + focused inline edit that blurs right before click
    const persisted: OrderBatchDetail = {
      ...legacyRow,
      id: 'bd-1',
      variants: [{ variant: '50ml', qty: 500 }],
      total_qty: 500,
    };
    rerender(
      <BatchDetailsPanel
        order={makeOrder([persisted])}
        items={ITEMS}
        isReadOnly={false}
        isDesktopLayout={true}
        onAddBatchDetail={onAdd}
        onUpdateBatchDetail={onUpdate}
        onDeleteBatchDetail={onDelete}
      />
    );

    const fragInput = screen.getByLabelText('Fragrance name #1');
    fireEvent.focus(fragInput);
    fireEvent.change(fragInput, { target: { value: 'Edited Oud' } });
    fireEvent.blur(fragInput);

    fireEvent.click(
      screen.getByRole('button', { name: /Download Batch Details Excel for PO-2026-001/i })
    );

    await waitFor(() => {
      expect(toastMock.warning).toHaveBeenCalledTimes(1);
      expect(downloadBatchDetailsExcelMock).toHaveBeenCalledTimes(2);
    });
    expect(onAdd).not.toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
  });
});
