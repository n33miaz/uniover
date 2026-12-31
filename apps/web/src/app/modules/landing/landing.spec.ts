import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { LandingPage } from './landing.page';
import { PcScene } from './pc-scene';
import { SecurityScene } from './security-scene';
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
  it('tells the security story after the device demos, with every technical detail on the page', async () => {
    const fixture = TestBed.createComponent(LandingPage);
    await fixture.whenStable();
    const scene = host(fixture).querySelector('app-landing-security-scene')!;
    expect(scene.previousElementSibling?.localName).toBe('app-landing-pc-scene');
    expect(scene.querySelector('h2')?.textContent?.trim()).toBe('Segurança');
    expect([...scene.querySelectorAll('.beats button')].map((b) => b.textContent!.trim())).toEqual([
      'QR do PC',
      'Aviso da TV',
      'Comandos',
      'Atualização',
      'Remover',
    ]);
    expect(scene.querySelectorAll('.tech details li')).toHaveLength(8);
  });

  it('opens and closes with the same way to install', async () => {
    const fixture = TestBed.createComponent(LandingPage);
    await fixture.whenStable();
    const ways = [...host(fixture).querySelectorAll('.actions a:not(.primary)')];
    expect(ways.map((a) => [a.textContent!.trim(), a.getAttribute('href')])).toEqual([
      ['Instalar', '/instalar'],
      ['Instalar', '/instalar'],
    ]);
  });

  it('shows only the three modules, explains each protection and never leaves the site', async () => {
    const fixture = TestBed.createComponent(LandingPage);
    await fixture.whenStable();
    const names = [...host(fixture).querySelectorAll('nav a')].map((a) => a.textContent!.trim());
    expect(names).toEqual(['TV', 'PC', 'Treino']);
    expect(host(fixture).textContent).not.toMatch(/Compras|Vídeos/);
    const protections = [...host(fixture).querySelectorAll('.protections li')];
    expect(protections).toHaveLength(4);
    expect(protections[3].textContent).toContain('a aba Rede mostra');
    const links = [...host(fixture).querySelectorAll<HTMLAnchorElement>('a')];
    expect(links.filter((link) => link.origin !== location.origin)).toEqual([]);
  });

  it('describes the infrastructure and the quantum position without naming any provider', async () => {
    const fixture = TestBed.createComponent(LandingPage);
    await fixture.whenStable();
    const trust = host(fixture).querySelector('.trust')!;
    expect(trust.querySelectorAll('.facts:not(.quantum) li')).toHaveLength(4);
    const states = [...trust.querySelectorAll('.quantum li')].map((li) =>
      li.getAttribute('data-state'),
    );
    expect(states).toEqual(['ready', 'classic', 'plan']);
    const text = trust.textContent!;
    expect(text).toMatch(/2035/);
    const [ready, classic, plan] = [...trust.querySelectorAll('.quantum li')].map(
      (li) => li.textContent!,
    );
    expect(ready).toMatch(/X25519MLKEM768\) quando o navegador oferece as duas/);
    expect(ready).toMatch(/A conexão com o site e o canal direto do PC combinam/);
    expect(classic).toMatch(
      /certificado do site, as passkeys e, no canal direto do PC, os certificados/,
    );
    expect(classic).toMatch(/a prova do aparelho usam chave pública clássica/);
    expect(classic).toMatch(/assinatura das atualizações, ainda não ativada, também é clássica/);
    expect(plan).toMatch(/Ainda não está feito/);
    expect(plan).not.toMatch(/canal direto|troca de chaves/);
    expect(text).not.toMatch(/(tudo|totalmente|100%|todo o sistema)[^.]*quântic/i);
    expect(text).toMatch(/termina na borda da hospedagem/);
    expect(text).not.toMatch(/borda de proteção/);
    expect(text).toMatch(/Depois da primeira visita/);
    expect(text).toMatch(
      /única exceção, ligada à mão para desenvolvimento, é uma API rodando no próprio PC/,
    );
    expect(text).not.toMatch(/Render|Neon|Cloudflare|AWS|Azure|Google|Vercel|Heroku/i);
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

  it('keeps presenting itself while in view, rests out of it and goes on from there', () => {
    vi.useFakeTimers();
    const fixture = TestBed.createComponent(TvScene);
    const seen = (ms: number) => {
      const states = new Set<string>();
      for (let at = 0; at < ms; at += 400) {
        vi.advanceTimersByTime(400);
        fixture.detectChanges();
        states.add(status(fixture));
      }
      return states.size;
    };
    fixture.detectChanges();
    setVisible(true);
    expect(seen(10_000)).toBeGreaterThan(3);
    expect(seen(10_000)).toBeGreaterThan(3);
    setVisible(false);
    expect(seen(10_000)).toBe(1);
    setVisible(true);
    expect(seen(10_000)).toBeGreaterThan(3);
  });

  it('goes on after a swipe that only scrolls the page', () => {
    vi.useFakeTimers();
    const fixture = TestBed.createComponent(TvScene);
    fixture.detectChanges();
    setVisible(true);
    host(fixture).dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(3000);
    fixture.detectChanges();
    expect(status(fixture)).toBe('Em foco: Filmes');
    host(fixture).dispatchEvent(new Event('pointercancel'));
    vi.advanceTimersByTime(900);
    fixture.detectChanges();
    expect(status(fixture)).toBe('Em foco: Séries');
  });

  it('is silent for screen readers while it presents itself, and speaks once the person takes over', () => {
    vi.useFakeTimers();
    const fixture = TestBed.createComponent(TvScene);
    fixture.detectChanges();
    const live = () => host(fixture).querySelector('[role=status]')!.getAttribute('aria-live');
    expect(live()).toBeNull();
    setVisible(true);
    fixture.detectChanges();
    expect(live()).toBe('off');
    host(fixture).dispatchEvent(new Event('keydown'));
    fixture.detectChanges();
    expect(live()).toBeNull();
  });

  it('stays still when the person asked for less motion', () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const fixture = TestBed.createComponent(TvScene);
    fixture.detectChanges();
    setVisible(true);
    vi.advanceTimersByTime(10_000);
    fixture.detectChanges();
    expect(status(fixture)).toBe('Em foco: Filmes');
  });

  it('presents itself in view and gives way to the first gesture', async () => {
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
    host(fixture).dispatchEvent(new Event('pointerup'));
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

describe('landing security scene', () => {
  const pressed = (fixture: ComponentFixture<unknown>) =>
    host(fixture).querySelector('[aria-pressed=true]')!.textContent!.trim();
  const tech = (fixture: ComponentFixture<unknown>) =>
    host(fixture).querySelector('.tech > p')!.textContent!;

  it('walks through the five moments while in view and stops out of it', () => {
    vi.useFakeTimers();
    const fixture = TestBed.createComponent(SecurityScene);
    fixture.detectChanges();
    expect(pressed(fixture)).toBe('QR do PC');
    expect(status(fixture)).toContain('QR');
    setVisible(true);
    const seen = new Set<string>();
    for (let at = 0; at < 16_000; at += 800) {
      vi.advanceTimersByTime(800);
      fixture.detectChanges();
      seen.add(pressed(fixture));
    }
    expect(seen.size).toBe(5);
    setVisible(false);
    const still = pressed(fixture);
    vi.advanceTimersByTime(10_000);
    fixture.detectChanges();
    expect(pressed(fixture)).toBe(still);
  });

  it('shows the chosen moment with its everyday sentence and the technical detail below', () => {
    vi.useFakeTimers();
    const fixture = TestBed.createComponent(SecurityScene);
    fixture.detectChanges();
    setVisible(true);
    const buttons = [...host(fixture).querySelectorAll<HTMLButtonElement>('.beats button')];
    buttons[3].click();
    host(fixture).dispatchEvent(new Event('pointerup'));
    vi.advanceTimersByTime(5000);
    fixture.detectChanges();
    expect(pressed(fixture)).toBe('Atualização');
    expect(status(fixture)).toBe(
      'Atualização só entra se cada arquivo for igual ao código publicado.',
    );
    expect(tech(fixture)).toContain('código publicado');
    expect(host(fixture).querySelectorAll('.files .ok')).toHaveLength(3);
    buttons[1].click();
    fixture.detectChanges();
    expect(status(fixture)).toContain('A TV só pede permissão');
    expect(tech(fixture)).toContain('tela de espera');
  });

  it('stays on the finished first moment when the person asked for less motion', () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const fixture = TestBed.createComponent(SecurityScene);
    fixture.detectChanges();
    setVisible(true);
    vi.advanceTimersByTime(10_000);
    fixture.detectChanges();
    expect(pressed(fixture)).toBe('QR do PC');
    expect(host(fixture).querySelector('.net')!.classList).toContain('s3');
  });
});

describe('landing training scene', () => {
  it('keeps the drawn barbell out of hit testing and the controls in it', async () => {
    const fixture = TestBed.createComponent(TrainingScene);
    await fixture.whenStable();
    const events = (selector: string) =>
      [...host(fixture).querySelectorAll(selector)].map((e) => getComputedStyle(e).pointerEvents);
    // The tilted, far away sleeves would otherwise take the taps meant for the links at the top of the page.
    expect(events('.sleeve')).toEqual(['none', 'none']);
    expect(new Set(events('.plate'))).toEqual(new Set(['none']));
    expect(events('.device')).toEqual(['auto']);
    expect(new Set(events('button'))).toEqual(new Set(['auto']));
  });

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
