import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ExercisesSwitch } from './exercises-switch';

describe('ExercisesSwitch', () => {
  async function create(current: 'catalog' | 'routines') {
    const fixture = TestBed.createComponent(ExercisesSwitch);
    fixture.componentRef.setInput('current', current);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const nav = () => root.querySelector('nav')!;
    const links = () => Array.from(root.querySelectorAll('a'));
    const marks = () => links().map((link) => link.getAttribute('aria-current'));
    const index = () => nav().style.getPropertyValue('--slide-index');
    return { fixture, nav, links, marks, index };
  }

  beforeEach(() => TestBed.configureTestingModule({ providers: [provideRouter([])] }));

  it('links to the catalog and to the routines, in that order', async () => {
    const { nav, links } = await create('catalog');

    expect(nav().getAttribute('aria-label')).toBe('Catálogo ou rotinas');
    expect(links().map((link) => [link.textContent?.trim(), link.getAttribute('href')])).toEqual([
      ['Catálogo', '/treino/exercicios'],
      ['Rotinas', '/treino/rotinas'],
    ]);
  });

  it('marks the catalog as the open screen at index 0', async () => {
    const { marks, index } = await create('catalog');

    expect(marks()).toEqual(['page', null]);
    expect(index()).toBe('0');
  });

  it('marks the routines as the open screen at index 1', async () => {
    const { marks, index } = await create('routines');

    expect(marks()).toEqual([null, 'page']);
    expect(index()).toBe('1');
  });

  it('follows the current screen when it changes, both ways', async () => {
    const { fixture, marks, index } = await create('catalog');

    fixture.componentRef.setInput('current', 'routines');
    await fixture.whenStable();
    expect(marks()).toEqual([null, 'page']);
    expect(index()).toBe('1');

    fixture.componentRef.setInput('current', 'catalog');
    await fixture.whenStable();
    expect(marks()).toEqual(['page', null]);
    expect(index()).toBe('0');
  });
});
