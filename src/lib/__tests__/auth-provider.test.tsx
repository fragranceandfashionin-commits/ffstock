// @vitest-environment jsdom
import { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { AuthProvider, useAuth } from '../auth';

type AuthStateCallback = (
  event: string,
  session: {
    user: { id: string; email?: string; user_metadata?: Record<string, unknown> };
  } | null
) => void;

const {
  getSessionMock,
  onAuthStateChangeMock,
  signOutMock,
  maybeSingleMock,
} = vi.hoisted(() => ({
  getSessionMock: vi.fn(),
  onAuthStateChangeMock: vi.fn(),
  signOutMock: vi.fn(),
  maybeSingleMock: vi.fn(),
}));

vi.mock('../supabase', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase')>();
  return {
    ...actual,
    supabase: {
      auth: {
        getSession: (...args: unknown[]) => getSessionMock(...args),
        onAuthStateChange: (...args: unknown[]) => onAuthStateChangeMock(...args),
        signOut: (...args: unknown[]) => signOutMock(...args),
        signInWithPassword: vi.fn(),
      },
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn(() => ({
            maybeSingle: (...args: unknown[]) => maybeSingleMock(...args),
          })),
        })),
        upsert: vi.fn(async () => ({ error: null })),
      })),
    },
  };
});

describe('AuthProvider concurrency & session resilience', () => {
  let capturedAuthCallback: AuthStateCallback | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    capturedAuthCallback = null;
    localStorage.clear();
    onAuthStateChangeMock.mockImplementation((cb: AuthStateCallback) => {
      capturedAuthCallback = cb;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });
    signOutMock.mockResolvedValue({ error: null });
  });

  it('retries once on transient profile error and skips redundant TOKEN_REFRESHED lookups while keeping permission callbacks stable', async () => {
    const adminUser = { id: 'user-admin-1', email: 'boss@factory.com', user_metadata: {} };
    getSessionMock.mockResolvedValue({ data: { session: { user: adminUser } } });

    maybeSingleMock
      .mockResolvedValueOnce({ data: null, error: { message: 'Temporary blip', code: '503' } })
      .mockResolvedValueOnce({
        data: {
          id: 'user-admin-1',
          email: 'boss@factory.com',
          display_name: 'Factory Boss',
          role: 'admin',
          is_active: true,
          created_at: '2026-12-01T00:00:00Z',
        },
        error: null,
      });

    const fnHistory: Array<{
      canAccessView: unknown;
      canPerform: unknown;
      canTransitionStage: unknown;
      role: string;
    }> = [];

    function Harness() {
      const auth = useAuth();
      useEffect(() => {
        fnHistory.push({
          canAccessView: auth.canAccessView,
          canPerform: auth.canPerform,
          canTransitionStage: auth.canTransitionStage,
          role: auth.role,
        });
      });
      return (
        <div>
          <span data-testid="role">{auth.role}</span>
          <span data-testid="loading">{String(auth.loading)}</span>
          <button type="button" onClick={() => void auth.signOut()}>
            Sign Out
          </button>
        </div>
      );
    }

    render(
      <AuthProvider>
        <Harness />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('role').textContent).toBe('admin');
      expect(screen.getByTestId('loading').textContent).toBe('false');
    });

    // Retry happened once (2 calls total), NOT treated as missing profile
    expect(maybeSingleMock).toHaveBeenCalledTimes(2);

    const settledSnapshot = fnHistory[fnHistory.length - 1];

    // Simulate background TOKEN_REFRESHED for same user: must NOT re-query user_profiles or reset role
    await act(async () => {
      capturedAuthCallback?.('TOKEN_REFRESHED', { user: adminUser });
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(maybeSingleMock).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('role').textContent).toBe('admin');

    const latestSnapshot = fnHistory[fnHistory.length - 1];
    expect(latestSnapshot.canAccessView).toBe(settledSnapshot.canAccessView);
    expect(latestSnapshot.canPerform).toBe(settledSnapshot.canPerform);
    expect(latestSnapshot.canTransitionStage).toBe(settledSnapshot.canTransitionStage);
  });

  it('retains already-loaded non-viewer profile when a later USER_UPDATED refresh fails transiently', async () => {
    const managerUser = { id: 'user-mgr-1', email: 'vendor@factory.com', user_metadata: {} };
    getSessionMock.mockResolvedValue({ data: { session: { user: managerUser } } });

    maybeSingleMock
      .mockResolvedValueOnce({
        data: {
          id: 'user-mgr-1',
          email: 'vendor@factory.com',
          display_name: 'Vendor Lead',
          role: 'vendor_manager',
          is_active: true,
          created_at: '2026-12-01T00:00:00Z',
        },
        error: null,
      })
      .mockResolvedValue({ data: null, error: { message: 'Network outage', code: 'NETWORK' } });

    function RoleViewer() {
      const { role, loading } = useAuth();
      return (
        <div>
          <span data-testid="role">{role}</span>
          <span data-testid="loading">{String(loading)}</span>
        </div>
      );
    }

    render(
      <AuthProvider>
        <RoleViewer />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('role').textContent).toBe('vendor_manager');
      expect(screen.getByTestId('loading').textContent).toBe('false');
    });

    // Trigger deferred USER_UPDATED fetch whose query fails twice
    await act(async () => {
      capturedAuthCallback?.('USER_UPDATED', { user: managerUser });
      await new Promise((r) => setTimeout(r, 450));
    });

    // Operator is NEVER demoted to viewer on transient refresh failure
    expect(screen.getByTestId('role').textContent).toBe('vendor_manager');
  });
});
