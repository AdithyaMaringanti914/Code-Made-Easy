import { create } from 'zustand';
import { workspaceService, type WorkspaceSnapshot } from '@/workspace/workspaceService';
import { permissionSystem } from '@/permissions/system';

export type Role = 'developer' | 'tester' | 'deployer' | 'beginner';
export type Theme = 'light' | 'dark';

const resolveRole = (value?: string): Role => {
  if (value === 'developer' || value === 'tester' || value === 'deployer' || value === 'beginner') return value;
  return 'developer';
};

interface UserProfile {
  name: string;
  email: string;
  avatar: string;
}

interface AuthStatus {
  online: boolean;
  checking: boolean;
  lastCheckedAt: string | null;
  latencyMs: number | null;
  errorType: string | null;
  message: string | null;
}

interface AppState {
  isAuthenticated: boolean;
  isOffline: boolean;
  animationEnabled: boolean;
  workspaceActive: boolean;
  activeRole: Role;
  userProfile: UserProfile | null;
  theme: Theme;
  sidebarCollapsed: boolean;
  workspaceSnapshot: WorkspaceSnapshot;
  authStatus: AuthStatus;
  login: (email: string) => void;
  loginWithProvider: (provider: 'google' | 'github') => Promise<void>;
  loginWithCredentials: (payload: { email: string; password: string }) => Promise<void>;
  signUpWithCredentials: (payload: { email: string; password: string; name?: string }) => Promise<void>;
  initializeAuth: () => Promise<void>;
  logout: () => void;
  setOffline: (offline: boolean) => void;
  setAuthStatus: (status: AuthStatus) => void;
  toggleAnimation: () => void;
  setWorkspaceActive: (active: boolean) => void;
  setRole: (role: Role) => void;
  toggleSidebar: () => void;
  toggleTheme: () => void;
  setTheme: (theme: Theme) => void;
  setWorkspaceSnapshot: (snapshot: WorkspaceSnapshot) => void;
}

