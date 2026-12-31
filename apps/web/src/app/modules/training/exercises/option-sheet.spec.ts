import { TestBed } from '@angular/core/testing';
import { OptionSheet, type OptionGroup } from './option-sheet';

const GROUPS: readonly OptionGroup[] = [
  { id: 'upper', label: 'Superiores', options: [{ id: 'chest', label: 'Peito' }] },
  {
    id: 'rest',
    label: '',
    options: [
      { id: 'legs', label: 'Pernas' },
      { id: 'core', label: 'Abdômen' },
    ],
  },
];

describe('OptionSheet', () => {
  async function render(selected?: string) {
    const fixture = TestBed.createComponent(OptionSheet);
    fixture.componentRef.setInput('heading', 'Músculo');
    fixture.componentRef.setInput('groups', GROUPS);
    if (selected !== undefined) fixture.componentRef.setInput('selected', selected);
    const events: string[] = [];
    fixture.componentInstance.picked.subscribe((id) => events.push(`picked:${id}`));
    fixture.componentInstance.closed.subscribe(() => events.push('closed'));
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    const options = Array.from(el.querySelectorAll<HTMLButtonElement>('button.ui-row'));
    return { fixture, el, options, events, dialog: el.querySelector('dialog')! };
  }

  const pressed = (options: HTMLButtonElement[]) =>
    options.map((option) => option.getAttribute('aria-pressed'));
  const checked = (options: HTMLButtonElement[]) =>
    options.map((option) => option.querySelector('app-training-glyph') !== null);

  it('lists every option in order under the sheet heading, with a cancel button', async () => {
    const { el, options } = await render();

    expect(el.querySelector('h2')?.textContent).toBe('Músculo');
    expect(options.map((option) => option.textContent?.trim())).toEqual([
      'Peito',
      'Pernas',
      'Abdômen',
    ]);
    expect(el.querySelector('.footer button')?.textContent?.trim()).toBe('Cancelar');
  });

  it('names a section by its heading only when the group has a label', async () => {
    const { el } = await render();
    const [labelled, unlabelled] = Array.from(el.querySelectorAll('section'));

    const heading = labelled.querySelector('h3')!;
    expect(heading.textContent).toBe('Superiores');
    expect(heading.id).toBe('option-group-upper');
    expect(labelled.getAttribute('aria-labelledby')).toBe(heading.id);

    expect(unlabelled.querySelector('h3')).toBeNull();
    expect(unlabelled.hasAttribute('aria-labelledby')).toBe(false);
  });

  it('marks only the selected option and follows the selection', async () => {
    const { fixture, options } = await render('legs');

    expect(pressed(options)).toEqual(['false', 'true', 'false']);
    expect(checked(options)).toEqual([false, true, false]);

    fixture.componentRef.setInput('selected', 'chest');
    await fixture.whenStable();

    expect(pressed(options)).toEqual(['true', 'false', 'false']);
    expect(checked(options)).toEqual([true, false, false]);
  });

  it('marks no option when nothing is selected', async () => {
    const { options } = await render();

    expect(pressed(options)).toEqual(['false', 'false', 'false']);
    expect(checked(options)).toEqual([false, false, false]);
  });

  it('reports the picked id and then closes the sheet', async () => {
    const { options, events, dialog } = await render('legs');
    expect(dialog.open).toBe(true);

    options[2].click();

    expect(events).toEqual(['picked:core', 'closed']);
    expect(dialog.open).toBe(false);
  });

  it('propagates the dismissal without picking an option', async () => {
    const { el, events, dialog } = await render('legs');

    el.querySelector<HTMLButtonElement>('.footer button')!.click();

    expect(events).toEqual(['closed']);
    expect(dialog.open).toBe(false);
  });
});
