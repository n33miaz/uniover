import { TestBed } from '@angular/core/testing';
import { setup, signIn } from './pc-store-test-kit';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('PcStore commands that give up because the account changed', () => {
  afterEach(() => localStorage.clear());

  it('an UP already waiting in the queue is dropped when the account changed before its turn, with no notice and no re-read of the state', async () => {
    const { store, api, availability } = setup();
    signIn('conta-a');
    TestBed.tick();
    await store.toggleDrag();
    expect(store.dragging()).toBe(true);
    api.click.mockClear();
    availability.refresh.mockClear();

    // Algo na frente da fila segura a vez do UP (um pedido anterior ainda em voo).
    let finishHead: () => void = () => undefined;
    void (
      store as unknown as { drag: { queueButton(task: () => Promise<void>): Promise<void> } }
    ).drag.queueButton(
      () =>
        new Promise<void>((resolve) => {
          finishHead = resolve;
        }),
    );
    const releasing = store.release();
    await flush();
    signIn('conta-b');
    TestBed.tick();
    finishHead();
    await releasing;
    await flush();

    expect(api.click).not.toHaveBeenCalled();
    expect(store.notice()).toBeNull();
    expect(availability.refresh).not.toHaveBeenCalled();
  });

  it('a DOWN waiting in the queue gives up the same way', async () => {
    const { store, api, availability } = setup();
    signIn('conta-a');
    TestBed.tick();
    let finishHead: () => void = () => undefined;
    void (
      store as unknown as { drag: { queueButton(task: () => Promise<void>): Promise<void> } }
    ).drag.queueButton(
      () =>
        new Promise<void>((resolve) => {
          finishHead = resolve;
        }),
    );
    const starting = store.startDrag();
    await flush();
    signIn('conta-b');
    TestBed.tick();
    finishHead();
    await starting;
    await flush();
    expect(api.click).not.toHaveBeenCalled();
    expect(store.notice()).toBeNull();
    expect(availability.refresh).not.toHaveBeenCalled();
    expect(store.dragging()).toBe(false);
  });
});

describe('PcStore heartbeat and the account', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it('a tick never goes out when the session is already another account (before the store noticed)', async () => {
    const { store, api } = setup();
    signIn('conta-a');
    TestBed.tick();
    await store.toggleDrag();
    // Sem esperar o efeito da troca de conta: logo depois de entrar com a outra, o botão ainda consta como apertado, e é a
    // conferência do próprio sinal que o impede de ir para o PC errado.
    signIn('conta-b');
    expect(store.dragging()).toBe(true);
    await (store as unknown as { beat(): Promise<void> }).beat();
    expect(api.pointer).not.toHaveBeenCalled();
  });
});

describe('PcStore when the account changes', () => {
  afterEach(() => localStorage.clear());

  /** Um pedido de movimento que só termina quando o teste manda. */
  function hangingPointer(api: ReturnType<typeof setup>['api']) {
    let finish: () => void = () => undefined;
    api.pointer.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    return () => finish();
  }

  it('a movement scheduled by one account never leaves after the next person signed in', async () => {
    const { store, api } = setup();
    signIn('conta-a');
    TestBed.tick();
    const finish = hangingPointer(api);

    store.movePointer(10, 0, 16); // sai já e fica em voo
    store.movePointer(20, 0, 16); // fica esperando atrás dele
    expect(api.pointer).toHaveBeenCalledTimes(1);

    signIn('conta-b');
    TestBed.tick();
    finish();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(api.pointer).toHaveBeenCalledTimes(1);

    // E o store segue utilizável para a pessoa nova.
    store.movePointer(5, 0, 16);
    await flush();
    expect(api.pointer).toHaveBeenCalledTimes(2);
  });

  it('a movement still waiting is dropped even before the effect noticed the change', async () => {
    const { store, api } = setup();
    signIn('conta-a');
    TestBed.tick();
    const finish = hangingPointer(api);
    store.movePointer(10, 0, 16);
    store.movePointer(20, 0, 16);

    signIn('conta-b'); // sem `TestBed.tick()`: quem barra é a conferência na hora de enviar
    finish();
    await new Promise((resolve) => setTimeout(resolve, 80));

    expect(api.pointer).toHaveBeenCalledTimes(1);
  });

  it('an active drag does not carry over: the next toggle presses, it does not release (the UP of the old one went before the switch)', async () => {
    const { store, api } = setup();
    signIn('conta-a');
    TestBed.tick();
    await store.toggleDrag();
    expect(store.dragging()).toBe(true);

    signIn('conta-b');
    TestBed.tick();
    expect(store.dragging()).toBe(false);

    await store.toggleDrag();
    expect(api.click.mock.calls).toEqual([
      ['LEFT', 'DOWN'],
      ['LEFT', 'DOWN'],
    ]);
    expect(store.dragging()).toBe(true);
  });

  it('a click that was waiting for the movement of another account is not sent', async () => {
    const { store, api } = setup();
    signIn('conta-a');
    TestBed.tick();
    const finish = hangingPointer(api);
    store.movePointer(10, 0, 16);

    const clicking = store.click('LEFT');
    await flush();
    signIn('conta-b');
    finish();

    expect((await clicking)?.kind).toBe('unavailable');
    expect(api.click).not.toHaveBeenCalled();
  });

  it('a drag that finished after the change does not mark the new account as dragging', async () => {
    const { store, api } = setup();
    signIn('conta-a');
    TestBed.tick();
    let finish: () => void = () => undefined;
    api.click.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const dragging = store.toggleDrag();
    await flush();
    signIn('conta-b');
    TestBed.tick();
    finish();
    await dragging;
    expect(store.dragging()).toBe(false);
  });
});
