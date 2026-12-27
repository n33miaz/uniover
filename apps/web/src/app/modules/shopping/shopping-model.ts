import { categoryOf, categoryOrder, type CategoryKey } from './shopping-categories';

/*
 * O estado de Compras no aparelho, em funções puras. A tela mostra o que o servidor já confirmou (o retrato) com as
 * escritas ainda não enviadas por cima: um toque aparece na hora, com ou sem sinal, e quem decide um conflito é o
 * servidor (a escrita recusada some da fila e o retrato volta a valer).
 */

export interface Product {
  readonly id: string;
  readonly name: string;
  readonly section: string;
  readonly unit?: string | null;
  readonly deleted: boolean;
}

export interface ListItem {
  readonly id: string;
  readonly productId: string;
  readonly quantity: number;
  readonly note?: string | null;
  readonly needed: boolean;
  readonly deleted: boolean;
}

export interface Purchase {
  readonly id: string;
  readonly status: 'open' | 'closed';
  readonly budget?: number | null;
  /** Aberta a partir da lista (o padrão) ou do zero. Ausente vale `true` (compras de antes da opção). */
  readonly fromList?: boolean;
  readonly totalPaid?: number | null;
  readonly store?: string | null;
  readonly startedAt?: string | null;
  readonly closedAt?: string | null;
  readonly deleted: boolean;
}

export interface PurchaseItem {
  readonly id: string;
  readonly purchaseId: string;
  readonly productId: string;
  readonly quantity: number;
  readonly unitPrice?: number | null;
  /** Na promoção, o preço normal da etiqueta (o `unitPrice` é o que se paga por unidade). */
  readonly regularPrice?: number | null;
  /** O texto curto da promoção ("leve 3 pague 2"). */
  readonly promoNote?: string | null;
  readonly picked: boolean;
  readonly deleted: boolean;
  /** Quando o servidor gravou a linha. Ausente na escrita que ainda não chegou a ele. */
  readonly updatedAt?: string | null;
}

export type EntityType = 'product' | 'listItem' | 'purchase' | 'purchaseItem';
export type Entity = Product | ListItem | Purchase | PurchaseItem;

const ENTITY_TYPES: readonly string[] = ['product', 'listItem', 'purchase', 'purchaseItem'];

export function isEntityType(value: string): value is EntityType {
  return ENTITY_TYPES.includes(value);
}

export interface Snapshot {
  readonly products: ReadonlyMap<string, Product>;
  readonly listItems: ReadonlyMap<string, ListItem>;
  readonly purchases: ReadonlyMap<string, Purchase>;
  readonly purchaseItems: ReadonlyMap<string, PurchaseItem>;
}

/** Uma linha do feed do servidor (`GET /changes`). */
export interface Change {
  readonly sequence: number;
  readonly entityType: string;
  readonly entityId: string;
  readonly payload: unknown;
}

export type OperationKind =
  'product' | 'listItem' | 'openPurchase' | 'budget' | 'closePurchase' | 'purchaseItem';

/** Uma escrita guardada no aparelho até o servidor confirmá-la. `id` é o UUID da operação: o reenvio não a repete. */
export interface PendingOperation {
  /** A ordem de gravação (dada pelo banco do aparelho); é a ordem do envio. */
  readonly seq?: number;
  readonly id: string;
  readonly kind: OperationKind;
  readonly entityId: string;
  readonly purchaseId?: string;
  readonly body: Readonly<Record<string, unknown>>;
  readonly createdAt: number;
  /** The group whose list was open when the write was made: the server refuses it in another one. */
  readonly groupId?: string;
  /**
   * Já saiu do aparelho ao menos uma vez (gravado antes do envio). Sem resposta não dá para saber se o servidor a
   * aplicou, então ela não é mais descartada junto com o "apagar" do mesmo registro (ver `ShoppingStore.enqueue`).
   */
  readonly sent?: true;
}

export function emptySnapshot(): Snapshot {
  return {
    products: new Map(),
    listItems: new Map(),
    purchases: new Map(),
    purchaseItems: new Map(),
  };
}

