import { EnvironmentInjector, InjectionToken, Injector } from '@angular/core';
import type { OfflineDb } from './offline-db';
import type { OutboxStore } from './outbox-store';
import type { SyncEngine } from './sync-engine';
import { AccountQueue, QUEUE_ACCOUNT, QUEUE_BOUND_ACCOUNT, QUEUE_READY, QueueAccountError } from './queue-account';

describe('queue account contracts', () => {
  it('exports distinct injection tokens with stable descriptions', () => {
    expect(QUEUE_ACCOUNT).toBeInstanceOf(InjectionToken);
    expect(QUEUE_ACCOUNT.toString()).toBe('InjectionToken QUEUE_ACCOUNT');
    expect(QUEUE_READY).toBeInstanceOf(InjectionToken);
    expect(QUEUE_READY.toString()).toBe('InjectionToken QUEUE_READY');
    expect(QUEUE_BOUND_ACCOUNT).toBeInstanceOf(InjectionToken);
    expect(QUEUE_BOUND_ACCOUNT.toString()).toBe('InjectionToken QUEUE_BOUND_ACCOUNT');
    expect(new Set([QUEUE_ACCOUNT, QUEUE_READY, QUEUE_BOUND_ACCOUNT]).size).toBe(3);
  });

  it('provides the account id and readiness promise independently', async () => {
    const ready = Promise.resolve();
    const injector = Injector.create({
      providers: [
        { provide: QUEUE_ACCOUNT, useValue: 'account-a' },
        { provide: QUEUE_READY, useValue: ready },
        { provide: QUEUE_BOUND_ACCOUNT, useValue: 'account-b' },
      ],
    });

    expect(injector.get(QUEUE_ACCOUNT)).toBe('account-a');
    expect(injector.get(QUEUE_BOUND_ACCOUNT)).toBe('account-b');
    expect(injector.get(QUEUE_READY)).toBe(ready);
    await expect(injector.get(QUEUE_READY)).resolves.toBeUndefined();
    injector.destroy();
  });

  it('defines the account queue contract with all required resources', () => {
    const injector = Injector.create({ providers: [] });
    const ready = Promise.resolve();
    const queue = {
      accountId: 'account-a',
      injector: injector as EnvironmentInjector,
      db: {} as OfflineDb,
      store: {} as OutboxStore,
      engine: {} as SyncEngine,
      ready,
    } satisfies AccountQueue;

    expect(queue).toMatchObject({ accountId: 'account-a', injector, ready });
    injector.destroy();
  });

  it('creates an Error with the queue account message and named type', () => {
    const error = new QueueAccountError();

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(QueueAccountError);
    expect(error.name).toBe('QueueAccountError');
    expect(error.message).toBe('A conta deste aparelho mudou: a escrita não foi guardada na fila.');
    expect(error.stack).toContain('QueueAccountError');
  });
});
