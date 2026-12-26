import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router, provideRouter } from '@angular/router';
import { createFakeTvPlugin } from '../data/transport/fake-tv-plugin';
import { TvAddApi } from '../data/tv-add-api';
import { TvStore } from '../data/tv-store';
import { FakeTvStore, createFakeTvStore } from '../tv-test-kit';
import { TvAddFlow } from '../ui/tv-add-flow';
import { TvPanel } from '../ui/tv-panel';
import { SetupGuidePage } from './setup-guide.page';

describe('SetupGuidePage', () => {
  const pcs = vi.fn<TvAddApi['pcs']>();
  let store: FakeTvStore;

  beforeEach(() => {
    pcs.mockReset().mockResolvedValue([]);
    store = createFakeTvStore();
  });
  afterEach(() => createFakeTvPlugin().remove());

  async function render() {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TvStore, useValue: store },
        { provide: TvAddApi, useValue: { pcs } },
      ],
    });
    const fixture = TestBed.createComponent(SetupGuidePage);
    fixture.detectChanges();
    await fixture.whenStable();
    return fixture;
  }

  it('guides the owner through the actual PC and TV approval flow', async () => {
    const fixture = await render();
    const root = fixture.nativeElement as HTMLElement;
    const next = () => root.querySelector<HTMLButtonElement>('.steps .primary')!.click();

    // O título da tela é o da casca, uma vez só.
    expect(root.querySelector('h2')?.textContent?.trim()).toBe('Prepare o Computador');
    expect(root.querySelector('a[href="/ajustes/dispositivos"]')).not.toBeNull();
    next();
    await fixture.whenStable();
    expect(root.textContent).toContain('escaneie o QR');
    expect(root.textContent).toContain('baixe o uniover');
    expect(root.textContent).not.toContain('conector');
    expect(root.querySelector('a[href="/conectar"]')).not.toBeNull();
    next();
    await fixture.whenStable();
    expect(root.textContent).toContain('Ela deve aparecer no controle');
    expect(root.querySelector('a[href="/ajustes/sistema"]')).not.toBeNull();
    // Ligar pelo celular: os ajustes da Android TV, só o caminho no menu (o app não grava nada na TV).
    expect(root.querySelector('.wake summary')?.textContent?.trim()).toBe(
      'Para ligar pelo celular',
    );
    const wake = (root.querySelector('.wake p')?.textContent ?? '').replace(/\s+/g, ' ');
    expect(wake).toContain('Rede e Internet > Networked standby');
    expect(wake).toContain('Energia > Quick Start e Screenless service');
  });

  const text = (element: Element | null | undefined) =>
    (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const add = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLButtonElement>('.step button')].find(
      (button) => text(button) === 'Conectar nova TV',
    );

  it('in a browser starts with the computer, and the Android app is the alternative', async () => {
    const root: HTMLElement = (await render()).nativeElement;
    expect(text(root.querySelector('h2'))).toBe('Prepare o Computador');
    expect(text(root.querySelector('.step > p'))).toContain('No navegador e no iPhone');
    const other = root.querySelector('.alternative')!;
    expect(text(other.querySelector('summary'))).toBe('Não tenho computador para deixar ligado');
    expect(text(other.querySelector('p'))).toContain('Use o app no Android');
    expect(other.querySelector('a')?.getAttribute('href')).toBe('/instalar');
    expect(text(root)).not.toContain('não conecta este controle');
    expect(add(root)).toBeUndefined();
  });

  it('in the Android app starts without a computer, which is the alternative', async () => {
    createFakeTvPlugin().install();
    const fixture = await render();
    const root: HTMLElement = fixture.nativeElement;
    expect(text(root.querySelector('h2'))).toBe('Conecte pelo Celular');
    expect(text(root.querySelector('.step > p'))).toContain('mesmo Wi-Fi da TV');
    const other = root.querySelector('.alternative')!;
    expect(text(other.querySelector('summary'))).toBe('Prefiro usar um computador');
    expect(other.querySelector('a')?.getAttribute('href')).toBe('/ajustes/dispositivos');
    expect(root.querySelector('a[href="/instalar"]')).toBeNull();
    // Uma ação principal só.
    expect([...root.querySelectorAll('.ui-btn.primary')].map(text)).toEqual(['Conectar nova TV']);

    add(root)!.click();
    await fixture.whenStable();
    expect(root.querySelector('dialog app-tv-add-flow')).not.toBeNull();
    expect(pcs).toHaveBeenCalledTimes(1);
  });

  it('goes to the remote when the TV is connected, and stays on the guide when the person gives up', async () => {
    createFakeTvPlugin().install();
    const fixture = await render();
    const root: HTMLElement = fixture.nativeElement;
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const open = async () => {
      add(root)!.click();
      await fixture.whenStable();
    };
    await open();
    fixture.debugElement.query(By.directive(TvPanel)).componentInstance.close();
    await fixture.whenStable();
    expect(root.querySelector('dialog')).toBeNull();
    expect(navigate).not.toHaveBeenCalled();

    await open();
    fixture.debugElement.query(By.directive(TvAddFlow)).componentInstance.finished.emit();
    await fixture.whenStable();
    expect(root.querySelector('dialog')).toBeNull();
    expect(navigate).toHaveBeenCalledWith('/tv');
  });

  it('has a way back only when there is a step before', async () => {
    const fixture = await render();
    const root: HTMLElement = fixture.nativeElement;
    const steps = () => [...root.querySelectorAll('.steps .ui-btn')].map(text);
    expect(steps()).toEqual(['Próximo']);
    root.querySelector<HTMLButtonElement>('.steps .primary')!.click();
    await fixture.whenStable();
    expect(steps()).toEqual(['Voltar', 'Próximo']);
  });

  it('offers the three Remote Service checks without claiming automatic diagnosis', async () => {
    const fixture = await render();
    const root = fixture.nativeElement as HTMLElement;
    for (let step = 0; step < 3; step++) {
      root.querySelector<HTMLButtonElement>('.steps .primary')!.click();
      await fixture.whenStable();
    }

    expect(
      Array.from(root.querySelectorAll('.diagnostics summary')).map((item) => item.textContent),
    ).toEqual(['Serviço Desatualizado', 'Serviços Parados', 'Caixa de TV']);
    expect(root.textContent).toContain('não consegue determinar sozinho');
    // Uma saída só no último passo.
    expect(
      Array.from(root.querySelectorAll('a[href="/tv"]')).map((link) => link.textContent?.trim()),
    ).toEqual(['Concluir']);
  });
});
