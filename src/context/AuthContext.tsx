import React, { createContext, useContext, useMemo } from "react";
import { User as FirebaseUser } from "firebase/auth";

import { useAuth } from "../hooks/useAuth";
import { User } from "../types/models";

// Extended user type that includes Firebase user and our custom user data
interface ExtendedUser extends FirebaseUser {
  clinicId?: string;
  role?: string;
  isActive?: boolean;
  userData?: User;
}

interface AuthContextType {
  currentUser: ExtendedUser | null;
  userData: User | null;
  clinicId: string | null;
  isLoading: boolean;
  subscriptionValid: boolean | null;
  subscriptionLastChecked: number | null;
  permissionsReady: boolean;
  register: (email: string, password: string) => Promise<any>;
  login: (email: string, password: string) => Promise<any>;
  logout: () => Promise<void>;
  isClinicAdmin: () => boolean;
  isSystemOwner: () => boolean;
  hasPagePermission: (pageId: string) => Promise<boolean>;
  hasPagePermissionSync: (pageId: string) => boolean | null;
  hasPagePermissionByPath: (pagePath: string) => Promise<boolean>;
  preloadPermissions: () => Promise<void>;
  getAccessiblePages: () => Promise<any[]>;
  checkClinicSubscription: () => Promise<boolean>;
  updateProfileInfo: (data: {
    displayName?: string;
    phone?: string;
    photoURL?: string;
  }) => Promise<{ success: boolean }>;
  updateEmailInfo: (
    newEmail: string,
    currentPassword: string,
  ) => Promise<{ success: boolean; pendingVerification?: boolean }>;
}

// Create context with a default value
const AuthContext = createContext<AuthContextType | undefined>(undefined);

// Provider component that wraps your app and makes auth object available to any child component
export function AuthProvider({ children }: { children: React.ReactNode }) {
  const auth = useAuth();

  // Map the useAuth return values to match the AuthContextType interface.
  //
  // Memoized on `auth`, which useAuth() already memoizes (useAuth.ts:534) -
  // so this object's identity now only changes when auth state actually
  // changes. Before this it was rebuilt as a fresh literal on EVERY render
  // of the provider, which sits above the whole app: every one of the ~120
  // useAuthContext() consumers re-rendered on every navigation even when
  // nothing about the user/clinic/permissions had changed.
  const contextValue: AuthContextType = useMemo(
    () => ({
    currentUser: auth.currentUser,
    userData: auth.userData,
    clinicId: auth.clinicId,
    isLoading: auth.isLoading,
    subscriptionValid: (auth as any).subscriptionValid ?? null,
    subscriptionLastChecked: (auth as any).subscriptionLastChecked ?? null,
    permissionsReady: (auth as any).permissionsReady ?? false,
    register: auth.register,
    login: auth.login,
    logout: auth.logout,
    isClinicAdmin: auth.isClinicAdmin,
    isSystemOwner: auth.isSystemOwner,
    hasPagePermission: auth.hasPagePermission,
    hasPagePermissionSync: (auth as any).hasPagePermissionSync,
    hasPagePermissionByPath: auth.hasPagePermissionByPath,
    preloadPermissions: auth.preloadPermissions,
    getAccessiblePages: auth.getAccessiblePages,
    checkClinicSubscription: auth.checkClinicSubscription,
    updateProfileInfo: auth.updateProfileInfo,
    updateEmailInfo: (auth as any).updateEmailInfo,
    }),
    [auth],
  );

  return (
    <AuthContext.Provider value={contextValue}>{children}</AuthContext.Provider>
  );
}

// Custom hook to use the auth context
export function useAuthContext() {
  const context = useContext(AuthContext);

  if (context === undefined) {
    // Return a safe fallback context during Vite HMR module re-evaluations to avoid crashing the tree
    return {
      currentUser: null,
      userData: null,
      clinicId: null,
      isLoading: true,
      subscriptionValid: null,
      subscriptionLastChecked: null,
      permissionsReady: false,
      register: async () => {},
      login: async () => {},
      logout: async () => {},
      isClinicAdmin: () => false,
      isSystemOwner: () => false,
      hasPagePermission: async () => false,
      hasPagePermissionSync: () => null,
      hasPagePermissionByPath: async () => false,
      preloadPermissions: async () => {},
      getAccessiblePages: async () => [],
      checkClinicSubscription: async () => false,
      updateProfileInfo: async () => ({ success: false }),
      updateEmailInfo: async () => ({ success: false }),
    } as AuthContextType;
  }

  return context;
}