export const useAppStore = create<AppState>((set, get) => ({
  isAuthenticated: false,
  isOffline: typeof navigator !== 'undefined' ? !navigator.onLine : false,
  animationEnabled: true,
  workspaceActive: false,
  activeRole: 'developer',
  userProfile: null,
  theme: 'dark',
  sidebarCollapsed: false,
  workspaceSnapshot: workspaceService.getSnapshot(),
  authStatus: {
    online: false,
    checking: false,
    lastCheckedAt: null,
    latencyMs: null,
    errorType: null,
    message: null,
  },
  login: (email: string) =>
    set((state) => {
      const name = email.split('@')[0];
      permissionSystem.context.setIdentity(
        {
          actorId: email,
          actorType: 'user',
          assignedRole: state.activeRole,
          metadata: { email, name },
        },
        { source: 'ui' },
      );
      void window.ideAPI?.setPermissionContext?.({
        actorId: email,
        actorType: 'user',
        assignedRole: state.activeRole,
        metadata: { email, name },
        source: 'ui',
      });
      return {
        isAuthenticated: true,
        userProfile: {
          name,
          email,
          avatar: '',
        },
      };
    }),
  loginWithProvider: async (provider) => {
    try {
      const result = await window.ideAPI?.beginAuth?.(provider, get().activeRole);
      if (!result) throw new Error('Auth unavailable');
      const role = resolveRole(result.role ?? get().activeRole);
      permissionSystem.context.setIdentity(
        {
          actorId: result.email,
          actorType: 'user',
          assignedRole: role,
          metadata: { email: result.email, name: result.name, provider: result.provider },
        },
        { source: 'ui' },
      );
      await window.ideAPI?.setPermissionContext?.({
        actorId: result.email,
        actorType: 'user',
        assignedRole: role,
        metadata: { email: result.email, name: result.name, provider: result.provider },
        source: 'ui',
      });
      set({
        isAuthenticated: true,
        activeRole: role,
        userProfile: { name: result.name, email: result.email, avatar: result.avatar ?? '' },
        isOffline: false,
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'offline') set({ isOffline: true });
      throw error;
    }
  },
  loginWithCredentials: async (payload) => {
    try {
      const result = await window.ideAPI?.localLogin?.({ ...payload, role: get().activeRole });
      if (!result) throw new Error('Login unavailable');
      const role = resolveRole(result.role ?? get().activeRole);
      permissionSystem.context.setIdentity(
        {
          actorId: result.email,
          actorType: 'user',
          assignedRole: role,
          metadata: { email: result.email, name: result.name, provider: result.provider },
        },
        { source: 'ui' },
      );
      await window.ideAPI?.setPermissionContext?.({
        actorId: result.email,
        actorType: 'user',
        assignedRole: role,
        metadata: { email: result.email, name: result.name, provider: result.provider },
        source: 'ui',
      });
      set({
        isAuthenticated: true,
        activeRole: role,
        userProfile: { name: result.name, email: result.email, avatar: result.avatar ?? '' },
        isOffline: false,
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'offline') set({ isOffline: true });
      throw error;
    }
  },
  signUpWithCredentials: async (payload) => {
    try {
      const result = await window.ideAPI?.localSignup?.({ ...payload, role: get().activeRole });
      if (!result) throw new Error('Signup unavailable');
      const role = resolveRole(result.role ?? get().activeRole);
      permissionSystem.context.setIdentity(
        {
          actorId: result.email,
          actorType: 'user',
          assignedRole: role,
          metadata: { email: result.email, name: result.name, provider: result.provider },
        },
        { source: 'ui' },
      );
      await window.ideAPI?.setPermissionContext?.({
        actorId: result.email,
        actorType: 'user',
        assignedRole: role,
        metadata: { email: result.email, name: result.name, provider: result.provider },
        source: 'ui',
      });
      set({
        isAuthenticated: true,
        activeRole: role,
        userProfile: { name: result.name, email: result.email, avatar: result.avatar ?? '' },
        isOffline: false,
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'offline') set({ isOffline: true });
      throw error;
    }
  },
  initializeAuth: async () => {
    const current = await window.ideAPI?.getCurrentUser?.();
    if (!current) return;
    const role = resolveRole(current.role ?? get().activeRole);
    permissionSystem.context.setIdentity(
      {
        actorId: current.email,
        actorType: 'user',
        assignedRole: role,
        metadata: { email: current.email, name: current.name, provider: current.provider },
      },
      { source: 'ui' },
    );
    await window.ideAPI?.setPermissionContext?.({
      actorId: current.email,
      actorType: 'user',
      assignedRole: role,
      metadata: { email: current.email, name: current.name, provider: current.provider },
      source: 'ui',
    });
    set({
      isAuthenticated: true,
      activeRole: role,
      userProfile: { name: current.name, email: current.email, avatar: current.avatar ?? '' },
    });
  },
  logout: () =>
    set(() => {
      permissionSystem.context.clearIdentity();
      void window.ideAPI?.logoutAuth?.();
      void window.ideAPI?.clearPermissionContext?.();
      return {
        isAuthenticated: false,
        workspaceActive: false,
        userProfile: null,
      };
    }),
  setOffline: (offline: boolean) => set({ isOffline: offline }),
  setAuthStatus: (status: AuthStatus) => set({ authStatus: status }),
  toggleAnimation: () =>
    set((state) => ({ animationEnabled: !state.animationEnabled })),
  setWorkspaceActive: (active: boolean) => set({ workspaceActive: active }),
  setRole: (role: Role) => {
    permissionSystem.context.setAssignedRole(role);
    void window.ideAPI?.setPermissionContext?.({
      actorId: permissionSystem.context.getContext()?.identity.actorId ?? 'anonymous',
      actorType: permissionSystem.context.getContext()?.identity.actorType ?? 'anonymous',
      assignedRole: role,
      metadata: permissionSystem.context.getContext()?.identity.metadata,
      source: permissionSystem.context.getContext()?.source ?? 'ui',
      executionChainId: permissionSystem.context.getContext()?.executionChainId,
      contextIdentifier: permissionSystem.context.getContext()?.contextIdentifier,
    });
    set({ activeRole: role });
  },
  toggleSidebar: () =>
    set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
  toggleTheme: () =>
    set((state) => ({ theme: state.theme === 'dark' ? 'light' : 'dark' })),
  setTheme: (theme: Theme) => set({ theme }),
  setWorkspaceSnapshot: (snapshot: WorkspaceSnapshot) => set({ workspaceSnapshot: snapshot }),
}));

workspaceService.subscribe((snapshot) => {
  useAppStore.setState({ workspaceSnapshot: snapshot });
});
