/**
 * 会话与权限：Bearer 令牌保存在 localStorage（与历史版本同一存储键）。
 *
 * 启动时序：
 *   1. 本地有未过期的会话令牌 → /api/auth/validate 刷新角色与权限；
 *   2. 校验失败或没有令牌 → 若开启了自动登录，用本地加密保存的凭据静默换取新会话；
 *   3. 两者都不可用 → 清空本地状态，由上层渲染登录页。
 *
 * 自动登录只尝试一次，不重试，避免触发 /api/auth/login 的每分钟限流。
 * 恢复动作按模块缓存 Future：React StrictMode 会重复执行 effect，
 * 共享同一个 Promise 可避免向 /auth/login 发两次请求。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, readStoredAuth, setAuthToken, writeStoredAuth } from './http';
import { clearCredential, isVaultSupported, readCredential } from './credential-vault';
import { readLoginPrefs, writeLoginPrefs } from './login-prefs';

const AuthContext = createContext(null);

/** 凭据确认失效：只清密码与自动登录开关，保留用户名用于登录页预填。 */
async function abandonCredential(username) {
    writeLoginPrefs({ username, rememberPassword: false, autoLogin: false });
    await clearCredential();
}

let restoreTask = null;

/**
 * 恢复登录状态，返回 { session, autoLoginFailed }。
 * 整个模块生命周期内只执行一次，重复调用拿到同一个 Promise。
 */
function restoreLoginOnce(stored) {
    if (restoreTask) return restoreTask;
    restoreTask = (async () => {
        const storedToken = stored?.token || '';
        if (storedToken) {
            try {
                const payload = await api.get('/auth/validate');
                return { session: normalizeSession(payload, storedToken), autoLoginFailed: false };
            } catch (error) {
                /* 会话失效或服务未就绪，继续尝试自动登录 */
            }
        }

        const prefs = readLoginPrefs();
        if (!prefs.autoLogin || !prefs.username || !isVaultSupported()) {
            return { session: null, autoLoginFailed: false };
        }

        const credential = await readCredential();
        if (!credential) {
            await abandonCredential(prefs.username);
            return { session: null, autoLoginFailed: true };
        }

        try {
            const payload = await api.post('/auth/login', {
                username: credential.username,
                password: credential.password
            });
            return { session: normalizeSession(payload, payload?.token), autoLoginFailed: false };
        } catch (error) {
            // 401：密码已变更或账号被禁用，凭据确认失效
            if (error?.status === 401) {
                await abandonCredential(credential.username);
                return { session: null, autoLoginFailed: true };
            }
            // 429（限流）与网络故障：保留凭据，服务可能只是尚未就绪
            return { session: null, autoLoginFailed: false };
        }
    })();
    return restoreTask;
}

function normalizeSession(raw, token) {
    if (!raw) return null;
    return {
        token: token || raw.token,
        expiresAt: raw.expires_at || raw.expiresAt || '',
        appVersion: typeof raw.app_version === 'string' ? raw.app_version.trim() : '',
        user: raw.user || null,
        roles: Array.isArray(raw.roles) ? raw.roles : [],
        permissions: Array.isArray(raw.permissions) ? raw.permissions : [],
        scope: raw.scope || ''
    };
}

export function AuthProvider({ children }) {
    const stored = useRef(readStoredAuth()).current;
    const prefs = useRef(readLoginPrefs()).current;
    const [session, setSession] = useState(stored);
    const [checking, setChecking] = useState(Boolean(stored) || Boolean(prefs.autoLogin));
    const [autoLoginFailed, setAutoLoginFailed] = useState(false);

    useEffect(() => {
        let cancelled = false;
        setAuthToken(stored?.token || null);

        restoreLoginOnce(stored)
            .then(result => {
                if (cancelled) return;
                if (result.session?.token) {
                    setAuthToken(result.session.token);
                    writeStoredAuth(result.session);
                    setSession(result.session);
                } else {
                    setAuthToken(null);
                    writeStoredAuth(null);
                    setSession(null);
                }
                if (result.autoLoginFailed) setAutoLoginFailed(true);
                setChecking(false);
            })
            .catch(error => {
                console.warn('恢复登录状态失败:', error);
                if (cancelled) return;
                setAuthToken(null);
                writeStoredAuth(null);
                setSession(null);
                setChecking(false);
            });

        return () => { cancelled = true; };
    }, []);

    const clear = useCallback(() => {
        setSession(null);
        setAuthToken(null);
        writeStoredAuth(null);
    }, []);

    useEffect(() => {
        const onUnauthorized = () => clear();
        window.addEventListener('csai:unauthorized', onUnauthorized);
        return () => window.removeEventListener('csai:unauthorized', onUnauthorized);
    }, [clear]);

    const login = useCallback(async (username, password) => {
        const payload = await api.post('/auth/login', { username: String(username || '').trim(), password });
        const next = normalizeSession(payload, payload?.token);
        setAuthToken(next?.token || null);
        writeStoredAuth(next);
        setSession(next);
        setAutoLoginFailed(false);
        return next;
    }, []);

    const logout = useCallback(async () => {
        try {
            await api.post('/auth/logout', {});
        } catch (error) {
            /* 令牌已失效也继续清理本地会话 */
        }
        // 主动退出视为不再信任该设备：清除密文与自动登录，仅保留用户名
        const latest = readLoginPrefs();
        const username = session?.user?.username || latest.username || '';
        if (isVaultSupported()) await clearCredential();
        writeLoginPrefs({ username, rememberPassword: false, autoLogin: false });
        clear();
    }, [clear, session?.user?.username]);

    const permissions = useMemo(() => new Set(session?.permissions || []), [session]);
    const hasPermission = useCallback(permission => {
        if (!permission) return true;
        return String(permission).split(/\s+/).some(item => permissions.has(item));
    }, [permissions]);
    const hasAnyPermission = useCallback(list => {
        const items = Array.isArray(list) ? list : String(list || '').split(/\s+/).filter(Boolean);
        if (!items.length) return true;
        return items.some(item => permissions.has(item));
    }, [permissions]);
    const refresh = useCallback(async () => {
        if (!session?.token) return null;
        const payload = await api.get('/auth/validate');
        const next = normalizeSession(payload, session.token);
        setSession(next);
        writeStoredAuth(next);
        return next;
    }, [session?.token]);

    const value = useMemo(() => ({
        session,
        user: session?.user || null,
        roles: session?.roles || [],
        permissions,
        hasPermission,
        hasAnyPermission,
        checking,
        autoLoginFailed,
        authenticated: Boolean(session?.token),
        login,
        logout,
        refresh
    }), [session, permissions, hasPermission, hasAnyPermission, checking, autoLoginFailed, login, logout, refresh]);

    return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
    const context = useContext(AuthContext);
    if (!context) throw new Error('useAuth 必须在 AuthProvider 内使用');
    return context;
}
