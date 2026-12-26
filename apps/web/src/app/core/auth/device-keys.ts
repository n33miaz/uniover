import { InjectionToken } from '@angular/core';

/** Cabeçalhos da recuperação do refresh cuja resposta se perdeu (a API confere a prova da chave do aparelho). */
export const DEVICE_KEY_HEADER = 'X-UniOver-Device-Key';
export const RECOVERY_CHALLENGE_HEADER = 'X-UniOver-Recovery-Challenge';
export const RECOVERY_PROOF_HEADER = 'X-UniOver-Recovery-Proof';
/** Este aparelho pode provar a chave: a API ainda não dá a sessão por encerrada ao recusar o cookie. */
export const DEVICE_PROOF_HEADER = 'X-UniOver-Device-Proof';

/** Rótulo e versão da mensagem assinada: precisam ser idênticos aos da API (`DeviceProof.Message`). */
const MESSAGE_PREFIX = 'uniover-refresh-recovery|v1';
/** O da prova que não depende do cookie (`DeviceProof.DeviceMessage`): uma assinatura nunca serve no lugar da outra. */
const DEVICE_MESSAGE_PREFIX = 'uniover-device-refresh|v1';

/**
 * A mensagem que o aparelho assina: a família, o id do desafio e o nonce. `challenge` é o `id.nonce` que a API emitiu;
 * `familyId` vem com os 32 hexadecimais da resposta do desafio.
 */
export function recoveryMessage(familyId: string, challenge: string): string | null {
  return messageOf(MESSAGE_PREFIX, familyId, challenge);
}

/** A mensagem da prova sem cookie: a própria chave pública no lugar da família, que o aparelho não conhece. */
export function deviceMessage(publicKey: string, challenge: string): string | null {
  return messageOf(DEVICE_MESSAGE_PREFIX, publicKey, challenge);
}

function messageOf(prefix: string, subject: string, challenge: string): string | null {
  const [id, nonce, ...rest] = challenge.split('.');
  if (!id || !nonce || rest.length > 0) return null;
  return `${prefix}|${subject}|${id}|${nonce}`;
}

/** Chave gerada para uma sessão que ainda não nasceu: só vira a chave do aparelho depois que a entrada deu certo. */
export interface PendingDeviceKey {
  /** Chave pública (SPKI em base64url) que a API grava na família da sessão. */
  readonly publicKey: string;
  /**
   * Guarda o par no aparelho, no lugar do anterior (uma sessão por navegador). O anterior deixa de valer já na chamada, mesmo
   * que guardar o novo falhe.
   */
  commit(): Promise<void>;
}

/**
 * Chave do aparelho. A cada entrada (senha, convite, QR), ou na renovação de uma sessão que nasceu sem chave, surge um par
 * ECDSA P-256 **não exportável**, guardado no
 * IndexedDB: nem um script da página copia a chave privada, só pede assinaturas. Sem suporte (ou com o armazenamento
 * apagado) tudo devolve `null` e a sessão segue como antes, sem recuperação (o reuso do refresh revoga).
 *
 * Não conseguir LER o armazenamento não é o mesmo que não ter chave: ao voltar da suspensão o WebKit derruba a conexão do
 * IndexedDB (bugs 197050, 273827 e 309386), às vezes até a página recarregar. `hasKey` e `sign` rejeitam nesse caso, e quem
 * chama tenta de novo depois em vez de tratar o aparelho como outro.
 */
export interface DeviceKeys {
  /** Par novo para a sessão que está para nascer; `null` sem suporte. Nada é guardado antes do `commit`. */
  create(): Promise<PendingDeviceKey | null>;
  /** Há uma chave guardada? Sem ela não há como provar nada. Rejeita se o armazenamento falhou ou não respondeu. */
  hasKey(): Promise<boolean>;
  /** A chave pública do par guardado; `null` sem par. Rejeita como `hasKey`. */
  publicKey(): Promise<string | null>;
  /** A sessão acabou: o par não vale mais a partir da chamada, e sai do aparelho. */
  discard(): Promise<void>;
  /**
   * Assina a mensagem com a chave guardada (lida a cada chamada, nunca de memória); `null` se não há chave ou ela não
   * assina. Rejeita se o armazenamento falhou ou não respondeu.
   */
  sign(message: string): Promise<string | null>;
  /** As `sign`, with the public key next to the signature, for who checks it without knowing the key beforehand. */
  prove(message: string): Promise<DeviceProof | null>;
}

export interface DeviceProof {
  /** SPKI, base64url. */
  readonly publicKey: string;
  /** ECDSA P-256 over SHA-256, as r||s, base64url. */
  readonly signature: string;
}

export interface StoredDeviceKey {
  readonly privateKey: CryptoKey;
  readonly spki: string;
}

