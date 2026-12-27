import type { Change } from './shopping-model';
import { GroupOthers } from './shopping-store-others';

function member(entityId: string, payload: Record<string, unknown> | null): Change {
  return { sequence: 1, entityType: 'member', entityId, payload };
}

const guest = member('guest', { isOwner: false, deleted: false });
const guestLeft = member('guest', { isOwner: false, deleted: true });

describe('GroupOthers', () => {
  it('starts with nobody else in the group', () => {
    const others = new GroupOthers();

    expect(others.shared()).toBe(false);
    expect(others.unknown).toBe(false);
  });

  it('reads the people kept on the phone', () => {
    const others = new GroupOthers();
    others.load({ value: '["u1","u2"]' }, 7);

    expect(others.shared()).toBe(true);
    expect(others.unknown).toBe(false);
    expect([...others.after([])]).toEqual(['u1', 'u2']);
  });

  it.each([12, 'not json', '{"u1":true}', '[1,null]'])('reads %j as nobody', (value) => {
    const others = new GroupOthers();
    others.load({ value }, 7);

    expect(others.shared()).toBe(false);
    expect(others.unknown).toBe(false);
  });

  it('does not know the people only when the feed was read without keeping them', () => {
    const others = new GroupOthers();

    others.load(undefined, 0);
    expect(others.unknown).toBe(false);
    others.load(undefined, 7);
    expect(others.unknown).toBe(true);
  });

  it('follows who enters and leaves, except the owner and other records', () => {
    const others = new GroupOthers();
    others.load({ value: '["guest"]' }, 7);

    const next = others.after([
      guestLeft,
      member('owner', { isOwner: true }),
      member('empty', null),
      { ...member('rice', { name: 'Arroz' }), entityType: 'product' },
      member('friend', { isOwner: false }),
    ]);

    expect([...next]).toEqual(['friend']);
  });

  it('changes what the screen sees only when the page is kept', () => {
    const others = new GroupOthers();
    const next = others.after([guest]);
    expect(others.shared()).toBe(false);

    others.keep(next);
    expect(others.shared()).toBe(true);
  });

  it('recalls the people from the start of the feed, page by page, and saves them', async () => {
    const others = new GroupOthers();
    others.load(undefined, 7);
    const asked: number[] = [];
    const saved: string[] = [];

    await others.recall(
      async (after) => {
        asked.push(after);
        return after === 0
          ? { items: [guest, member('friend', {})], nextCursor: 4, hasMore: true }
          : { items: [guestLeft], nextCursor: 7, hasMore: false };
      },
      async (ids) => saved.push(ids),
    );

    expect(asked).toEqual([0, 4]);
    expect(saved).toEqual(['["friend"]']);
    expect(others.shared()).toBe(true);
    expect(others.unknown).toBe(false);
  });

  it('still does not know the people when saving them fails', async () => {
    const others = new GroupOthers();
    others.load(undefined, 7);

    await expect(
      others.recall(
        async () => ({ items: [guest], nextCursor: 7, hasMore: false }),
        () => Promise.reject(new Error('disk full')),
      ),
    ).rejects.toThrow('disk full');

    expect(others.shared()).toBe(false);
    expect(others.unknown).toBe(true);
  });

  it('forgets the people of the previous group', () => {
    const others = new GroupOthers();
    others.load({ value: '["guest"]' }, 7);

    others.reset();

    expect(others.shared()).toBe(false);
    expect([...others.after([])]).toEqual([]);
  });
});
