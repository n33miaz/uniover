import { TestBed } from '@angular/core/testing';
import { UnsavedWork } from '../../core/pwa/unsaved-work';
import {
  FOUND,
  createFakeVacuumPlugin,
  nativeError,
  type FakeVacuumPlugin,
} from './fake-vacuum-plugin';
import { VacuumConnect } from './vacuum-connect';

const KEY = '0123456789abcdef';

/** An answer that the test gives when it wants. */
function later<T>() {
  let answer!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (answer = resolve));
  return { promise, answer };
}

describe('VacuumConnect', () => {
  let app: FakeVacuumPlugin;
  let fixture: ReturnType<typeof TestBed.createComponent<VacuumConnect>>;
  let el: HTMLElement;
  let left: ReturnType<typeof vi.fn<() => void>>;
  let connected: ReturnType<typeof vi.fn<(id: string) => void>>;

  const tick = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  };
  const text = (selector: string) =>
    el.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const button = (name: string) =>
    [...el.querySelectorAll('button')].find((node) => node.textContent!.trim() === name);
  const press = async (name: string) => {
    button(name)!.click();
    await tick();
  };
  const field = (selector: string) => el.querySelector<HTMLInputElement>(selector)!;
  const type = async (selector: string, value: string) => {
    field(selector).value = value;
    field(selector).dispatchEvent(new Event('input'));
    await tick();
  };
  const submit = async () => {
    const event = new Event('submit', { cancelable: true });
    el.querySelector('form')!.dispatchEvent(event);
    await tick();
    return event;
  };

  async function show() {
    fixture = TestBed.createComponent(VacuumConnect);
    el = fixture.nativeElement;
    left = vi.fn<() => void>();
    connected = vi.fn<(id: string) => void>();
    fixture.componentInstance.left.subscribe(left);
    fixture.componentInstance.connected.subscribe(connected);
    fixture.detectChanges();
    await tick();
  }
  async function choose() {
    await show();
    el.querySelector<HTMLButtonElement>('.found button')!.click();
    await tick();
  }
  async function keyForm() {
    await choose();
    await press('Já Tenho a Chave');
  }
  async function accessForm() {
    await choose();
    await press('Continuar');
    await press('Continuar');
  }

  beforeEach(() => {
    vi.useFakeTimers();
    app = createFakeVacuumPlugin();
    app.install();
  });
  afterEach(() => {
    fixture.destroy();
    app.remove();
    vi.useRealTimers();
  });

  it('counts the search down to zero and then says it is ending', async () => {
    app.discover.mockReturnValue(later<{ units: [] }>().promise);
    await show();

    await tick(19_000);
    expect(text('.left')).toBe('Faltam 1 s');
    await tick(5_000);
    expect(text('.left')).toBe('Terminando…');
  });

  it('tells that the person left, during the search and after it', async () => {
    const search = later<{ units: [] }>();
    app.discover.mockReturnValueOnce(search.promise);
    await show();
    await press('Cancelar');
    expect(left).toHaveBeenCalledTimes(1);

    search.answer({ units: [] });
    await tick();
    await press('Cancelar');
    expect(left).toHaveBeenCalledTimes(2);
    expect(connected).not.toHaveBeenCalled();
  });

  it('stops the countdown when closed in the middle of a search', async () => {
    const search = later<{ units: [] }>();
    app.discover.mockReturnValue(search.promise);
    await show();
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    fixture.destroy();
    search.answer({ units: [] });
    await vi.advanceTimersByTimeAsync(0);

    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives advice for an empty search, and only the reason for a failed one', async () => {
    app.discover.mockResolvedValueOnce({ units: [] });
    await show();
    expect(text('p.text')).toContain('Veja se ele está ligado');
    expect(el.querySelector('[role=alert]')).toBeNull();

    app.discover.mockRejectedValueOnce(nativeError('busy'));
    await press('Procurar de Novo');
    expect(text('[role=alert]')).toContain('Outra busca está terminando');
    expect(el.querySelector('p.text')).toBeNull();

    await press('Procurar de Novo');
    expect(el.querySelector('[role=alert]')).toBeNull();
    expect(text('h2')).toBe('Escolha o Robô');
  });

  it('goes back from the key to the preparation step', async () => {
    await keyForm();

    await press('Voltar');

    expect(text('h2')).toBe('Prepare o Robô');
    expect(text('.count')).toBe('Passo 1 de 3');
  });

  it('empties the secret and drops the failure when the person goes back', async () => {
    app.connect.mockRejectedValue(nativeError('not_paired'));
    await keyForm();
    await type('#vacuum-secret', KEY);
    await press('Conectar');
    await type('#vacuum-secret', 'abc');
    expect(el.querySelector('[role=alert]')).not.toBeNull();

    await press('Voltar');
    expect(el.querySelector('[role=alert]')).toBeNull();
    await press('Já Tenho a Chave');

    expect(field('#vacuum-secret').value).toBe('');
  });

  it('offers a new search only when the failure is an old search', async () => {
    app.connect.mockRejectedValue(nativeError('not_paired'));
    await keyForm();
    await type('#vacuum-secret', KEY);

    await press('Conectar');

    expect(el.querySelector('[role=alert]')).not.toBeNull();
    expect(button('Procurar de Novo')).toBeUndefined();
  });

  it('does not send a form that is not complete', async () => {
    await accessForm();
    await type('#vacuum-access-id', '   ');
    await type('#vacuum-secret', 'segredo-sintetico');

    const blankId = await submit();
    await type('#vacuum-access-id', 'projeto-1');
    await type('#vacuum-secret', '   ');
    await submit();

    expect(blankId.defaultPrevented).toBe(true);
    expect(app.connectByProject).not.toHaveBeenCalled();
  });

  it('sends the key without the spaces around it', async () => {
    await keyForm();
    await type('#vacuum-secret', `  ${KEY}  `);

    await press('Conectar');

    expect(app.connect).toHaveBeenCalledExactlyOnceWith({ id: FOUND.id, key: KEY });
    expect(connected).toHaveBeenCalledExactlyOnceWith('n1');
  });

  it('sends once while connecting, holding the way back', async () => {
    const answer = later<{ unit: { id: string; family: string; name: string } }>();
    app.connect.mockReturnValue(answer.promise);
    await keyForm();
    await type('#vacuum-secret', KEY);
    await press('Conectar');

    expect(button('Voltar')!.disabled).toBe(true);
    expect(text('[role=status]')).toBe('Conectando o robô');
    await type('#vacuum-secret', KEY);
    await submit();
    expect(app.connect).toHaveBeenCalledTimes(1);

    answer.answer({ unit: { id: 'n1', family: 'tuya', name: 'Smart 700' } });
    await tick();
    expect(text('[role=status]')).toBe('');
    expect(button('Voltar')!.disabled).toBe(false);
    expect(connected).toHaveBeenCalledExactlyOnceWith('n1');
  });

  it('says nothing of a connection that ends after it was closed', async () => {
    const answer = later<{ unit: { id: string; family: string; name: string } }>();
    app.connect.mockReturnValue(answer.promise);
    await keyForm();
    await type('#vacuum-secret', KEY);
    await press('Conectar');

    fixture.destroy();
    answer.answer({ unit: { id: 'n1', family: 'tuya', name: 'Smart 700' } });
    await vi.advanceTimersByTimeAsync(0);

    expect(connected).not.toHaveBeenCalled();
  });

  it('counts a typed access as unsaved work until it is closed', async () => {
    await accessForm();
    const work = TestBed.inject(UnsavedWork);
    expect(work.needsConfirmation()).toBe(false);

    await type('#vacuum-access-id', 'projeto-1');
    expect(work.needsConfirmation()).toBe(true);
    await type('#vacuum-access-id', '');
    await type('#vacuum-secret', 'segredo-sintetico');
    expect(work.needsConfirmation()).toBe(true);

    fixture.destroy();
    expect(work.needsConfirmation()).toBe(false);
  });
});
