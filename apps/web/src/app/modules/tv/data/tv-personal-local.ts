import { TV_PREFS_DEFAULTS, parsePrefs, type TvPrefsValue } from './tv-prefs-value';

export const TV_PREFS_KEY = 'uniover.tv.prefs.v2';

/**
 * Chave das escolhas de uma conta numa TV. A TV padrão (`tvId` nulo) segue na chave de sempre, para nada do que já estava
 * guardado se perder; cada outra TV tem a sua, dentro da conta (as preferências são por conta **e** por TV).
 */
export function tvPrefsStorageKey(accountId: string, tvId: string | null = null): string {
  const base = `${TV_PREFS_KEY}.${encodeURIComponent(accountId)}`;
  return tvId ? `${base}.tv.${encodeURIComponent(tvId)}` : base;
}

function tvLayoutLastKey(accountId: string): string {
  return `uniover.tv.layout.last.${encodeURIComponent(accountId)}`;
}

/** As escolhas pessoais de cada conta e TV guardadas no aparelho, e a última TV vista por cada conta. */
export class TvPersonalLocal {
  constructor(
    private readonly storage: Storage | null,
    private readonly changed: () => void,
  ) {}

  read(accountId: string | null, tvId: string | null): Partial<TvPrefsValue> {
    if (!accountId) return {};
    try {
      const raw = this.storage?.getItem(tvPrefsStorageKey(accountId, tvId));
      if (!raw) return {};
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const value = parsed as Record<string, unknown>;
      const sanitized = parsePrefs(value);
      return Object.fromEntries(
        Object.keys(TV_PREFS_DEFAULTS)
          .filter((key) => Object.hasOwn(value, key))
          .map((key) => [key, sanitized[key as keyof TvPrefsValue]]),
      ) as Partial<TvPrefsValue>;
    } catch {
      return {}; // JSON corrompido: volta ao padrão sem quebrar o controle
    }
  }

  write(accountId: string | null, tvId: string | null, value: Partial<TvPrefsValue>): void {
    if (!accountId) return;
    try {
      this.storage?.setItem(tvPrefsStorageKey(accountId, tvId), JSON.stringify(value));
    } catch {
      // sem espaço ou bloqueado: a escolha vale só até recarregar
    }
    this.changed();
  }

  remove(accountId: string | null, tvId: string | null): void {
    if (!accountId) return;
    try {
      this.storage?.removeItem(tvPrefsStorageKey(accountId, tvId));
    } catch {
      // Sem armazenamento, a mudança ainda vale nesta sessão.
    }
    this.changed();
  }

  readLast(accountId: string | null): { id: string; isDefault: boolean } | null {
    if (!accountId) return null;
    try {
      const raw = this.storage?.getItem(tvLayoutLastKey(accountId));
      if (!raw) return null;
      const value: unknown = JSON.parse(raw);
      if (!value || typeof value !== 'object') return null;
      const stored = value as Record<string, unknown>;
      return typeof stored['id'] === 'string' && typeof stored['isDefault'] === 'boolean'
        ? { id: stored['id'], isDefault: stored['isDefault'] }
        : null;
    } catch {
      return null;
    }
  }

  writeLast(accountId: string, id: string, isDefault: boolean): void {
    try {
      this.storage?.setItem(tvLayoutLastKey(accountId), JSON.stringify({ id, isDefault }));
    } catch {
      // Sem armazenamento, a TV selecionada continua conhecida nesta sessão.
    }
  }
}
