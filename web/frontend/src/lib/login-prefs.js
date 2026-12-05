/**
 * 登录页偏好：用户名与两个开关。只保存在当前浏览器，不涉及密码。
 * 与密文分离存放，保证登录页可以同步预填用户名。
 */

const STORAGE_KEY = 'csai-login-pref';

const EMPTY = { username: '', rememberPassword: false, autoLogin: false };

function normalize(raw) {
    if (!raw || typeof raw !== 'object') return { ...EMPTY };
    return {
        username: typeof raw.username === 'string' ? raw.username.slice(0, 64) : '',
        rememberPassword: raw.rememberPassword === true,
        autoLogin: raw.autoLogin === true
    };
}

export function readLoginPrefs() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return { ...EMPTY };
        return normalize(JSON.parse(raw));
    } catch (error) {
        console.warn('读取登录偏好失败:', error);
        return { ...EMPTY };
    }
}

export function writeLoginPrefs(prefs) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(normalize(prefs)));
    } catch (error) {
        console.warn('保存登录偏好失败:', error);
    }
}
