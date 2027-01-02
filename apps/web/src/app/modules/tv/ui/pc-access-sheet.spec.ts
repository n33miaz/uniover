import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { TvScene } from '../../../shared/ui/tv-scene';
import type { AddFoundTv, AddPc } from '../data/tv-add-api';
import { DELIVERY_MS, TvPhoneAccess } from '../data/tv-phone-access';
import { type AccessNames, type AccessPhase, accessStuckText } from '../data/tv-phone-access-texts';
import { TvPrefs } from '../data/tv-prefs';
import { TvSelection } from '../data/tv-selection';
import type { TvSummary } from '../data/tv-types';
import { makeTv } from '../tv-test-kit';
import { PcAccessSheet } from './pc-access-sheet';

const PCS: AddPc[] = [
  { slug: 'pc-sala', name: 'Notebook', online: true },
  { slug: 'pc-quarto', name: 'Desktop', online: true },
];
const NAMES: AccessNames = { pc: 'Notebook', tv: 'Quarto' };
const found = (id: string, name: string) => ({ id, name, kind: 'samsung' }) as AddFoundTv;

describe('PcAccessSheet', () => {
  let access: ReturnType<typeof fakeAccess>;
  let nameOf: ReturnType<typeof vi.fn<(tv: TvSummary) => string>>;
  let tvs: ReturnType<typeof signal<TvSummary[] | null>>;
  let fixture: ReturnType<typeof TestBed.createComponent<PcAccessSheet>>;
  let root: HTMLElement;
  let closed: ReturnType<typeof vi.fn<() => void>>;

  function fakeAccess() {
    return {
      phase: signal<AccessPhase>('choose'),
      names: signal<AccessNames>(NAMES),
      found: signal<readonly AddFoundTv[]>([]),
      stuck: signal(false),
      codeUntil: signal<number | null>(null),
      open: vi.fn(),
      give: vi.fn(),
      answer: vi.fn(),
      retry: vi.fn(),
      leave: vi.fn(),
    };
  }

  const render = () => {
    TestBed.tick();
    fixture.detectChanges();
  };
  const open = (tv: TvSummary = makeTv('sala'), pcs: readonly AddPc[] = PCS) => {
    fixture = TestBed.createComponent(PcAccessSheet);
    fixture.componentRef.setInput('tv', tv);
    fixture.componentRef.setInput('pcs', pcs);
    fixture.componentInstance.closed.subscribe(closed);
    root = fixture.nativeElement;
    render();
  };
  const to = (phase: AccessPhase) => {
    access.phase.set(phase);
    render();
  };
  const dialog = () => root.querySelector('dialog')!;
  const footer = () => [...root.querySelectorAll<HTMLButtonElement>('.footer button')];
  const labels = () => footer().map((one) => one.textContent?.trim());
  const tap = (label: string) => {
    footer()
      .find((one) => one.textContent?.trim() === label)!
      .click();
    render();
  };
  const cards = () => [...root.querySelectorAll<HTMLButtonElement>('.card')];
  const scene = () =>
    fixture.debugElement.query(By.directive(TvScene)).componentInstance as TvScene;
  const subtitle = () => root.querySelector('.tv-name span')?.textContent?.trim();

  beforeEach(() => {
    access = fakeAccess();
    nameOf = vi.fn<(tv: TvSummary) => string>().mockReturnValue('');
    tvs = signal<TvSummary[] | null>(null);
    closed = vi.fn<() => void>();
    TestBed.configureTestingModule({
      providers: [
        { provide: TvPhoneAccess, useValue: access },
        { provide: TvPrefs, useValue: { nameOf } },
        { provide: TvSelection, useValue: { tvs } },
      ],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the modal and opens the access with its TV and PCs', () => {
    const tv = makeTv('sala');
    open(tv);
    expect(dialog().open).toBe(true);
    expect(access.open).toHaveBeenCalledExactlyOnceWith(tv, PCS);
  });

  describe('the name of the TV', () => {
    it('prefers the name kept on the device', () => {
      nameOf.mockReturnValue('Sala de Cima');
      open(makeTv('sala', { nickname: 'Apelido' }));
      expect(subtitle()).toBe('· Sala de Cima');
    });

    it('falls back to the short name while there is no list of TVs', () => {
      open(makeTv('sala', { nickname: '  Cozinha  ' }));
      expect(subtitle()).toBe('· Cozinha');
    });

    it('tells the TV apart from the others of the list', () => {
      const first = makeTv('a', { name: 'Samsung' });
      const second = makeTv('b', { name: 'Samsung' });
      tvs.set([first, second]);
      open(second);
      expect(subtitle()).toBe('· Samsung 2');
    });
  });

  describe('the choices', () => {
    it('gives the permission to the PC of the card that was tapped', () => {
      open();
      expect(cards().map((card) => card.textContent?.trim())).toEqual(['Notebook', 'Desktop']);
      expect(root.querySelector('.cards')?.getAttribute('aria-label')).toBe('Qual PC?');
      expect(scene().pose()).toBe('small');
      cards()[1].click();
      expect(access.give).toHaveBeenCalledExactlyOnceWith(PCS[1]);
    });

    it('has no card when there is no PC, and is not busy', () => {
      open(makeTv('sala'), []);
      expect(cards()).toHaveLength(0);
      expect(dialog().getAttribute('aria-busy')).toBeNull();
    });

    it('answers with the found TV, numbering the ones with the same name', () => {
      const items = [found('n2', 'Sala'), found('n1', 'Sala'), found('n3', 'Quarto')];
      access.found.set(items);
      open();
      to('which');
      expect(cards().map((card) => card.textContent?.trim())).toEqual([
        'Sala 2',
        'Sala 1',
        'Quarto',
      ]);
      cards()[0].click();
      expect(access.answer).toHaveBeenCalledExactlyOnceWith(items[0]);
      expect(access.give).not.toHaveBeenCalled();
    });

    it('drops the cards in the other phases', () => {
      open();
      to('finding');
      expect(root.querySelector('.cards')).toBeNull();
      expect(scene().pose()).toBe('middle');
    });
  });

  describe('the footer', () => {
    it.each<[AccessPhase, string[]]>([
      ['choose', ['Cancelar']],
      ['code', ['Cancelar', 'Digitar Código']],
      ['move', ['Cancelar', 'Trocar a TV']],
      ['sending', ['Fechar']],
      ['put:failed', ['Fechar', 'Tentar de Novo']],
      ['put:ok', ['Pronto']],
      ['put:gone', ['Fechar']],
    ])('has the buttons of %s', (phase, expected) => {
      open();
      to(phase);
      expect(labels()).toEqual(expected);
    });

    it.each<[AccessPhase, string]>([
      ['code', 'Digitar Código'],
      ['move', 'Trocar a TV'],
    ])('says yes to what %s asks', (phase, label) => {
      open();
      to(phase);
      tap(label);
      expect(access.answer).toHaveBeenCalledExactlyOnceWith(true);
      expect(access.leave).not.toHaveBeenCalled();
    });

    it('tries again without closing', () => {
      open();
      to('put:failed');
      tap('Tentar de Novo');
      expect(access.retry).toHaveBeenCalledOnce();
      expect(closed).not.toHaveBeenCalled();
    });

    it.each<[AccessPhase, string]>([
      ['choose', 'Cancelar'],
      ['sending', 'Fechar'],
      ['put:ok', 'Pronto'],
      ['put:gone', 'Fechar'],
    ])('leaves from %s by "%s"', (phase, label) => {
      open();
      to(phase);
      tap(label);
      expect(access.leave).toHaveBeenCalledOnce();
      expect(dialog().open).toBe(false);
      expect(closed).toHaveBeenCalledOnce();
    });
  });

  describe('the words', () => {
    it.each<[AccessPhase, string | null]>([
      ['choose', null],
      ['finding', 'true'],
      ['window', 'true'],
      ['sending', 'true'],
      ['code', null],
      ['put:failed', null],
    ])('marks %s as busy only while it waits without a choice', (phase, busy) => {
      open(makeTv('sala'), []);
      to(phase);
      expect(dialog().getAttribute('aria-busy')).toBe(busy);
    });

    it.each<[AccessPhase, 'alert' | 'status']>([
      ['finding', 'status'],
      ['put:ok', 'status'],
      ['begin:already_allowed', 'status'],
      ['put:failed', 'alert'],
      ['move:in_use', 'alert'],
    ])('says %s as %s', (phase, role) => {
      open();
      to(phase);
      const words = root.querySelectorAll('#pc-access-step');
      expect(words).toHaveLength(1);
      expect(words[0].closest('[role]')?.getAttribute('role')).toBe(role);
    });

    it.each<[AccessPhase, boolean, boolean]>([
      ['put:failed', true, true],
      ['put:failed', false, false],
      ['sending', true, false],
      ['put:ok', true, false],
    ])('in %s with stuck %s, says that the PC did not go back: %s', (phase, stuck, said) => {
      access.stuck.set(stuck);
      open();
      to(phase);
      const text = root.querySelector('.words .ui-rise')?.textContent ?? '';
      expect(text.includes(accessStuckText(NAMES))).toBe(said);
    });
  });

  describe('the time of the code', () => {
    const start = (phase: AccessPhase, remaining: number | null) => {
      vi.useFakeTimers();
      vi.setSystemTime(1_000_000);
      access.codeUntil.set(remaining === null ? null : Date.now() + remaining);
      open();
      to(phase);
    };
    const after = (ms: number) => {
      vi.advanceTimersByTime(ms);
      render();
      return scene().left();
    };

    it('runs down each second and stops at zero', () => {
      start('code', DELIVERY_MS);
      expect(scene().left()).toBe(1);
      expect(after(999)).toBe(1);
      expect(after(1)).toBeCloseTo(1 - 1000 / DELIVERY_MS);
      expect(after(DELIVERY_MS)).toBe(0);
      expect(after(1000)).toBe(0);
    });

    it('is zero for a code that has already expired', () => {
      start('app:cancelled', -1);
      expect(scene().left()).toBe(0);
    });

    it('is full while there is no code', () => {
      start('code', null);
      expect(after(5000)).toBe(1);
    });

    it('is full again, and measures no more, out of the code', () => {
      start('code', DELIVERY_MS / 2);
      expect(scene().left()).toBe(0.5);
      to('sending');
      expect(scene().left()).toBe(1);
      expect(after(5000)).toBe(1);
    });
  });

  describe('the focus', () => {
    it('goes to the way out when there is no main button', () => {
      open();
      expect(document.activeElement).toBe(footer()[0]);
    });

    it('goes to the main button when the focused one leaves with its phase', () => {
      open();
      footer()[0].blur();
      to('code');
      expect(document.activeElement?.textContent?.trim()).toBe('Digitar Código');
    });

    it('stays where the person put it inside the sheet', () => {
      open();
      to('code');
      footer()[0].focus();
      to('app:cancelled');
      expect(document.activeElement).toBe(footer()[0]);
    });

    it('goes back to who opened the sheet', () => {
      const opener = document.body.appendChild(document.createElement('button'));
      opener.focus();
      open();
      expect(document.activeElement).not.toBe(opener);
      tap('Cancelar');
      expect(document.activeElement).toBe(opener);
      opener.remove();
    });
  });

  describe('closing', () => {
    it('takes over the cancel of the browser', () => {
      open();
      const cancel = new Event('cancel', { cancelable: true });
      dialog().dispatchEvent(cancel);
      expect(cancel.defaultPrevented).toBe(true);
      expect(access.leave).toHaveBeenCalledOnce();
      expect(closed).toHaveBeenCalledOnce();
    });

    it('closes by a tap on the backdrop', () => {
      open();
      dialog().getBoundingClientRect = () => new DOMRect(10, 10, 300, 500);
      dialog().dispatchEvent(
        Object.assign(new MouseEvent('pointerdown', { button: 0, clientX: 0, clientY: 0 }), {
          isPrimary: true,
        }),
      );
      dialog().dispatchEvent(new MouseEvent('click', { clientX: 0, clientY: 0 }));
      expect(access.leave).toHaveBeenCalledOnce();
      expect(closed).toHaveBeenCalledOnce();
    });

    it('gives up what was not sent when it is destroyed', () => {
      open();
      expect(access.leave).not.toHaveBeenCalled();
      fixture.destroy();
      expect(access.leave).toHaveBeenCalledOnce();
      expect(closed).not.toHaveBeenCalled();
    });
  });
});