const TABLE: Record<EntityType, keyof Snapshot> = {
  product: 'products',
  listItem: 'listItems',
  purchase: 'purchases',
  purchaseItem: 'purchaseItems',
};

/** O retrato com um registro posto ou trocado (o original não muda). */
export function withEntity(snapshot: Snapshot, type: EntityType, entity: Entity): Snapshot {
  const table = new Map<string, Entity>(snapshot[TABLE[type]]);
  table.set(entity.id, entity);
  return { ...snapshot, [TABLE[type]]: table };
}

/** Aplica linhas do feed, na ordem. Tipo que a tela não conhece (as pessoas do grupo) é ignorado. */
export function applyChanges(snapshot: Snapshot, changes: readonly Change[]): Snapshot {
  let next = snapshot;
  for (const change of changes) {
    if (!isEntityType(change.entityType) || !change.payload || typeof change.payload !== 'object') {
      continue;
    }
    next = withEntity(next, change.entityType, {
      ...(change.payload as Entity),
      id: change.entityId,
    });
  }
  return next;
}

/** O efeito esperado de uma escrita ainda não confirmada. Espelha o que o servidor faz com ela. */
export function applyOperation(snapshot: Snapshot, operation: PendingOperation): Snapshot {
  const body = operation.body;
  const id = operation.entityId;
  switch (operation.kind) {
    case 'product': {
      const current = snapshot.products.get(id);
      return withEntity(snapshot, 'product', {
        id,
        name: String(body['name'] ?? current?.name ?? ''),
        section: String(body['section'] ?? current?.section ?? ''),
        unit: (body['unit'] as string | undefined) ?? current?.unit ?? null,
        deleted: body['deleted'] === true,
      });
    }
    case 'listItem': {
      // Num item que já existe, `only` diz o que mudou: 'needed' mexe só no "precisa" e 'quantity', só na quantidade.
      const current = snapshot.listItems.get(id);
      const only = body['only'];
      const partial = only === 'needed' || only === 'quantity';
      const kept = partial && current && !current.deleted ? current : null;
      return withEntity(snapshot, 'listItem', {
        id,
        productId: String(body['productId']),
        quantity: kept && only === 'needed' ? kept.quantity : Number(body['quantity'] ?? 1),
        note: kept ? (kept.note ?? null) : ((body['note'] as string | undefined) ?? null),
        needed: kept && only === 'quantity' ? kept.needed : body['needed'] === true,
        deleted: body['deleted'] === true,
      });
    }
    case 'openPurchase':
      // As linhas da compra nascem no servidor; até ele responder, a compra aparece aberta e as linhas saem da lista.
      // Com outra compra já aberta no grupo, esta não aparece: o servidor só aceita uma, e é nela que tudo vai parar.
      return snapshot.purchases.has(id) || openPurchase(snapshot)
        ? snapshot
        : withEntity(snapshot, 'purchase', {
            id,
            status: 'open',
            budget: (body['budget'] as number | undefined) ?? null,
            fromList: body['fromList'] !== false,
            startedAt: new Date(operation.createdAt).toISOString(),
            deleted: false,
          });
    case 'budget': {
      const purchase = snapshot.purchases.get(id);
      return purchase
        ? withEntity(snapshot, 'purchase', {
            ...purchase,
            budget: (body['budget'] as number | undefined) ?? null,
          })
        : snapshot;
    }
    case 'purchaseItem': {
      // `only` diz o que a pessoa mudou ("peguei", o preço ou a quantidade); o resto fica como está, para o toque de
      // uma pessoa não apagar o preço que outra digitou. Na linha que nasce aqui, o que ela não mexeu entra neutro, como
      // no servidor.
      const current = snapshot.purchaseItems.get(id);
      const only = body['only'];
      const kept = current && !current.deleted ? current : null;
      const keepsPrice = only === 'picked' || only === 'quantity';
      const keepsPick = only === 'price' || only === 'quantity';
      // A promoção anda com o preço: muda junto com ele e some quando ele some (como no servidor).
      const unitPrice = keepsPrice
        ? (kept?.unitPrice ?? null)
        : ((body['unitPrice'] as number | undefined) ?? null);
      const promo = keepsPrice
        ? { regularPrice: kept?.regularPrice ?? null, promoNote: kept?.promoNote ?? null }
        : {
            regularPrice: (body['regularPrice'] as number | undefined) ?? null,
            promoNote: String(body['promoNote'] ?? '').trim() || null,
          };
      return withEntity(snapshot, 'purchaseItem', {
        id,
        purchaseId: operation.purchaseId ?? '',
        productId: String(body['productId']),
        quantity:
          only && only !== 'quantity' && kept ? kept.quantity : Number(body['quantity'] ?? 1),
        unitPrice,
        regularPrice: unitPrice === null ? null : promo.regularPrice,
        promoNote: unitPrice === null ? null : promo.promoNote,
        picked: keepsPick ? (kept?.picked ?? false) : body['picked'] === true,
        deleted: body['deleted'] === true,
      });
    }
    case 'closePurchase': {
      const purchase = snapshot.purchases.get(id);
      if (!purchase || purchase.status === 'closed') return snapshot;
      let next = withEntity(snapshot, 'purchase', {
        ...purchase,
        status: 'closed',
        totalPaid: Number(body['totalPaid'] ?? 0),
        store: (body['store'] as string | undefined) ?? null,
        closedAt: new Date(operation.createdAt).toISOString(),
      });
      // O que foi pego deixa de estar pendente na lista da casa.
      const picked = new Set(
        [...next.purchaseItems.values()]
          .filter((line) => line.purchaseId === id && line.picked && !line.deleted)
          .map((line) => line.productId),
      );
      for (const item of next.listItems.values()) {
        if (item.needed && !item.deleted && picked.has(item.productId)) {
          next = withEntity(next, 'listItem', { ...item, needed: false });
        }
      }
      return next;
    }
  }
}

