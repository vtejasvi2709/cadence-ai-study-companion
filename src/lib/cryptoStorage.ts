const DB_NAME = 'cadence_crypto_keystore_v1';
const STORE_NAME = 'keys';
const MASTER_KEY_ID = 'aes_gcm_master';

let memoryFallbackKey: CryptoKey | null = null;
let keyPromise: Promise<CryptoKey | null> | null = null;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x4000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function isWebCryptoAvailable(): boolean {
  return typeof window !== 'undefined' && Boolean(window.crypto?.subtle);
}

function openKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open keystore'));
  });
}

function idbGetKey(db: IDBDatabase): Promise<CryptoKey | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(MASTER_KEY_ID);
    req.onsuccess = () => resolve(req.result as CryptoKey | undefined);
    req.onerror = () => reject(req.error);
  });
}

function idbPutKey(db: IDBDatabase, key: CryptoKey): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const req = tx.objectStore(STORE_NAME).put(key, MASTER_KEY_ID);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function getOrCreateAesKey(): Promise<CryptoKey | null> {
  if (!isWebCryptoAvailable()) return null;

  if (!keyPromise) {
    keyPromise = (async () => {
      try {
        const db = await openKeyDb();
        const existing = await idbGetKey(db);
        if (existing) {
          db.close();
          return existing;
        }
        const generated = await window.crypto.subtle.generateKey(
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt']
        );
        await idbPutKey(db, generated);
        db.close();
        return generated;
      } catch {
        if (!memoryFallbackKey) {
          memoryFallbackKey = await window.crypto.subtle.generateKey(
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
          );
        }
        return memoryFallbackKey;
      }
    })();
  }

  return keyPromise;
}

interface EncryptedEnvelope {
  v: 1;
  alg: 'AES-GCM';
  iv: string;
  ct: string;
}

export async function encryptAndStoreLocal<T>(storageKey: string, value: T): Promise<boolean> {
  const key = await getOrCreateAesKey();
  if (!key) return false;

  try {
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(JSON.stringify(value));
    const cipherBuf = await window.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      encoded
    );

    const envelope: EncryptedEnvelope = {
      v: 1,
      alg: 'AES-GCM',
      iv: bytesToBase64(iv),
      ct: bytesToBase64(new Uint8Array(cipherBuf)),
    };

    localStorage.setItem(storageKey, JSON.stringify(envelope));
    return true;
  } catch {
    return false;
  }
}

export async function decryptFromLocal<T>(storageKey: string): Promise<T | null> {
  const raw = localStorage.getItem(storageKey);
  if (!raw) return null;

  const key = await getOrCreateAesKey();
  if (!key) return null;

  try {
    const parsed = JSON.parse(raw) as Partial<EncryptedEnvelope>;
    if (parsed.v !== 1 || parsed.alg !== 'AES-GCM' || !parsed.iv || !parsed.ct) {
      return null;
    }

    const ivBytes = base64ToBytes(parsed.iv);
    const ctBytes = base64ToBytes(parsed.ct);
    const plainBuf = await window.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: ivBytes },
      key,
      ctBytes
    );
    const jsonText = new TextDecoder().decode(plainBuf);
    return JSON.parse(jsonText) as T;
  } catch {
    return null;
  }
}

export function clearEncryptedLocal(storageKey: string): void {
  try {
    localStorage.removeItem(storageKey);
  } catch {
    // Ignore storage removal errors
  }
}
