import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { CloudApiError, getCapabilities, signIn, signOut } from '../xiangqi/cloudApi';
import { toAccountProfile, type AccountInfo, type AccountProfile } from '../xiangqi/account.types';
import { setRecordLibraryScope } from '../xiangqi/recordLibrary';
import { AdminError, adminRequest, type Admin } from './api';

// A role controls navigation only. Every management request still needs its own
// short-lived bearer. Neither the bearer nor the password goes into persistent storage.
type Access = { username: string; admin: Admin | null };

async function authenticate(username: string, password: string) {
  const admin = await adminRequest<Admin>('session', { body: { username, password } });
  if (
    !admin.authenticated ||
    admin.username !== username ||
    !admin.accessToken ||
    !admin.scope ||
    !Number.isFinite(Date.parse(admin.expiresAt)) ||
    Date.parse(admin.expiresAt) <= Date.now()
  )
    throw new AdminError(503, '无法验证管理员身份，请重新登录');
  return admin;
}

function revoke(admin: Admin) {
  void adminRequest('session', { admin, method: 'DELETE' }).catch(() => {});
}

async function startGameSession(username: string, password: string) {
  try {
    await signIn(username, password);
    return true;
  } catch (e) {
    // The initial admin password grants access to password rotation only.
    if (e instanceof CloudApiError && e.status === 401 && e.code === 'ADMIN_PASSWORD_REQUIRED') return false;
    throw e;
  }
}

function useAppSession() {
  const [access, setAccess] = useState<Access | null>(null);
  const [restoring, setRestoring] = useState(true);
  const current = useRef<Access | null>(null);
  const signingIn = useRef(false);
  const generation = useRef(0);
  const pending = useRef<Promise<AccountProfile | null> | null>(null);
  const replace = useCallback((next: Access | null) => {
    const previous = current.current;
    ++generation.current;
    pending.current = null;
    current.current = next;
    setAccess(next);
    if (previous?.admin && previous.admin !== next?.admin) revoke(previous.admin);
  }, []);

  const refresh = useCallback(() => {
    if (signingIn.current || current.current?.admin?.mustChangePassword) return Promise.resolve(null);
    if (pending.current) return pending.current;
    const version = generation.current;
    const request = getCapabilities()
      .then((caps) => {
        if (version !== generation.current) return null;
        if (!caps.enabled) throw new Error('云端服务暂不可用');
        const account = caps.authenticated ? caps.account : undefined;
        const username = account?.isAdmin === true ? account.username : undefined;
        if (current.current?.username !== username) replace(username ? { username, admin: null } : null);
        setRecordLibraryScope(caps.authenticated ? (caps.scope ?? null) : null);
        return account ? toAccountProfile(account) : null;
      })
      .finally(() => {
        if (pending.current === request) pending.current = null;
      });
    pending.current = request;
    return request;
  }, [replace]);

  const forget = useCallback(() => {
    replace(null);
    setRecordLibraryScope(null);
  }, [replace]);

  const logout = useCallback(async () => {
    // Initial password rotation is a restricted admin session without a game cookie.
    if (!current.current?.admin?.mustChangePassword) await signOut();
    forget();
  }, [forget]);

  const login = useCallback(
    async (username: string, password: string) => {
      if (signingIn.current) throw new Error('正在登录，请稍候');
      signingIn.current = true;
      replace(null);
      const version = generation.current;
      let signedIn = false;
      try {
        signedIn = await startGameSession(username, password);
        if (signedIn) {
          const caps = await getCapabilities();
          if (!caps.authenticated || caps.account?.username !== username || version !== generation.current)
            throw new Error('无法确认登录状态，请重新登录');
          setRecordLibraryScope(caps.scope ?? null);
          if (caps.account.isAdmin !== true) return false;
        }
        const admin = await authenticate(username, password);
        const needsRotation = !signedIn;
        if (version !== generation.current || admin.mustChangePassword !== needsRotation) {
          revoke(admin);
          throw new Error('登录状态已变更，请重新登录');
        }
        replace({ username, admin });
        return true;
      } catch (e) {
        // Don't leave a new player session behind after an incomplete admin login.
        if (signedIn && version === generation.current) {
          setRecordLibraryScope(null);
          await signOut().catch(() => {});
        }
        throw e;
      } finally {
        signingIn.current = false;
      }
    },
    [replace],
  );

  const unlock = useCallback(
    async (password: string) => {
      const owner = current.current;
      if (!owner || owner.admin) return;
      const admin = await authenticate(owner.username, password);
      if (current.current !== owner) return revoke(admin);
      replace({ username: owner.username, admin });
    },
    [replace],
  );

  const expire = useCallback(
    (admin: Admin) => {
      if (current.current?.admin !== admin) return;
      replace(admin.mustChangePassword ? null : { username: admin.username, admin: null });
      void refresh().catch(() => {});
    },
    [refresh, replace],
  );

  const dispose = useCallback(() => {
    ++generation.current;
    pending.current = null;
    if (current.current?.admin) revoke(current.current.admin);
  }, []);

  useEffect(() => {
    let active = true;
    let background = AppState.currentState === 'background';
    void refresh()
      .catch(() => {})
      .finally(() => {
        if (active) setRestoring(false);
      });
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background') background = true;
      if (state === 'active' && background) {
        background = false;
        void refresh().catch(() => {});
      }
    });
    return () => {
      active = false;
      subscription.remove();
      dispose();
    };
  }, [refresh, dispose]);

  useEffect(() => {
    const admin = access?.admin;
    if (!admin) return;
    const delay = Math.max(0, Math.min(1800000, Date.parse(admin.expiresAt) - Date.now()));
    const timer = setTimeout(() => expire(admin), delay);
    return () => clearTimeout(timer);
  }, [access, expire]);

  return { access, restoring, login, logout, forget, refresh, unlock, expire };
}

const AppAccess = createContext<ReturnType<typeof useAppSession> | null>(null);
export const useAppAccess = () => useContext(AppAccess);

// The web game session only controls navigation. /admin checks its own HttpOnly cookie.
export const WebAccountContext = createContext<AccountInfo | null>(null);
export function useAdminUsername() {
  const native = useAppAccess();
  const web = useContext(WebAccountContext);
  if (native) return native.access?.admin?.mustChangePassword ? undefined : native.access?.username;
  return web?.isAdmin === true ? web.username : undefined;
}

export function AppAccessProvider({ children }: { children: ReactNode }) {
  const value = useAppSession();
  return <AppAccess.Provider value={value}>{children}</AppAccess.Provider>;
}
