import { TestBed } from '@angular/core/testing';
import { NO_LIMITS, makeUnit } from './climate-test-kit';
import type { ClimateUnit } from './climate-types';
import { ClimateUnitsRow } from './climate-units-row';

describe('ClimateUnitsRow', () => {
  let fixture: ReturnType<typeof TestBed.createComponent<ClimateUnitsRow>>;
  let el: HTMLElement;
  const picked: string[] = [];

  function show(units: readonly ClimateUnit[], current = units[0].id, changing = false) {
    fixture.componentRef.setInput('units', units);
    fixture.componentRef.setInput('current', current);
    fixture.componentRef.setInput('changing', changing);
    fixture.detectChanges();
  }
  const keys = () => [...el.querySelectorAll<HTMLButtonElement>('button')];
  const faces = () => keys().map((key) => key.querySelector('.face')!.textContent!.trim());
  const labels = () => keys().map((key) => key.getAttribute('aria-label'));
  const moods = () => keys().map((key) => key.getAttribute('data-mood'));

  beforeEach(() => {
    picked.length = 0;
    fixture = TestBed.createComponent(ClimateUnitsRow);
    fixture.componentInstance.picked.subscribe((id) => picked.push(id));
    el = fixture.nativeElement;
  });

  it('says what each unit does, to the eye and to the screen reader', () => {
    show([
      makeUnit('Sala', { state: { target: 22.5 } }),
      makeUnit('Cozinha', { state: { mode: 'fan' } }),
      makeUnit('Estudo', { state: { mode: 'dry' }, can: NO_LIMITS }),
      makeUnit('Copa', { state: { mode: null, target: null } }),
      makeUnit('Quarto', { state: { power: false } }),
      makeUnit('Varanda', { online: false }),
    ]);
    expect(faces()).toEqual(['22,5°', '', '', '', '', '']);
    expect(moods()).toEqual(['cool', 'fan', 'dry', 'auto', null, null]);
    expect(labels()).toEqual([
      'Sala, Frio, 22,5 graus',
      'Cozinha, Vento',
      'Estudo, Seco',
      'Copa',
      'Quarto, Desligado',
      'Varanda, Sem conexão',
    ]);
    expect(el.querySelectorAll('.lost')).toHaveLength(1);
    expect(keys()[4].querySelector('app-tv-icon')).not.toBeNull();
    expect([el.getAttribute('role'), el.getAttribute('aria-label')]).toEqual([
      'group',
      'Ares da casa',
    ]);
  });

  it('marks the chosen one and tells which one was touched', () => {
    show([makeUnit('Sala'), makeUnit('Quarto')], 'Quarto');
    expect(keys().map((key) => key.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    keys()[0].click();
    expect(picked).toEqual(['Sala']);
  });

  it('keeps the last degrees while they change', () => {
    const at = (target: number) => [makeUnit('Sala', { state: { target } }), makeUnit('Quarto')];
    show(at(22));
    show(at(23), 'Sala', true);
    show(at(24), 'Sala', true);
    expect(faces()[0]).toBe('22°');
    show(at(24));
    expect(faces()[0]).toBe('24°');
  });

  it('goes sideways only with more than six units, with the chosen one in sight', () => {
    const units = Array.from({ length: 7 }, (_, at) => makeUnit(`Ar ${at + 1}`));
    show(units.slice(0, 6));
    expect(el.classList).not.toContain('many');
    show(units);
    expect(el.classList).toContain('many');

    Object.defineProperty(el, 'clientWidth', { value: 300 });
    keys().forEach((key, at) => {
      Object.defineProperty(key, 'offsetLeft', { value: at * 60 });
      Object.defineProperty(key, 'offsetWidth', { value: 60 });
    });
    show(units, 'Ar 7');
    TestBed.tick();
    expect(el.scrollLeft).toBe(120);
    show(units, 'Ar 1');
    TestBed.tick();
    expect(el.scrollLeft).toBe(0);
  });
});