/** O que a tela mostra: o retrato do servidor com as escritas pendentes por cima, na ordem em que foram feitas. */
export function project(server: Snapshot, pending: readonly PendingOperation[]): Snapshot {
  return pending.reduce(applyOperation, server);
}

/** Como o servidor compara nomes de produto: sem acento, sem caixa, espaços juntos. */
export function normalizeName(value: string): string {
  return value
    .trim()
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .normalize('NFC');
}

export function findProduct(snapshot: Snapshot, name: string): Product | undefined {
  const wanted = normalizeName(name);
  if (!wanted) return undefined;
  return [...snapshot.products.values()].find(
    (product) => !product.deleted && normalizeName(product.name) === wanted,
  );
}

/** Até `limit` produtos do grupo cujo nome contém o que foi digitado, os que começam por ele primeiro. */
export function suggestProducts(snapshot: Snapshot, text: string, limit = 4): readonly Product[] {
  const wanted = normalizeName(text);
  if (!wanted) return [];
  return [...snapshot.products.values()]
    .filter((product) => !product.deleted)
    .map((product) => ({ product, at: normalizeName(product.name).indexOf(wanted) }))
    .filter((match) => match.at >= 0 && normalizeName(match.product.name) !== wanted)
    .sort((a, b) => a.at - b.at || a.product.name.localeCompare(b.product.name))
    .slice(0, limit)
    .map((match) => match.product);
}

export interface ListRow {
  readonly item: ListItem;
  readonly product: Product;
}

export interface ListSection {
  readonly category: CategoryKey;
  readonly rows: readonly ListRow[];
}

/** Agrupa por categoria, na ordem dos corredores; dentro de cada uma, como `compare` mandar. */
export function byCategory<T>(
  rows: readonly T[],
  productOf: (row: T) => Product,
  compare: (a: T, b: T) => number,
): readonly { readonly category: CategoryKey; readonly rows: readonly T[] }[] {
  const groups = new Map<CategoryKey, T[]>();
  for (const row of rows) {
    const key = categoryOf(productOf(row));
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => categoryOrder(a) - categoryOrder(b))
    .map(([category, list]) => ({ category, rows: list.sort(compare) }));
}

