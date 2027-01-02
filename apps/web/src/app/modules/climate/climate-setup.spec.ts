import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CLIMATE_BRANDS } from './climate-brands';
import { ClimateSetup } from './climate-setup';

describe('ClimateSetup', () => {
  let fixture: ComponentFixture<ClimateSetup>;
  let el: HTMLElement;

  const clean = (node: Element | null | undefined) =>
    node?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const title = () => clean(el.querySelector('.step-title'));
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
  async function open(refused = false) {
    fixture = TestBed.createComponent(ClimateSetup);
    fixture.componentRef.setInput('refused', refused);
    el = fixture.nativeElement;
    document.body.append(el);
    await settle();
  }

  afterEach(() => fixture.destroy());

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
    expect([title(), count()]).toEqual(['Qual É a Marca?', 'Passo 1 de 4']);
    const seen: (string | null)[] = [];
    for (const name of ['LG', 'Continuar', 'Já Entrei']) {
      await press(name);
      expect(document.activeElement).toBe(el.querySelector('.step-title'));
      seen.push(title());
    }
    expect(seen).toEqual(['Deixe o Ar no App da LG', 'Entre no Site da LG', 'Crie um Token']);
    expect(count()).toBe('Passo 4 de 4');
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

  it('starts where a token is made when the saved one was refused, and says when it is done', async () => {
    await open(true);
    const finished = vi.fn<() => void>();
    fixture.componentInstance.finished.subscribe(finished);
    expect(title()).toBe('Crie um Token');
    await press('Continuar');
    expect(finished).toHaveBeenCalledOnce();
  });
});
