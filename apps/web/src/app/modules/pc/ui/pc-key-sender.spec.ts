import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { PcArmed } from '../data/pc-armed';
import { MAX_BATCHES_IN_FLIGHT, MAX_KEYS_IN_FLIGHT, PcInput } from '../data/pc-input';
import { PcStore } from '../data/pc-store';
import { createFakePcStore } from '../pc-test-kit';
import { PcKeySender } from './pc-key-sender';

describe('PcKeySender', () => {
  function setup(options: { v2?: boolean; phase?: 'ready' | 'offline' } = {}) {
    const store = createFakePcStore(options.phase ?? 'ready');
    if (options.v2) store.capabilities.set(['pc.key.v2']);
    TestBed.configureTestingModule({ providers: [{ provide: PcStore, useValue: store }] });
    const sender = TestBed.inject(PcKeySender);
    const input = TestBed.inject(PcInput);
    const armed = TestBed.inject(PcArmed);
    const diverged = vi.fn();
    input.onDiverge(diverged);
    // The first run of the account effect clears the armed keys: it has to be over before a test arms any.
    TestBed.tick();
    return { store, sender, input, armed, diverged };
  }

  /** Lets the input queue deliver what it can. */
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

  describe('press', () => {
    it.each(['ENTER', 'TAB'] as const)(
      'marks the text as diverged when %s is sent',
      async (key) => {
        const { sender, store, diverged } = setup();
        sender.press(key);
        await settle();
        expect(store.sendKey.mock.calls).toEqual([[key, []]]);
        expect(diverged).toHaveBeenCalledOnce();
      },
    );

    it.each(['ENTER', 'TAB'] as const)('leaves the text alone when %s is not sent', async (key) => {
      const { sender, store, diverged } = setup({ phase: 'offline' });
      sender.press(key);
      await settle();
      expect(store.sendKey).not.toHaveBeenCalled();
      expect(diverged).not.toHaveBeenCalled();
    });

    it('leaves the text alone for a key that does not change it', async () => {
      const { sender, store, diverged } = setup();
      sender.press('LEFT');
      await settle();
      expect(store.sendKey.mock.calls).toEqual([['LEFT', []]]);
      expect(diverged).not.toHaveBeenCalled();
    });
  });

  describe('repeat', () => {
    it('sends nothing and keeps the armed keys when the PC cannot receive', async () => {
      const { sender, store, armed, diverged } = setup({ v2: true, phase: 'offline' });
      armed.toggle('CTRL');
      sender.repeat('LEFT', 3);
      await settle();
      expect(store.sendKey).not.toHaveBeenCalled();
      expect([...armed.armed()]).toEqual(['CTRL']);
      expect(diverged).not.toHaveBeenCalled();
    });

    it('sends the presses in one request without touching the text', async () => {
      const { sender, store, diverged } = setup({ v2: true });
      sender.repeat('LEFT', 3);
      await settle();
      expect(store.sendKey.mock.calls).toEqual([['LEFT', [], { repeat: 3 }]]);
      expect(diverged).not.toHaveBeenCalled();
    });

    it('takes the armed keys and marks the text as diverged', async () => {
      const { sender, store, armed, diverged } = setup({ v2: true });
      armed.toggle('CTRL');
      armed.toggle('SHIFT');
      sender.repeat('LEFT', 3);
      await settle();
      expect(store.sendKey.mock.calls).toEqual([['LEFT', ['CTRL', 'SHIFT'], { repeat: 3 }]]);
      expect(armed.armed().size).toBe(0);
      expect(diverged).toHaveBeenCalledOnce();
    });
  });

  describe('busy', () => {
    it.each([
      ['one by one', false, MAX_KEYS_IN_FLIGHT],
      ['in batches', true, MAX_BATCHES_IN_FLIGHT],
    ])('is reached at the limit of unanswered requests, %s', (_, v2, limit) => {
      const { sender, store, input } = setup({ v2 });
      store.sendKey.mockImplementation(() => new Promise(() => undefined));
      expect(sender.batched()).toBe(v2);
      for (let sent = 0; sent < limit; sent++) {
        expect(sender.busy()()).toBe(false);
        sender.press('LEFT');
      }
      expect(input.pending).toBe(limit);
      expect(sender.busy()()).toBe(true);
    });

    it('takes the limit of batches once the PC turns out to know them', () => {
      const { sender, store } = setup();
      store.sendKey.mockImplementation(() => new Promise(() => undefined));
      sender.press('LEFT');
      expect(sender.busy()()).toBe(false);
      store.capabilities.set(['pc.key.v2']);
      expect(sender.busy()()).toBe(true);
    });
  });
});
