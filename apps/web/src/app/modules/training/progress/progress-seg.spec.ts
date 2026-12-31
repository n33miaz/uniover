import { inputBinding, outputBinding, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';

import { SlideSwitch } from '../../../shared/ui/slide-switch';
import { ProgressSeg, type SegOption } from './progress-seg';

const OPTIONS: readonly SegOption[] = [
  { id: 'week', label: 'Week' },
  { id: 'month', label: 'Month' },
  { id: 'year', label: 'Year' },
];

describe('ProgressSeg', () => {
  async function render(initial = 'week') {
    const options = signal(OPTIONS);
    const selected = signal(initial);
    const label = signal('Chart period');
    const picked: string[] = [];
    const fixture = TestBed.createComponent(ProgressSeg, {
      bindings: [
        inputBinding('options', options),
        inputBinding('selected', selected),
        inputBinding('label', label),
        outputBinding<string>('selectedChange', (id) => picked.push(id)),
      ],
    });
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const group = el.querySelector<HTMLElement>('[role="group"]')!;
    const buttons = () => Array.from(group.querySelectorAll('button'));
    const pressed = () => buttons().map((button) => button.getAttribute('aria-pressed'));
    const side = () => group.style.getPropertyValue('--slide-index');
    const slidePick = (index: number) =>
      fixture.debugElement
        .query(By.directive(SlideSwitch))
        .injector.get(SlideSwitch)
        .slidePicked.emit(index);
    return { fixture, group, options, selected, label, picked, buttons, pressed, side, slidePick };
  }

  it('renders a named group with one button per option', async () => {
    const { group, buttons } = await render();

    expect(group.getAttribute('aria-label')).toBe('Chart period');
    expect(buttons().map((button) => button.textContent.trim())).toEqual(['Week', 'Month', 'Year']);
    expect(buttons().map((button) => button.getAttribute('type'))).toEqual([
      'button',
      'button',
      'button',
    ]);
  });

  it('follows the label and the options when they change', async () => {
    const { fixture, group, label, options, buttons } = await render();

    label.set('Body side');
    options.set(OPTIONS.slice(0, 2));
    await fixture.whenStable();

    expect(group.getAttribute('aria-label')).toBe('Body side');
    expect(buttons().map((button) => button.textContent.trim())).toEqual(['Week', 'Month']);
    expect(group.style.getPropertyValue('--slide-count')).toBe('2');
  });

  it('presses only the selected option and moves the pill with it', async () => {
    const { fixture, selected, pressed, side } = await render('month');

    expect(pressed()).toEqual(['false', 'true', 'false']);
    expect(side()).toBe('1');

    selected.set('year');
    await fixture.whenStable();

    expect(pressed()).toEqual(['false', 'false', 'true']);
    expect(side()).toBe('2');
  });

  it('keeps the pill on the first side when the selection matches no option', async () => {
    const { pressed, side } = await render('decade');

    expect(pressed()).toEqual(['false', 'false', 'false']);
    expect(side()).toBe('0');
  });

  it('emits the id of the clicked option without changing the selection itself', async () => {
    const { fixture, picked, buttons, pressed } = await render();

    buttons()[2].click();
    await fixture.whenStable();

    expect(picked).toEqual(['year']);
    expect(pressed()).toEqual(['true', 'false', 'false']);
  });

  it('emits the id of the option picked by sliding', async () => {
    const { picked, slidePick } = await render();

    slidePick(1);

    expect(picked).toEqual(['month']);
  });
});
