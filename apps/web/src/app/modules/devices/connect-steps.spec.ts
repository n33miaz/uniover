import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ConnectSteps } from './connect-steps';
import { CMD_OFFER } from './installer-offer';

describe('ConnectSteps', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideRouter([])] }));

  async function render(inputs: Record<string, unknown>) {
    const fixture = TestBed.createComponent(ConnectSteps);
    const all = { offer: CMD_OFFER, browser: 'chrome', ...inputs };
    for (const [name, value] of Object.entries(all)) fixture.componentRef.setInput(name, value);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const text = (selector: string) =>
      Array.from(el.querySelectorAll(selector)).map((n) =>
        n.textContent?.replace(/\s+/g, ' ').trim(),
      );
    return { fixture, el, text };
  }

  it.each([
    ['download', 'Espere o Download', 'Já Baixou'],
    ['open', 'Abra o Arquivo', 'Já Abri'],
    ['install', 'Instale o UniOver', 'O QR Apareceu'],
    ['approve', 'Aprove Este Computador', 'Já Aprovei'],
  ])('shows the %s step with one action that moves on', async (phase, title, action) => {
    const { fixture, el, text } = await render({ phase });
    let moved = 0;
    fixture.componentInstance.next.subscribe(() => moved++);
    expect(text('h1')).toEqual([title]);
    expect(text('.ui-btn.primary')).toEqual([action]);
    el.querySelector<HTMLButtonElement>('button.next')!.click();
    expect(moved).toBe(1);
  });

  it('offers the approval with the code to who may approve and watches the computers', async () => {
    const { fixture, el, text } = await render({
      phase: 'approve',
      signedIn: true,
      approver: true,
      canWatch: true,
      searching: true,
    });
    let asked = 0;
    fixture.componentInstance.approve.subscribe(() => asked++);
    expect(text('button')).toEqual(['Aprovar com o Código']);
    el.querySelector('button')!.click();
    expect(asked).toBe(1);
  });

  it('only moves the dots while the page is really looking', async () => {
    const pc = { id: 'pc-1', name: 'PC da Sala' };
    const { fixture, el, text } = await render({
      phase: 'approved',
      pc,
      signedIn: true,
      canWatch: true,
      searching: true,
    });
    expect(el.querySelector('.waiting')).not.toBeNull();
    expect(text('.lead')[0]).toContain('Esperando PC da Sala se conectar.');
    fixture.componentRef.setInput('searching', false);
    await fixture.whenStable();
    expect(el.querySelector('.waiting')).toBeNull();
    expect(text('.lead')).toEqual([]);
  });

  it('names the computer at the end, with one way forward', async () => {
    const { text } = await render({ phase: 'connected', pc: { id: 'pc-1', name: 'PC da Sala' } });
    expect(text('h1')).toEqual(['PC da Sala Está Conectado']);
    expect(text('.ui-btn')).toEqual(['Ver Dispositivos']);
  });
});