/** A lista da casa: só o que "precisa", por categoria (na ordem dos corredores), em ordem alfabética. */
export function listSections(snapshot: Snapshot): readonly ListSection[] {
  const rows: ListRow[] = [];
  for (const item of snapshot.listItems.values()) {
    const product = snapshot.products.get(item.productId);
    if (!item.needed || item.deleted || !product || product.deleted) continue;
    rows.push({ item, product });
  }
  return byCategory(
    rows,
    (row) => row.product,
    (a, b) => a.product.name.localeCompare(b.product.name),
  );
}

/** Quantos itens a lista tem agora. */
export function neededCount(snapshot: Snapshot): number {
  let count = 0;
  for (const item of snapshot.listItems.values()) {
    const product = snapshot.products.get(item.productId);
    if (item.needed && !item.deleted && product && !product.deleted) count++;
  }
  return count;
}

export function openPurchase(snapshot: Snapshot): Purchase | undefined {
  return [...snapshot.purchases.values()].find(
    (purchase) => purchase.status === 'open' && !purchase.deleted,
  );
}

export function closedPurchases(snapshot: Snapshot): readonly Purchase[] {
  return [...snapshot.purchases.values()]
    .filter((purchase) => purchase.status === 'closed' && !purchase.deleted)
    .sort((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? ''));
}

/** O que se pagou da última vez por um produto, onde e quando. */
export interface LastPrice {
  readonly unitPrice: number;
  readonly store: string | null;
  readonly paidAt: string;
}

/**
 * O último preço pago por produto, pela regra do servidor (`LastPriceAsync`): linha pega e com preço de uma compra
 * fechada; vale a compra fechada por último e, no mesmo instante, a linha gravada por último. O id desempata o resto,
 * para a resposta não depender da ordem em que o feed chegou.
 */
export function lastPrices(snapshot: Snapshot): ReadonlyMap<string, LastPrice> {
  const latest = new Map<string, { price: LastPrice; line: PurchaseItem; order: number[] }>();
  for (const line of snapshot.purchaseItems.values()) {
    const purchase = snapshot.purchases.get(line.purchaseId);
    const unitPrice = line.unitPrice ?? null;
    if (purchase?.status !== 'closed' || purchase.deleted || !purchase.closedAt) continue;
    if (!line.picked || line.deleted || unitPrice === null) continue;
    // Em número, não em texto: o aparelho e o servidor escrevem a mesma hora de formas diferentes.
    const order = [
      Date.parse(purchase.closedAt),
      line.updatedAt ? Date.parse(line.updatedAt) : Number.MAX_VALUE,
    ];
    const best = latest.get(line.productId);
    const ahead =
      !best ||
      (order[0] - best.order[0] || order[1] - best.order[1] || (line.id > best.line.id ? 1 : -1)) >
        0;
    if (!ahead) continue;
    const price = { unitPrice, store: purchase.store ?? null, paidAt: purchase.closedAt };
    latest.set(line.productId, { price, line, order });
  }
  return new Map([...latest].map(([productId, { price }]) => [productId, price]));
}

/** Uma linha do modo mercado. `lineId` nulo: o produto está na lista mas ainda não tem linha na compra. */
export interface MarketRow {
  readonly lineId: string | null;
  readonly product: Product;
  readonly quantity: number;
  readonly unitPrice: number | null;
  readonly regularPrice: number | null;
  readonly promoNote: string | null;
  readonly picked: boolean;
}

/**
 * As linhas da compra aberta e, depois delas, o que entrou na lista da casa sem linha na compra (posto depois de a
 * compra começar, ou ainda esperando o servidor montar as linhas). O que foi tirado da compra fica só na lista. O que falta pegar vem antes do que já foi pego.
 */
