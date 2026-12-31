import { createContext, useContext } from 'react';
import type { User, Session } from '@supabase/supabase-js';
import type { UserRole, UserProfile, AuthAction, ROLE_DEFINITIONS } from '@/lib/supabase';
import type { View } from '@/lib/types';

export type AuthContextType = {
  user: User | null;
  session: Session | null;
  profile: UserProfile | null;
  role: UserRole;
  roleDefinition: typeof ROLE_DEFINITIONS[UserRole];
  operatorName: string;
  loading: boolean;
  isAuthenticated: boolean;
  isDevMode: boolean;
  canForceDelete: boolean;
  error: string | null;
  signIn: (email: string, password?: string) => Promise<void>;
  signOut: () => Promise<void>;
  switchRole: (role: UserRole) => void;
  canAccessView: (view: View) => boolean;
  canTransitionStage: (fromSeq: number, toSeq: number) => boolean;
  canPerform: (action: AuthAction) => boolean;
};

export const AuthContext = createContext<AuthContextType | null>(null);

export function useAuth(): AuthContextType {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}

