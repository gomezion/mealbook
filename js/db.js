// Small IndexedDB wrapper. Everything lives on this device; use Backup in Settings to keep a copy.

const DB_NAME = 'mealbook';
const DB_VERSION = 1;
let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('recipes')) db.createObjectStore('recipes', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(store, mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    Promise.resolve(fn(s)).then((r) => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

function reqP(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const db = {
  async allRecipes() {
    return tx('recipes', 'readonly', (s) => reqP(s.getAll()));
  },
  async putRecipe(r) {
    return tx('recipes', 'readwrite', (s) => { s.put(r); });
  },
  async putRecipes(list) {
    return tx('recipes', 'readwrite', (s) => { list.forEach((r) => s.put(r)); });
  },
  async deleteRecipe(id) {
    return tx('recipes', 'readwrite', (s) => { s.delete(id); });
  },
  async get(key) {
    return tx('kv', 'readonly', (s) => reqP(s.get(key)));
  },
  async set(key, value) {
    return tx('kv', 'readwrite', (s) => { s.put(value, key); });
  },
  async putPhoto(id, blob) {
    return tx('photos', 'readwrite', (s) => { s.put({ id, blob, created: Date.now() }); });
  },
  async getPhoto(id) {
    return tx('photos', 'readonly', (s) => reqP(s.get(id)));
  },
  async deletePhoto(id) {
    return tx('photos', 'readwrite', (s) => { s.delete(id); });
  },
  async allPhotos() {
    return tx('photos', 'readonly', (s) => reqP(s.getAll()));
  },
  async clearAll() {
    const d = await open();
    await Promise.all(['recipes', 'kv', 'photos'].map((name) => new Promise((resolve, reject) => {
      const t = d.transaction(name, 'readwrite');
      t.objectStore(name).clear();
      t.oncomplete = resolve;
      t.onerror = () => reject(t.error);
    })));
  },
};

// Ask the browser not to evict our data when storage is low.
export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch (e) { /* ignore */ }
  return false;
}

/** Shrink a photo to at most maxSide pixels and re-encode as JPEG. */
export async function compressImage(file, maxSide = 1400, quality = 0.82) {
  const bitmap = await createImageBitmap(file).catch(() => null);
  let w, h, source;
  if (bitmap) { w = bitmap.width; h = bitmap.height; source = bitmap; } else {
    const url = URL.createObjectURL(file);
    const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = url; });
    w = img.naturalWidth; h = img.naturalHeight; source = img;
  }
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
}

export function blobToDataUrl(blob) {
  return new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.readAsDataURL(blob); });
}

export async function dataUrlToBlob(url) {
  const res = await fetch(url);
  return res.blob();
}
