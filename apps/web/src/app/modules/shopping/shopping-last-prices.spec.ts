import { LastPrices } from './shopping-last-prices';
import { applyChanges, emptySnapshot } from './shopping-model';

describe('LastPrices', () => {
  it('asks the server for no price, however many products the open purchase has', async () => {
    const snapshot = applyChanges(emptySnapshot(), [
      {
        sequence: 1,
        entityType: 'purchase',
        entityId: 'now',
        payload: { status: 'open', deleted: false },
      },
      ...Array.from({ length: 30 }, (_, index) => [
        {
          sequence: 2 * index + 2,
          entityType: 'product',
          entityId: `p${index}`,
          payload: { name: `Produto ${index}`, section: '', deleted: false },
        },
        {
          sequence: 2 * index + 3,
          entityType: 'purchaseItem',
          entityId: `l${index}`,
          payload: {
            purchaseId: 'now',
            productId: `p${index}`,
            quantity: 1,
            picked: false,
            deleted: false,
          },
        },
      ]).flat(),
    ]);
    const asked: string[] = [];

    await new LastPrices().refresh(snapshot, async (id) => {
      asked.push(id);
      return 4.5;
    });

    expect(asked).toHaveLength(0);
  });
});
