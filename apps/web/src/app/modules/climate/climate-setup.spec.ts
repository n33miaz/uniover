import { ComponentFixture, TestBed } from '@angular/core/testing';
import { UnsavedWork } from '../../core/pwa/unsaved-work';
import { CLIMATE_BRANDS } from './climate-brands';
import { ClimateSetup } from './climate-setup';
import type { ClimateFailure } from './climate-store';
import { makeUnit } from './climate-test-kit';

const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const setClipboard = (readText?: () => Promise<string>) =>
  Object.defineProperty(navigator, 'clipboard', {
    value: readText && { readText },
    configurable: true,
  });

describe('ClimateSetup', () => {
  let fixture: ComponentFixture<ClimateSetup>;
  let el: HTMLElement;
  const connect = vi.fn<(token: string) => Promise<ClimateFailure | null>>();

  const clean = (node: Element | null | undefined) =>
    node?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const title = () => clean(el.querySelector('.step-title'));
  const alert = () => clean(el.querySelector('[role=alert]'));
  const field = () => el.querySelector<HTMLInputElement>('#climate-token')!;
  const scene = () => el.querySelector<HTMLElement>('app-climate-setup-scene')!;
  const button = (name: string) =>
    [...el.querySelectorAll<HTMLButtonElement>('button')].find(
      (node) => (node.getAttribute('aria-label') ?? clean(node)) === name,
    );
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const press = async (name: string) => {
    button(name)!.click();
    await settle();
  };
  const type = async (text: string) => {
    field().value = text;
    field().dispatchEvent(new Event('input'));
    await settle();
  };

  async function open(refused = false) {
    fixture = TestBed.createComponent(ClimateSetup);
    fixture.componentRef.setInput('connect', connect);
    fixture.componentRef.setInput('refused', refused);
    el = fixture.nativeElement;
    document.body.append(el);
    await settle();
  }

  /** From the brand to the field of the token. */
  async function openPaste() {
    await open();
    for (const name of ['LG', 'Continuar', 'Já Entrei', 'Continuar']) await press(name);
    expect(title()).toBe('Cole o Token');
  }

  beforeEach(() => {
    connect.mockReset().mockResolvedValue(null);
    setClipboard();
  });
  afterEach(() => {
    fixture.destroy();
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('shows every brand, and only the one that connects is a button', async () => {
    await open();
    expect([...el.querySelectorAll('button')].map(clean)).toEqual(['LG']);
    const list = el.querySelector('.brands')!;
    expect(clean(el.querySelector(`#${list.getAttribute('aria-labelledby')}`))).toBe('Em Breve');
    expect([...list.children].map(clean)).toEqual(
      CLIMATE_BRANDS.filter(({ ready }) => !ready).map(({ name }) => name),
    );
  });

  it('goes through the steps and back, counts them and takes the focus to each title', async () => {
    await open();
    expect(document.activeElement).toBe(document.body);
    const count = () => clean(el.querySelector('[aria-live]'));
    expect([title(), count()]).toEqual(['Qual É a Marca?', 'Passo 1 de 6']);
    const seen: (string | null)[] = [];
    const drawn = [scene().dataset['scene']];
    for (const name of ['LG', 'Continuar', 'Já Entrei', 'Continuar']) {
      await press(name);
      expect(document.activeElement).toBe(el.querySelector('.step-title'));
      seen.push(title());
      drawn.push(scene().dataset['scene']);
    }
    expect(seen).toEqual([
      'Deixe o Ar no App da LG',
      'Entre no Site da LG',
      'Crie um Token',
      'Cole o Token',
    ]);
    expect(drawn).toEqual(['brand', 'app', 'site', 'create', 'paste']);
    expect(count()).toBe('Passo 5 de 6');
    for (const name of [...seen.reverse().slice(1), 'Qual É a Marca?']) {
      await press('Voltar');
      expect(title()).toBe(name);
    }
    expect(button('Voltar')).toBeUndefined();
  });

  it('opens the site of LG apart, and then offers to go on', async () => {
    await open();
    await press('LG');
    await press('Continuar');
    const link = el.querySelector('a')!;
    const main = () => clean(el.querySelector('.foot .primary'));
    expect([link.href, link.target, link.rel]).toEqual([
      'https://connect-pat.lgthinq.com/',
      '_blank',
      'noopener noreferrer',
    ]);
    expect(main()).toBe('Abrir o Site');
    link.addEventListener('click', (event) => event.preventDefault());
    link.click();
    await settle();
    expect(title()).toBe('Entre no Site da LG');
    expect(main()).toBe('Já Entrei');
  });

  it('asks for no country', async () => {
    await openPaste();
    expect(el.querySelectorAll('input')).toHaveLength(1);
  });

  it('keeps the token hidden, as unsaved work, and through the steps', async () => {
    await openPaste();
    const work = TestBed.inject(UnsavedWork);
    expect([field().type, field().autocomplete]).toEqual(['password', 'off']);
    expect(button('Conectar')!.disabled).toBe(true);
    await type('   ');
    expect(button('Conectar')!.disabled).toBe(true);
    await type('synthetic-token');
    expect(work.reasons()).toEqual(['form']);
    await press('Voltar');
    await press('Continuar');
    expect(field().value).toBe('synthetic-token');
    fixture.destroy();
    expect(work.hasUnsaved()).toBe(false);
  });

  it('pastes inside the tap, and leaves the field ready when the phone refuses', async () => {
    const read = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('denied'));
    setClipboard(read.mockResolvedValue(' copied-token '));
    await openPaste();
    await press('Colar');
    expect(document.activeElement).toBe(field());
    expect(field().value).toBe('');
    await press('Colar');
    expect(field().value).toBe('copied-token');
  });

  it('offers no paste button where the page cannot read the clipboard', async () => {
    await openPaste();
    expect(button('Colar')).toBeUndefined();
  });

  it('sends the trimmed token once and shows the units found', async () => {
    let finish: (failure: ClimateFailure | null) => void = () => undefined;
    connect.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const finished = vi.fn<() => void>();
    await openPaste();
    fixture.componentInstance.finished.subscribe(finished);
    await type('  synthetic-token  ');
    const form = el.querySelector('form')!;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(connect).toHaveBeenCalledExactlyOnceWith('synthetic-token');
    expect(button('Conectando…')!.disabled).toBe(true);
    expect([scene().dataset['scene'], scene().matches('.refused')]).toEqual(['link', false]);

    fixture.componentRef.setInput('units', [makeUnit('Sala'), makeUnit('Quarto')]);
    finish(null);
    await settle();
    expect(title()).toBe('Ar Conectado');
    expect(scene().dataset['scene']).toBe('done');
    expect([...el.querySelectorAll('.found li')].map(clean)).toEqual(['Sala', 'Quarto']);
    expect(button('Voltar')).toBeUndefined();
    expect(TestBed.inject(UnsavedWork).hasUnsaved()).toBe(false);
    expect(finished).not.toHaveBeenCalled();
    await press('Abrir o Controle');
    expect(finished).toHaveBeenCalledOnce();
  });

  it('says beside the field that the token is refused, until the person types again', async () => {
    connect.mockResolvedValue({ kind: 'climate-token-refused', text: 'Recusado.' });
    await openPaste();
    await type('synthetic-token');
    await press('Conectar');
    expect([title(), alert(), field().value]).toEqual([
      'Cole o Token',
      'Recusado.',
      'synthetic-token',
    ]);
    expect([scene().dataset['scene'], scene().matches('.refused')]).toEqual(['link', true]);
    await press('Criar Outro Token');
    expect([title(), alert()]).toEqual(['Crie um Token', null]);
    expect(scene().dataset['scene']).toBe('create');
    await press('Continuar');
    expect(alert()).toBe('Recusado.');
    await type('another-token');
    expect(alert()).toBeNull();
    expect(button('Criar Outro Token')).toBeUndefined();
  });

  it('takes pending terms to the step of the app, and comes back with the token', async () => {
    connect.mockResolvedValue({ kind: 'climate-terms-pending', text: 'Aceite os termos.' });
    await openPaste();
    await type('synthetic-token');
    await press('Conectar');
    expect([title(), alert()]).toEqual(['Deixe o Ar no App da LG', 'Aceite os termos.']);
    expect(scene().matches('.missing')).toBe(true);
    await press('Continuar');
    expect([title(), field().value]).toEqual(['Cole o Token', 'synthetic-token']);
  });

  it('shows any other failure beside the field, without asking for another token', async () => {
    connect.mockResolvedValue({ kind: 'climate-maker-failed', text: 'Sem resposta.' });
    await openPaste();
    await type('synthetic-token');
    await press('Conectar');
    expect([title(), alert()]).toEqual(['Cole o Token', 'Sem resposta.']);
    expect(scene().dataset['scene']).toBe('paste');
    expect(button('Criar Outro Token')).toBeUndefined();
  });
});