export function marketRows(snapshot: Snapshot, purchase: Purchase): readonly MarketRow[] {
  const rows: MarketRow[] = [];
  const inPurchase = new Set<string>();
  for (const line of snapshot.purchaseItems.values()) {
    const product = snapshot.products.get(line.productId);
    if (line.purchaseId !== purchase.id || !product) continue;
    // A linha apagada também conta: o que foi tirado desta compra não volta pela lista.
    inPurchase.add(line.productId);
    if (line.deleted) continue;
    rows.push({
      lineId: line.id,
      product,
      quantity: line.quantity,
      unitPrice: line.unitPrice ?? null,
      regularPrice: line.regularPrice ?? null,
      promoNote: line.promoNote ?? null,
      picked: line.picked,
    });
  }
  // Compra começada do zero: a lista da casa não entra.
  const fromList = purchase.fromList !== false;
  for (const item of fromList ? snapshot.listItems.values() : []) {
    const product = snapshot.products.get(item.productId);
    if (!item.needed || item.deleted || !product || product.deleted) continue;
    if (inPurchase.has(item.productId)) continue;
    rows.push({
      lineId: null,
      product,
      quantity: item.quantity,
      unitPrice: null,
      regularPrice: null,
      promoNote: null,
      picked: false,
    });
  }
  return rows.sort(
    (a, b) =>
      Number(a.picked) - Number(b.picked) ||
      categoryOrder(categoryOf(a.product)) - categoryOrder(categoryOf(b.product)) ||
      a.product.name.localeCompare(b.product.name),
  );
}

export const cents = (value: number): number => Math.round(value * 100);

/** O que a promoção economizou nas linhas pegas: (preço normal - preço pago) x quantidade. */
export function pickedSavings(rows: readonly MarketRow[]): number {
  let total = 0;
  for (const row of rows) {
    if (
      row.picked &&
      row.unitPrice !== null &&
      row.regularPrice !== null &&
      row.regularPrice > row.unitPrice
    ) {
      total += cents(row.quantity * row.regularPrice) - cents(row.quantity * row.unitPrice);
    }
  }
  return total / 100;
}

/** As linhas de uma compra (fechada ou não), para o detalhe do histórico. */
export function purchaseLines(snapshot: Snapshot, purchaseId: string): readonly MarketRow[] {
  const rows: MarketRow[] = [];
  for (const line of snapshot.purchaseItems.values()) {
    const product = snapshot.products.get(line.productId);
    if (line.purchaseId !== purchaseId || line.deleted || !product) continue;
    rows.push({
      lineId: line.id,
      product,
      quantity: line.quantity,
      unitPrice: line.unitPrice ?? null,
      regularPrice: line.regularPrice ?? null,
      promoNote: line.promoNote ?? null,
      picked: line.picked,
    });
  }
  return rows.sort(
    (a, b) =>
      Number(b.picked) - Number(a.picked) ||
      categoryOrder(categoryOf(a.product)) - categoryOrder(categoryOf(b.product)) ||
      a.product.name.localeCompare(b.product.name),
  );
}

/** O total corrente: o que já foi pego e tem preço. Somado em centavos, para 0,1 + 0,2 não virar 0,30000000000000004. */
/** O total de uma linha (quantidade × preço), arredondado ao centavo como no total da compra. */
export function lineTotal(quantity: number, unitPrice: number): number {
  return cents(quantity * unitPrice) / 100;
}

export function pickedTotal(rows: readonly MarketRow[]): number {
  let total = 0;
  for (const row of rows) {
    if (row.picked && row.unitPrice !== null) total += cents(row.quantity * row.unitPrice);
  }
  return total / 100;
}

export interface BudgetState {
  /** Quanto falta para o teto (nunca negativo). */
  readonly left: number;
  /** Quanto passou do teto (zero enquanto cabe). */
  readonly over: number;
}

/** Como o total está em relação ao teto; `null` quando a compra não tem teto. */
export function budgetState(total: number, budget: number | null | undefined): BudgetState | null {
  if (budget === null || budget === undefined) return null;
  const difference = cents(budget) - cents(total);
  return { left: Math.max(difference, 0) / 100, over: Math.max(-difference, 0) / 100 };
}

/** O maior valor em dinheiro que o servidor aceita. */
export const MAX_MONEY = 9_999_999.99;

/**
 * Lê um valor em reais digitado ("12,5", "12.50"). Vazio é `undefined` (sem valor); texto que não é um valor aceito é
 * `null` (a tela não envia nada).
 */
export function parseMoney(text: string): number | undefined | null {
  const clean = text.trim().replace(/\s/g, '').replace(',', '.');
  if (clean === '') return undefined;
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const value = Number(clean);
  return value <= MAX_MONEY ? value : null;
}
