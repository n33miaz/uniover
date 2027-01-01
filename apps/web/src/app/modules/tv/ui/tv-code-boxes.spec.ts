import { TestBed } from '@angular/core/testing';
import { TvCodeBoxes } from './tv-code-boxes';

describe('TvCodeBoxes', () => {
  const LABEL = 'Digite o código da TV';

  async function render(inputs: Record<string, unknown>) {
    const fixture = TestBed.createComponent(TvCodeBoxes);
    const typed: string[] = [];
    fixture.componentInstance.typed.subscribe((event) =>
      typed.push((event.target as HTMLInputElement).value),
    );
    const set = async (values: Record<string, unknown>) => {
      for (const [name, value] of Object.entries(values)) {
        fixture.componentRef.setInput(name, value);
      }
      await fixture.whenStable();
    };
    await set({ code: '', fieldId: 'tv-code', label: LABEL, ...inputs });
    const host = fixture.nativeElement as HTMLElement;
    return {
      set,
      typed,
      field: () => host.querySelector('input'),
      boxes: () => [...host.querySelectorAll('b')],
    };
  }

  it('shows each character of the code in its own box', async () => {
    const { set, boxes } = await render({ open: true });
    expect(boxes().map((box) => box.textContent)).toEqual(['', '', '', '', '', '']);
    await set({ code: 'A1B' });
    expect(boxes().map((box) => box.textContent)).toEqual(['A', '1', 'B', '', '', '']);
  });

  it('hands over what is typed or pasted as it came, without a limit of its own', async () => {
    const { typed, field, boxes } = await render({ open: true });
    expect(field()!.hasAttribute('maxlength')).toBe(false);
    for (const value of ['a', 'a1 b2-c3 ']) {
      field()!.value = value;
      field()!.dispatchEvent(new Event('input'));
    }
    expect(typed).toEqual(['a', 'a1 b2-c3 ']);
    expect(boxes().every((box) => box.textContent === '')).toBe(true);
  });

  it.each([
    ['', 0],
    ['A1', 2],
    ['A1B2C', 5],
    ['A1B2C3', -1],
  ])('marks the box of the next character after "%s"', async (code, current) => {
    const { boxes } = await render({ open: true, code });
    expect(boxes().findIndex((box) => box.classList.contains('now'))).toBe(current);
    expect(boxes().filter((box) => box.classList.contains('now'))).toHaveLength(
      current < 0 ? 0 : 1,
    );
    expect(boxes().filter((box) => box.classList.contains('in'))).toHaveLength(code.length);
  });

  it('is one named field to a screen reader, which skips the boxes', async () => {
    const { field, boxes } = await render({ open: true });
    expect(field()!.id).toBe('tv-code');
    expect(field()!.getAttribute('aria-label')).toBe(LABEL);
    expect(boxes().every((box) => box.getAttribute('aria-hidden') === 'true')).toBe(true);
  });

  it('has no field and no current box until the TV waits for the code', async () => {
    const { set, field, boxes } = await render({ open: false });
    expect(field()).toBeNull();
    expect(boxes()).toHaveLength(6);
    expect(boxes().some((box) => box.classList.contains('now'))).toBe(false);
    await set({ open: true });
    expect(field()).not.toBeNull();
  });
});
