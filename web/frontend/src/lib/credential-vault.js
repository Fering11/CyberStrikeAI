/**
 * 登录凭据的本地加密存储。
 *
 * 设计取舍：
 * - 密文与密钥都放在 IndexedDB（库 csai-vault），localStorage 只保存用户名与开关偏好。
 * - 密钥由 crypto.subtle.generateKey 生成，extractable === false，原始字节无法被导出，
 *   攻击者仅读取浏览器存储无法还原密码，必须执行同源脚本来调用 decrypt。
 * - 使用 AES-GCM，并把用户名作为 additionalData 绑定，密文被挪到别的账号下无法解密。
 *
 * 防护等级必须如实理解：这是本地混淆级保护，不是针对本机攻击者的保险箱。
 * 同源 XSS 仍可在页面上下文中解出明文。
 */

const DB_NAME = 'csai-vault';
const DB_VERSION = 1;
const KEY_STORE = 'keys';
const SECRET_STORE = 'secrets';
const KEY_ID = 'login-password';
const SECRET_ID = 'login-credential';
const AAD_PREFIX = 'csai-login:';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * crypto.subtle 仅在安全上下文可用（HTTPS 或 localhost / 127.0.0.1）。
 * 以明文 HTTP + 内网 IP 访问时返回 false，调用方需降级为「只记住用户名」。
 */
export function isVaultSupported() {
    if (typeof window === 'undefined') return false;
    if (typeof indexedDB === 'undefined') return false;
    if (!window.crypto || !window.crypto.subtle) return false;
    if (window.isSecureContext === false) return false;
    return true;
}

function aad(username) {
    return encoder.encode(`${AAD_PREFIX}${username}`);
}

function openDb() {
    return new Promise((resolve, reject) => {
        let request;
        try {
            request = indexedDB.open(DB_NAME, DB_VERSION);
        } catch (error) {
            reject(error);
            return;
        }
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(KEY_STORE)) db.createObjectStore(KEY_STORE);
            if (!db.objectStoreNames.contains(SECRET_STORE)) db.createObjectStore(SECRET_STORE);
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('无法打开凭据存储'));
        request.onblocked = () => reject(new Error('凭据存储被其他标签页占用'));
    });
}

/** 在指定 store 上执行一次操作，事务提交后返回最后一次请求的结果。 */
function run(db, storeName, mode, operate) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(storeName, mode);
        const store = transaction.objectStore(storeName);
        let result;
        const request = operate(store);
        if (request) {
            request.onsuccess = () => { result = request.result; };
        }
        transaction.oncomplete = () => resolve(result);
        transaction.onerror = () => reject(transaction.error || new Error('凭据存储读写失败'));
        transaction.onabort = () => reject(transaction.error || new Error('凭据存储事务中止'));
    });
}

async function loadOrCreateKey(db) {
    const existing = await run(db, KEY_STORE, 'readonly', store => store.get(KEY_ID));
    if (existing) return existing;
    const key = await window.crypto.subtle.generateKey(
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
    );
    await run(db, KEY_STORE, 'readwrite', store => store.put(key, KEY_ID));
    return key;
}

/**
 * 保存登录凭据。密码以 AES-GCM 密文落盘，明文不进入任何 Web Storage。
 * @returns {Promise<boolean>} 是否保存成功
 */
export async function saveCredential(username, password) {
    const name = String(username || '').trim();
    const secret = String(password || '');
    if (!name || !secret || !isVaultSupported()) return false;

    const db = await openDb();
    try {
        const key = await loadOrCreateKey(db);
        const iv = window.crypto.getRandomValues(new Uint8Array(12));
        const cipher = await window.crypto.subtle.encrypt(
            { name: 'AES-GCM', iv, additionalData: aad(name) },
            key,
            encoder.encode(secret)
        );
        await run(db, SECRET_STORE, 'readwrite', store => store.put({
            username: name,
            iv: Array.from(iv),
            cipher: Array.from(new Uint8Array(cipher)),
            savedAt: new Date().toISOString()
        }, SECRET_ID));
        return true;
    } finally {
        db.close();
    }
}

/**
 * 读取并解密登录凭据。任何环节不可用（密钥丢失、数据损坏、存储被清理）都返回 null，
 * 由调用方决定是降级到手动登录还是清理偏好。
 * @returns {Promise<{username: string, password: string} | null>}
 */
export async function readCredential() {
    if (!isVaultSupported()) return null;
    let db;
    try {
        db = await openDb();
        const record = await run(db, SECRET_STORE, 'readonly', store => store.get(SECRET_ID));
        if (!record || !record.username || !Array.isArray(record.iv) || !Array.isArray(record.cipher)) {
            return null;
        }
        const key = await run(db, KEY_STORE, 'readonly', store => store.get(KEY_ID));
        if (!key) return null;
        const plain = await window.crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: new Uint8Array(record.iv), additionalData: aad(record.username) },
            key,
            new Uint8Array(record.cipher)
        );
        return { username: record.username, password: decoder.decode(plain) };
    } catch (error) {
        console.warn('读取已保存的登录凭据失败，已降级为手动登录:', error);
        return null;
    } finally {
        if (db) db.close();
    }
}

/** 删除已保存的密文，保留密钥以便下次保存时复用。 */
export async function clearCredential() {
    if (!isVaultSupported()) return;
    let db;
    try {
        db = await openDb();
        await run(db, SECRET_STORE, 'readwrite', store => store.delete(SECRET_ID));
    } catch (error) {
        console.warn('清除已保存的登录凭据失败:', error);
    } finally {
        if (db) db.close();
    }
}
