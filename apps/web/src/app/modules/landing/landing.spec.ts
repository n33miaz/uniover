import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { LandingPage } from './landing.page';
import { PcScene } from './pc-scene';
import { TrainingScene } from './training-scene';
import { TvScene } from './tv-scene';

const host = (fixture: ComponentFixture<unknown>) => fixture.nativeElement as HTMLElement;
const status = (fixture: ComponentFixture<unknown>) =>
  host(fixture).querySelector('[role=status]')!.textContent!.trim();

async function press(fixture: ComponentFixture<unknown>, target: Element, ...keys: string[]) {
  for (const key of keys) {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  }
  await fixture.whenStable();
}

/** O navegador de teste não tem observador: cada teste diz quando a cena entra e sai da tela. */
let setVisible: (visible: boolean) => void;

beforeEach(() => {
  const observers: ((entries: { isIntersecting: boolean }[]) => void)[] = [];
  setVisible = (isIntersecting) => observers.forEach((notify) => notify([{ isIntersecting }]));
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(notify: (entries: { isIntersecting: boolean }[]) => void) {
        observers.push(notify);
      }
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  TestBed.configureTestingModule({ providers: [provideRouter([])] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('landing page', () => {
  it('shows only the three modules and links every proof to the public repository', async () => {
    const fixture = TestBed.createComponent(LandingPage);
    await fixture.whenStable();
    const names = [...host(fixture).querySelectorAll('nav a')].map((a) => a.textContent!.trim());
    expect(names).toEqual(['TV', 'PC', 'Treino']);
    expect(host(fixture).textContent).not.toMatch(/Compras|Vídeos/);
    const proofs = [...host(fixture).querySelectorAll<HTMLAnchorElement>('.proofs a')];
    expect(proofs).toHaveLength(4);
    for (const proof of proofs) {
      expect(proof.href).toMatch(/^https:\/\/github\.com\/n33miaz\/uniover\/blob\/develop\/apps\//);
    }
  });
});

describe('landing TV scene', () => {
  it('keeps the focus inside the grid and ignores the arrows while an app is open', async () => {
    const fixture = TestBed.createComponent(TvScene);
    await fixture.whenStable();
    await press(fixture, host(fixture), 'ArrowLeft', 'ArrowUp');
    expect(status(fixture)).toBe('Em foco: Filmes');
    await press(fixture, host(fixture), 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowDown');
    expect(status(fixture)).toBe('Em foco: Fotos');
    host(fixture).querySelector<HTMLElement>('.ok')!.click();
    await press(fixture, host(fixture), 'ArrowLeft');
    expect(status(fixture)).toBe('Aberto: Fotos');
  });

  it('presents itself once in view and gives way to the first gesture', async () => {
    vi.useFakeTimers();
    const fixture = TestBed.createComponent(TvScene);
    fixture.detectChanges();
    vi.advanceTimersByTime(3000);
    fixture.detectChanges();
    expect(status(fixture)).toBe('Em foco: Filmes');
    setVisible(true);
    vi.advanceTimersByTime(900);
    fixture.detectChanges();
    expect(status(fixture)).toBe('Em foco: Séries');
    host(fixture).dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(5000);
    fixture.detectChanges();
    expect(status(fixture)).toBe('Em foco: Séries');
  });
});

describe('landing PC scene', () => {
  it('opens and closes a window with the pointer moved by the arrows', async () => {
    const fixture = TestBed.createComponent(PcScene);
    await fixture.whenStable();
    const pad = host(fixture).querySelector<HTMLElement>('.pad')!;
    await press(fixture, pad, ...Array(11).fill('ArrowLeft'), ...Array(6).fill('ArrowUp'));
    pad.click();
    await fixture.whenStable();
    expect(status(fixture)).toContain('Fotos aberta');
    await press(fixture, pad, ...Array(22).fill('ArrowRight'), 'ArrowUp');
    pad.click();
    await fixture.whenStable();
    expect(status(fixture)).toContain('pasta Fotos');
  });
});

describe('landing training scene', () => {
  it('logs four sets, counts the rest only in view and starts over', async () => {
    vi.useFakeTimers();
    const fixture = TestBed.createComponent(TrainingScene);
    fixture.detectChanges();
    const main = host(fixture).querySelector<HTMLElement>('.primary')!;
    const click = () => {
      main.click();
      fixture.detectChanges();
    };
    const clock = () => host(fixture).querySelector('[role=timer]')!.textContent!.trim();
    click();
    vi.advanceTimersByTime(3000);
    fixture.detectChanges();
    expect(clock()).toBe('0:30');
    setVisible(true);
    vi.advanceTimersByTime(3000);
    fixture.detectChanges();
    expect(clock()).toBe('0:27');
    vi.advanceTimersByTime(30_000);
    fixture.detectChanges();
    expect(main.textContent).toContain('Concluir Série');
    for (let set = 2; set <= 4; set++) {
      click();
      if (set < 4) click();
    }
    expect(host(fixture).querySelectorAll('.log .saved')).toHaveLength(4);
    expect(status(fixture)).toBe('Treino concluído.');
    click();
    expect(host(fixture).querySelectorAll('.log .saved')).toHaveLength(0);
  });
});
