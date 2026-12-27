import { LastPrices } from './shopping-last-prices';
import {
  emptySnapshot,
  type Product,
  type Purchase,
  type PurchaseItem,
  type Snapshot,
} from './shopping-model';

function produto(id: string): Product {
  return { id, name: `Produto ${id}`, section: '', deleted: false };
}

function compra(id: string): Purchase {
  return { id, status: 'open', deleted: false };
}

function linhaDaCompra(compraId: string, productId: string): PurchaseItem {
  return {
    id: `li-${productId}`,
    purchaseId: compraId,
    productId,
    quantity: 1,
    picked: false,
    deleted: false,
  };
}

function snapshotComCompraAberta(compraId: string, produtos: readonly string[]): Snapshot {
  const products = new Map<string, Product>();
  const purchaseItems = new Map<string, PurchaseItem>();
  for (const id of produtos) {
    products.set(id, produto(id));
    purchaseItems.set(linhaDaCompra(compraId, id).id, linhaDaCompra(compraId, id));
  }
  return {
    products,
    listItems: new Map(),
    purchases: new Map([[compraId, compra(compraId)]]),
    purchaseItems,
  };
}

function servidor(tabela: ReadonlyMap<string, number | null>) {
  const chamados: string[] = [];
  return {
    chamados,
    lastPrice: async (id: string): Promise<number | null> => {
      chamados.push(id);
      return tabela.get(id) ?? null;
    },
  };
}

describe('LastPrices', () => {
  it('sem compra aberta não consulta nada', async () => {
    const preços = new LastPrices();
    const { lastPrice } = servidor(new Map());

    await preços.refresh(emptySnapshot(), lastPrice);

    expect(preços.prices()).toEqual(new Map());
  });

  it('consulta o preço de cada produto da compra aberta, uma vez só', async () => {
    const preços = new LastPrices();
    const { lastPrice, chamados } = servidor(
      new Map([
        ['p1', 4.5],
        ['p2', 2.3],
      ]),
    );
    const snapshot = snapshotComCompraAberta('c1', ['p1', 'p2']);

    await preços.refresh(snapshot, lastPrice);

    expect(preços.prices()).toEqual(
      new Map([
        ['p1', 4.5],
        ['p2', 2.3],
      ]),
    );
    expect(chamados).toEqual(['p1', 'p2']);
  });

  it('compra igual não consulta de novo', async () => {
    const preços = new LastPrices();
    const { lastPrice, chamados } = servidor(new Map([['p1', 4.5]]));
    const snapshot = snapshotComCompraAberta('c1', ['p1']);

    await preços.refresh(snapshot, lastPrice);
    await preços.refresh(snapshot, lastPrice);

    expect(preços.prices()).toEqual(new Map([['p1', 4.5]]));
    expect(chamados).toEqual(['p1']);
  });

  it('compra nova consulta de novo', async () => {
    const preços = new LastPrices();
    const { lastPrice, chamados } = servidor(new Map([['p1', 4.5]]));
    const primeiro = snapshotComCompraAberta('c1', ['p1']);
    const segundo = snapshotComCompraAberta('c2', ['p1']);

    await preços.refresh(primeiro, lastPrice);
    await preços.refresh(segundo, lastPrice);

    expect(chamados).toEqual(['p1', 'p1']);
  });

  it('falha de um produto não quebra os outros', async () => {
    const preços = new LastPrices();
    const chamados: string[] = [];
    const lastPrice = async (id: string): Promise<number | null> => {
      chamados.push(id);
      if (id === 'p2') throw new Error('fora do ar');
      return 4.5;
    };
    const snapshot = snapshotComCompraAberta('c1', ['p1', 'p2']);

    await preços.refresh(snapshot, lastPrice);

    expect(preços.prices()).toEqual(new Map([['p1', 4.5]]));
    expect(chamados).toEqual(['p1', 'p2']);
  });

  it('preço nulo não é guardado', async () => {
    const preços = new LastPrices();
    const { lastPrice, chamados } = servidor(new Map([['p1', null]]));
    const snapshot = snapshotComCompraAberta('c1', ['p1']);

    await preços.refresh(snapshot, lastPrice);

    expect(preços.prices()).toEqual(new Map());
    expect(chamados).toEqual(['p1']);
  });

  it('após fechar a tela, nada de novo é escrito no mapa', async () => {
    const preços = new LastPrices();
    preços.close();
    const { lastPrice } = servidor(new Map([['p1', 4.5]]));
    const snapshot = snapshotComCompraAberta('c1', ['p1']);

    await preços.refresh(snapshot, lastPrice);

    expect(preços.prices()).toEqual(new Map());
  });

  it('reset faz consultar de novo a mesma compra', async () => {
    const preços = new LastPrices();
    const { lastPrice, chamados } = servidor(new Map([['p1', 4.5]]));
    const snapshot = snapshotComCompraAberta('c1', ['p1']);

    await preços.refresh(snapshot, lastPrice);
    preços.reset();
    await preços.refresh(snapshot, lastPrice);

    expect(chamados).toEqual(['p1', 'p1']);
  });
});