/** Onde o par fica guardado; separado para os testes não dependerem do navegador. */
export interface DeviceKeyStore {
  read(): Promise<StoredDeviceKey | null>;
  /** Guarda o par, ou apaga o que há (`null`). `wanted` é conferido na hora de gravar: uma escrita atrasada não desfaz a seguinte. */
  write(key: StoredDeviceKey | null, wanted: () => boolean): Promise<void>;
}

export const DEVICE_KEYS = new InjectionToken<DeviceKeys>('DEVICE_KEYS', {
  providedIn: 'root',
  factory: () => new WebCryptoDeviceKeys(new IndexedDbKeyStore()),
});

const DB_NAME = 'uniover-device';
const STORE = 'keys';
const RECORD = 'refresh-proof';

/** Quanto se espera pelo IndexedDB: no WebKit um pedido pode nunca voltar, e a renovação espera sob o bloqueio entre abas. */
const STORE_TIMEOUT_MS = 3_000;

function withDeadline<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Device key store timed out')), STORE_TIMEOUT_MS);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

function base64Url(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (const byte of view) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

export class IndexedDbKeyStore implements DeviceKeyStore {
  async read(): Promise<StoredDeviceKey | null> {
    if (typeof indexedDB === 'undefined') return null;
    const db = await openDb();
    try {
      const stored = (await request(db.transaction(STORE).objectStore(STORE).get(RECORD))) as
        StoredDeviceKey | undefined;
      return stored?.privateKey && stored.spki ? stored : null;
    } finally {
      db.close();
    }
  }

  async write(key: StoredDeviceKey | null, wanted: () => boolean): Promise<void> {
    if (key === null && typeof indexedDB === 'undefined') return;
    const db = await openDb();
    try {
      if (!wanted()) return;
      const tx = db.transaction(STORE, 'readwrite');
      const done = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      if (key) tx.objectStore(STORE).put(key, RECORD);
      else tx.objectStore(STORE).delete(RECORD);
      await done;
    } finally {
      db.close();
    }
  }
}

const CURRENT_KEY = 'uniover.device-key';
/** Nenhum par vale: a pessoa saiu ou a sessão acabou. */
const NO_KEY = '';

/**
 * Qual par vale, pela chave pública, no `localStorage`: muda na hora, para todas as abas, enquanto o IndexedDB pode falhar ou
 * demorar. É o que garante que o par de uma sessão que acabou não prove mais nada, mesmo que continue guardado. Ausente: um par
 * guardado antes desta marca existir, que vale.
 */
class CurrentKey {
  // Sem armazenamento (modo privado, bloqueado) a marca vive só na memória da página.
  private memory: string | null = null;

  get(): string | null {
    try {
      return globalThis.localStorage.getItem(CURRENT_KEY) ?? this.memory;
    } catch {
      return this.memory;
    }
  }

  set(publicKey: string): void {
    try {
      globalThis.localStorage.setItem(CURRENT_KEY, publicKey);
      this.memory = null;
    } catch {
      this.memory = publicKey;
    }
  }
}

export class WebCryptoDeviceKeys implements DeviceKeys {
  private readonly current = new CurrentKey();

  constructor(private readonly store: DeviceKeyStore) {}

  async create(): Promise<PendingDeviceKey | null> {
    if (!globalThis.crypto?.subtle) return null;
    try {
      const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
        'sign',
        'verify',
      ]);
      const spki = base64Url(await crypto.subtle.exportKey('spki', pair.publicKey));
      return {
        publicKey: spki,
        commit: () => this.replace({ privateKey: pair.privateKey, spki }),
      };
    } catch {
      return null;
    }
  }

  async hasKey(): Promise<boolean> {
    return (await this.publicKey()) !== null;
  }

  async publicKey(): Promise<string | null> {
    return (await this.stored())?.spki ?? null;
  }

  discard(): Promise<void> {
    return this.replace(null);
  }

  async sign(message: string): Promise<string | null> {
    return (await this.prove(message))?.signature ?? null;
  }

  async prove(message: string): Promise<DeviceProof | null> {
    const stored = await this.stored();
    if (!stored) return null;
    try {
      // O WebCrypto devolve ECDSA já em r||s (IEEE P1363), o formato que a API confere.
      const signature = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        stored.privateKey,
        new TextEncoder().encode(message),
      );
      return { publicKey: stored.spki, signature: base64Url(signature) };
    } catch {
      return null;
    }
  }

  private replace(key: StoredDeviceKey | null): Promise<void> {
    const current = key?.spki ?? NO_KEY;
    this.current.set(current);
    return withDeadline(this.store.write(key, () => this.current.get() === current));
  }

  /** O par que vale agora, conferido depois da leitura: outra aba pode ter entrado ou saído enquanto ela esperava. */
  private async stored(): Promise<StoredDeviceKey | null> {
    if (this.current.get() === NO_KEY) return null;
    const stored = await withDeadline(this.store.read());
    const current = this.current.get();
    return stored && (current === null || current === stored.spki) ? stored : null;
  }
}
