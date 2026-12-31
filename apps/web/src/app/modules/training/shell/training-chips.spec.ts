import { TestBed } from '@angular/core/testing';
import { type ChipOption, TrainingChips } from './training-chips';

describe('TrainingChips', () => {
  const options: readonly ChipOption[] = [
    { id: '', label: 'Todos' },
    { id: 'chest', label: 'Peito' },
    { id: 'back', label: 'Costas' },
  ];

  async function create(selected?: string) {
    const fixture = TestBed.createComponent(TrainingChips);
    fixture.componentRef.setInput('options', options);
    fixture.componentRef.setInput('label', 'Filtrar por grupo muscular');
    if (selected !== undefined) {
      fixture.componentRef.setInput('selected', selected);
    }
    const emitted: string[] = [];
    fixture.componentInstance.selectedChange.subscribe((id) => emitted.push(id));
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const group = () => root.querySelector('[role="group"]')!;
    const chips = () => Array.from(root.querySelectorAll('button'));
    const pressed = () => chips().map((chip) => chip.getAttribute('aria-pressed'));
    return { fixture, emitted, group, chips, pressed };
  }

  it('renders one button per option, in order', async () => {
    const { chips } = await create();

    expect(chips().map((chip) => [chip.textContent?.trim(), chip.type])).toEqual([
      ['Todos', 'button'],
      ['Peito', 'button'],
      ['Costas', 'button'],
    ]);
  });

  it('names the group for screen readers', async () => {
    const { group } = await create();

    expect(group().getAttribute('aria-label')).toBe('Filtrar por grupo muscular');
  });

  it('presses the "all" chip when no selection is given', async () => {
    const { pressed } = await create();

    expect(pressed()).toEqual(['true', 'false', 'false']);
  });

  it('presses only the selected chip and follows the selection', async () => {
    const { fixture, pressed } = await create('chest');

    expect(pressed()).toEqual(['false', 'true', 'false']);

    fixture.componentRef.setInput('selected', 'back');
    await fixture.whenStable();

    expect(pressed()).toEqual(['false', 'false', 'true']);
  });

  it('emits the id of the clicked chip without changing the selection itself', async () => {
    const { fixture, emitted, chips, pressed } = await create('chest');

    chips()[2].click();
    chips()[0].click();
    await fixture.whenStable();

    expect(emitted).toEqual(['back', '']);
    expect(pressed()).toEqual(['false', 'true', 'false']);
  });
});
