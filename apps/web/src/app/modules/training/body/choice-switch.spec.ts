import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { ChoiceSwitch, type Choice } from './choice-switch';

@Component({
  imports: [ChoiceSwitch],
  template: `
    <app-choice-switch
      [options]="options()"
      [selected]="selected()"
      [label]="label()"
      (picked)="picked.push($event)"
    />
  `,
})
class Host {
  readonly options = signal<readonly Choice[]>([
    { id: 'day', label: 'Dia' },
    { id: 'week', label: 'Semana' },
    { id: 'month', label: 'Mês' },
  ]);
  readonly selected = signal('week');
  readonly label = signal('Intervalo');
  readonly picked: string[] = [];
}

describe('ChoiceSwitch', () => {
  async function render() {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const group = el.querySelector<HTMLElement>('[role="group"]')!;
    const buttons = () => [...group.querySelectorAll<HTMLButtonElement>('button')];
    return { fixture, el, group, buttons };
  }

  it('renders the labeled options and marks only the selected option active', async () => {
    const { group, buttons } = await render();

    expect(group.getAttribute('aria-label')).toBe('Intervalo');
    expect(buttons().map((button) => button.textContent?.trim())).toEqual(['Dia', 'Semana', 'Mês']);
    expect(buttons().map((button) => button.getAttribute('aria-pressed'))).toEqual([
      'false',
      'true',
      'false',
    ]);
    expect(buttons().every((button) => button.type === 'button')).toBe(true);
  });

  it('emits the clicked option id without changing the controlled selection', async () => {
    const { fixture, buttons } = await render();

    buttons()[2].click();
    await fixture.whenStable();

    expect(fixture.componentInstance.picked).toEqual(['month']);
    expect(buttons().map((button) => button.getAttribute('aria-pressed'))).toEqual([
      'false',
      'true',
      'false',
    ]);
  });

  it('updates the active option when the parent changes the selection', async () => {
    const { fixture, buttons } = await render();

    fixture.componentInstance.selected.set('month');
    await fixture.whenStable();

    expect(buttons().map((button) => button.getAttribute('aria-pressed'))).toEqual([
      'false',
      'false',
      'true',
    ]);
  });

  it('renders the two-option boundary and leaves all options inactive for an unknown selection', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.options.set([
      { id: 'one', label: 'Uma' },
      { id: 'two', label: 'Duas' },
    ]);
    fixture.componentInstance.selected.set('missing');
    await fixture.whenStable();
    const group = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
      '[role="group"]',
    )!;
    const buttons = [...group.querySelectorAll<HTMLButtonElement>('button')];

    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['Uma', 'Duas']);
    expect(buttons.map((button) => button.getAttribute('aria-pressed'))).toEqual([
      'false',
      'false',
    ]);
    expect(group.style.getPropertyValue('--slide-index')).toBe('-1');
  });

  it('emits the side picked by a drag across the four-option boundary', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.options.set([
      { id: 'one', label: 'Uma' },
      { id: 'two', label: 'Duas' },
      { id: 'three', label: 'Três' },
      { id: 'four', label: 'Quatro' },
    ]);
    fixture.componentInstance.selected.set('one');
    await fixture.whenStable();
    const group = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
      '[role="group"]',
    )!;
    const button = group.querySelector('button')!;
    group.getBoundingClientRect = () => ({ left: 100, width: 408 }) as DOMRect;
    const point = (type: string, clientX: number) =>
      button.dispatchEvent(
        new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX }),
      );

    point('pointerdown', 154);
    point('pointermove', 454);
    point('pointerup', 454);
    await fixture.whenStable();

    expect(fixture.componentInstance.picked).toEqual(['four']);
    expect(group.style.getPropertyValue('--slide-count')).toBe('4');
  });
});
