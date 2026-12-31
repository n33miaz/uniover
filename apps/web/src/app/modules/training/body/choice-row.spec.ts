import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { Choice } from './choice-switch';
import { ChoiceRow } from './choice-row';

describe('ChoiceRow', () => {
  let fixture: ComponentFixture<ChoiceRow<string>>;
  let el: HTMLElement;

  async function render(options: readonly Choice[], selected: string) {
    fixture = TestBed.createComponent(ChoiceRow);
    fixture.componentRef.setInput('options', options);
    fixture.componentRef.setInput('selected', selected);
    fixture.componentRef.setInput('label', 'Training level');
    fixture.detectChanges();
    await fixture.whenStable();
    el = fixture.nativeElement as HTMLElement;
  }

  it('shows the selected option label and an empty value when no option matches', async () => {
    await render(
      [
        { id: 'beginner', label: 'Beginner' },
        { id: 'advanced', label: 'Advanced' },
      ],
      'advanced',
    );

    expect(el.querySelector('.ui-row-title')?.textContent?.trim()).toBe('Training level');
    expect(el.querySelector('.value')?.textContent?.trim()).toBe('Advanced');

    fixture.componentRef.setInput('selected', 'missing');
    fixture.detectChanges();
    expect(el.querySelector('.value')?.textContent?.trim()).toBe('');
  });

  it('opens a sheet with the label and options, marking the selected option', async () => {
    await render(
      [
        { id: 'beginner', label: 'Beginner' },
        { id: 'advanced', label: 'Advanced' },
      ],
      'advanced',
    );

    el.querySelector<HTMLButtonElement>('.ui-group > .ui-row')!.click();
    fixture.detectChanges();

    const sheet = el.querySelector('app-training-sheet');
    expect(sheet?.textContent).toContain('Training level');
    const choices = Array.from(el.querySelectorAll<HTMLButtonElement>('li button'));
    expect(choices.map((button) => button.textContent?.trim())).toEqual(['Beginner', 'Advanced']);
    expect(choices.map((button) => button.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    expect(choices[0].querySelector('app-training-glyph[name="check"]')).toBeNull();
    expect(choices[1].querySelector('app-training-glyph[name="check"]')).not.toBeNull();
  });

  it('emits the chosen id and closes the sheet after an option is picked', async () => {
    await render(
      [
        { id: 'beginner', label: 'Beginner' },
        { id: 'advanced', label: 'Advanced' },
      ],
      'beginner',
    );
    const picked: string[] = [];
    fixture.componentInstance.picked.subscribe((id) => picked.push(id));

    el.querySelector<HTMLButtonElement>('.ui-group > .ui-row')!.click();
    fixture.detectChanges();
    el.querySelectorAll<HTMLButtonElement>('li button')[1].click();
    fixture.detectChanges();

    expect(picked).toEqual(['advanced']);
    expect(el.querySelector('app-training-sheet')).toBeNull();
  });

  it('opens an empty sheet when there are no options', async () => {
    await render([], 'missing');

    el.querySelector<HTMLButtonElement>('.ui-group > .ui-row')!.click();
    fixture.detectChanges();

    expect(el.querySelector('app-training-sheet')).not.toBeNull();
    expect(el.querySelectorAll('li button')).toHaveLength(0);
  });
});
