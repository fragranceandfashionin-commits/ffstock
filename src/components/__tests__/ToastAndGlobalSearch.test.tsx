// @vitest-environment jsdom
import { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ToastProvider, useToast } from '../Toast';
import { GlobalSearchModal } from '../GlobalSearchModal';

const {
  suggestionsMock,
  resultsMock,
  legacyFetchMock,
} = vi.hoisted(() => ({
  suggestionsMock: vi.fn(),
  resultsMock: vi.fn(),
  legacyFetchMock: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    canAccessView: () => true,
  }),
}));

vi.mock('@/lib/queries/search', () => ({
  fetchGlobalSearchSuggestions: (...args: unknown[]) => suggestionsMock(...args),
  fetchGlobalSearchResults: (...args: unknown[]) => resultsMock(...args),
}));

vi.mock('@/lib/queries', () => ({
  fetchBatches: (...args: unknown[]) => legacyFetchMock('batches', ...args),
  fetchItems: (...args: unknown[]) => legacyFetchMock('items', ...args),
  fetchSuppliers: (...args: unknown[]) => legacyFetchMock('suppliers', ...args),
  fetchDispatches: (...args: unknown[]) => legacyFetchMock('dispatches', ...args),
  fetchMovements: (...args: unknown[]) => legacyFetchMock('movements', ...args),
  fetchProductionOrders: (...args: unknown[]) => legacyFetchMock('orders', ...args),
  fetchClients: (...args: unknown[]) => legacyFetchMock('clients', ...args),
}));

describe('ToastProvider stability', () => {
  it('keeps useToast context value referentially stable across toast triggers and dismissals', () => {
    const contextRefs: Array<ReturnType<typeof useToast>> = [];

    function Harness() {
      const toast = useToast();
      useEffect(() => {
        contextRefs.push(toast);
      });
      return (
        <div>
          <button type="button" onClick={() => toast.success('Saved batch!')}>
            Trigger Toast
          </button>
        </div>
      );
    }

    render(
      <ToastProvider>
        <Harness />
      </ToastProvider>
    );

    expect(contextRefs).toHaveLength(1);
    const initialRef = contextRefs[0];

    fireEvent.click(screen.getByText('Trigger Toast'));
    expect(screen.getByText('Saved batch!')).toBeTruthy();
    expect(contextRefs[contextRefs.length - 1]).toBe(initialRef);

    fireEvent.click(screen.getByLabelText('Close notification'));
    expect(screen.queryByText('Saved batch!')).toBeNull();
    expect(contextRefs[contextRefs.length - 1]).toBe(initialRef);
  });
});

describe('GlobalSearchModal server-side bounded search', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    suggestionsMock.mockResolvedValue({
      orders: [{ id: 'ord-1', order_no: 'PO-2026-009' }],
      batches: [{ id: 'bat-1', batch_no: 'BAT-2026-011' }],
      clients: [{ id: 'cli-1', name: 'Aurora' }],
    });
    resultsMock.mockResolvedValue([]);
  });

  it('loads bounded quick suggestions without triggering full-table fetches on open', async () => {
    render(
      <GlobalSearchModal
        isOpen={true}
        onClose={vi.fn()}
        onNavigate={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('PO-2026-009')).toBeTruthy();
    });

    expect(suggestionsMock).toHaveBeenCalledTimes(1);
    expect(legacyFetchMock).not.toHaveBeenCalled();
  });

  it('debounces query and navigates when selecting a server-returned result', async () => {
    const onClose = vi.fn();
    const onNavigate = vi.fn();
    resultsMock.mockResolvedValue([
      {
        type: 'client',
        id: 'client-cli-1',
        title: 'Aurora',
        subtitle: 'Client Profile',
        tag: 'Active Client',
        client: {
          id: 'cli-1',
          name: 'Aurora',
          company_name: null,
          email: null,
          phone: null,
          preferences: null,
          status: 'active',
          created_at: '2026-12-01T00:00:00Z',
        },
      },
    ]);

    render(
      <GlobalSearchModal
        isOpen={true}
        onClose={onClose}
        onNavigate={onNavigate}
      />
    );

    const input = screen.getByPlaceholderText(/Search orders/i);
    fireEvent.change(input, { target: { value: 'Aur' } });

    await waitFor(() => {
      expect(resultsMock).toHaveBeenCalledWith(
        'Aur',
        'ALL',
        expect.objectContaining({ orders: true, clients: true })
      );
    });

    const row = await screen.findByText('Aurora', { selector: 'span' });
    fireEvent.click(row);

    expect(onNavigate).toHaveBeenCalledWith('clients', { clientId: 'cli-1' });

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
