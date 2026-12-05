/**
 * Armazena em IndexedDB o tema resolvido (`light` ou `dark`) para que o service worker possa
 * lê-lo ao interceptar pedidos de manifest (*.webmanifest) e ajustar o `background_color`.
 */

const DB_NAME = 'uniover-theme';
const STORE_NAME = 'theme';
const KEY = 'current';

export type ResolvedTheme = 'light' | 'dark';

/** Cor da barra do sistema e do fundo do manifest em cada tema (`--a-bg` do styles.css). */
export const THEME_BAR_COLORS = { light: '#f2f5f1', dark: '#101512' } as const;

function openThemeDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Lê o tema resolvido atual. Retorna `null` se não houver valor válido guardado. */
export async function getStoredTheme(): Promise<ResolvedTheme | null> {
  if (typeof indexedDB === 'undefined') return null;
  let db: IDBDatabase | undefined;
  try {
    db = await openThemeDb();
    return await new Promise<ResolvedTheme | null>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readonly');
      const request = tx.objectStore(STORE_NAME).get(KEY);
      request.onsuccess = () => {
        const value = request.result;
        resolve(value === 'light' || value === 'dark' ? value : null);
      };
      request.onerror = () => reject(request.error);
    });
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** Guarda o tema resolvido atual para leitura pelo service worker. */
export async function setStoredTheme(theme: ResolvedTheme): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  let db: IDBDatabase | undefined;
  try {
    db = await openThemeDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(theme, KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch {
    // Falha silenciosa: sem IndexedDB disponível, o worker usa a cor padrão do manifest.
  } finally {
    db?.close();
  }
}
