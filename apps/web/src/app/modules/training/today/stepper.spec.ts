import { TestBed } from '@angular/core/testing';
import { LiveStepper } from './stepper';

interface Options {
  value?: number | null;
  step?: number;
  min?: number;
  max?: number;
  decimal?: boolean;
  hint?: string;
  invalid?: boolean;
}

function stepper(options: Options = {}) {
  const fixture = TestBed.createComponent(LiveStepper);
  const inputs = {
    label: 'Carga',
    lessLabel: 'Diminuir carga',
    moreLabel: 'Aumentar carga',
    step: 1,
    ...options,
  };
  for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
  const emitted: (number | null)[] = [];
  fixture.componentInstance.valueChange.subscribe((value) => emitted.push(value));
  // O foco só funciona com o elemento no documento.
  document.body.append(fixture.nativeElement);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const field = el.querySelector('input')!;
  const [less, more] = Array.from(el.querySelectorAll('button'));
  const setValue = (value: number | null) => {
    fixture.componentRef.setInput('value', value);
    fixture.detectChanges();
  };
  const type = (text: string) => {
    field.value = text;
    field.dispatchEvent(new Event('input'));
  };
  return { fixture, el, field, less, more, emitted, setValue, type };
}

describe('LiveStepper', () => {
  afterEach(() => {
    document.querySelectorAll('app-live-stepper').forEach((element) => element.remove());
  });

  it('labels the group, the field and both buttons', () => {
    const { el, field, less, more } = stepper({ hint: 'kg · salto 2,5' });
    const group = el.querySelector('[role="group"]')!;
    const labelId = group.getAttribute('aria-labelledby');

    expect(el.querySelector(`#${labelId}`)?.textContent).toBe('Carga');
    expect(field.getAttribute('aria-labelledby')).toBe(labelId);
    expect(el.querySelector('.hint')?.textContent).toBe('kg · salto 2,5');
    expect(less.getAttribute('aria-label')).toBe('Diminuir carga');
    expect(more.getAttribute('aria-label')).toBe('Aumentar carga');
  });

  it('gives each instance its own label id and leaves out an empty hint', () => {
    const first = stepper();
    const second = stepper();

    expect(first.field.getAttribute('aria-labelledby')).not.toBe(
      second.field.getAttribute('aria-labelledby'),
    );
    expect(first.el.querySelector('.hint')).toBeNull();
  });

  it('shows the value in pt-BR format, and a dash placeholder without a value', () => {
    const { field, setValue } = stepper();

    expect(field.value).toBe('');
    expect(field.placeholder).toBe('—');

    setValue(42.5);
    expect(field.value).toBe('42,5');
  });

  it('asks for the keyboard that matches the field and flags an invalid one', () => {
    const integer = stepper();
    expect(integer.field.getAttribute('inputmode')).toBe('numeric');
    expect(integer.field.hasAttribute('aria-invalid')).toBe(false);

    const decimal = stepper({ decimal: true, invalid: true });
    expect(decimal.field.getAttribute('inputmode')).toBe('decimal');
    expect(decimal.field.getAttribute('aria-invalid')).toBe('true');
  });

  it('adds and removes one step, without floating point noise', () => {
    const { field, less, more, emitted, setValue } = stepper({ value: 0.2, step: 0.1 });

    more.click();
    expect(emitted).toEqual([0.3]);
    expect(field.value).toBe('0,3');

    setValue(0.3);
    less.click();
    expect(emitted).toEqual([0.3, 0.2]);
    expect(field.value).toBe('0,2');
  });

  it('starts from zero when there is no value', () => {
    const { more, emitted } = stepper({ step: 2.5 });

    more.click();

    expect(emitted).toEqual([2.5]);
  });

  it('keeps the buttons inside the minimum and the maximum', () => {
    const low = stepper({ value: 6, step: 5, min: 5, max: 20 });
    low.less.click();
    expect(low.emitted).toEqual([5]);

    const high = stepper({ value: 18, step: 5, min: 5, max: 20 });
    high.more.click();
    expect(high.emitted).toEqual([20]);
  });

  it('uses zero and 99999 as the default limits', () => {
    const low = stepper({ value: 0 });
    low.less.click();
    expect(low.emitted).toEqual([0]);

    const high = stepper({ value: 99999 });
    high.more.click();
    expect(high.emitted).toEqual([99999]);
  });

  it('takes the focus from the field when a button is used', () => {
    const { field, more } = stepper({ value: 1 });
    field.focus();

    more.click();

    expect(document.activeElement).not.toBe(field);
    expect(field.value).toBe('2');
  });

  it('emits what is typed, with a comma or a dot, and null when emptied', () => {
    const { emitted, type } = stepper({ decimal: true });

    type('42,5');
    type('12.25');
    type('');

    expect(emitted).toEqual([42.5, 12.25, null]);
  });

  it('waits for the decimals before emitting', () => {
    const { field, emitted, type } = stepper({ decimal: true, value: 42 });

    type('42,');

    expect(emitted).toEqual([]);
    expect(field.value).toBe('42,');
  });

  it('restores the current value on letters, signs and extra digits', () => {
    const decimal = stepper({ decimal: true, value: 42.5 });
    for (const text of ['42a', '-1', '1,234', '123456']) {
      decimal.type(text);
      expect(decimal.field.value).toBe('42,5');
    }
    expect(decimal.emitted).toEqual([]);

    const integer = stepper({ value: 8 });
    integer.type('8,5');
    expect(integer.field.value).toBe('8');
    expect(integer.emitted).toEqual([]);
  });

  it('does not rewrite the text while the field has focus, and formats it on leaving', () => {
    const { field, setValue, type } = stepper({ decimal: true });
    field.focus();
    type('42.50');

    setValue(42.5);
    expect(field.value).toBe('42.50');

    field.blur();
    expect(field.value).toBe('42,5');
  });

  it('formats the text when the change is committed', () => {
    const { field, setValue, type } = stepper({ decimal: true });
    field.focus();
    type('7,');
    setValue(7);

    field.dispatchEvent(new Event('change'));

    expect(field.value).toBe('7');
  });

  describe('holding a button', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    const press = (button: HTMLElement, type: string) =>
      button.dispatchEvent(
        Object.assign(new MouseEvent(type, { button: 0 }), { pointerType: 'touch' }),
      );
    /** The click a finger leaves behind, with the count of the browser (0 is only the keyboard). */
    const release = (button: HTMLElement) => {
      press(button, 'pointerup');
      button.dispatchEvent(new MouseEvent('click', { detail: 1 }));
    };

    it('repeats after a moment, and the click of letting go adds nothing', () => {
      const { more, emitted, setValue, fixture } = stepper({ value: 10 });
      fixture.componentInstance.valueChange.subscribe((value) => setValue(value));
      press(more, 'pointerdown');
      expect(emitted).toEqual([]);
      vi.advanceTimersByTime(400);
      vi.advanceTimersByTime(250);
      expect(emitted).toEqual([11, 12]);
      release(more);
      vi.advanceTimersByTime(2000);
      expect(emitted).toEqual([11, 12]);

      press(more, 'pointerdown');
      release(more);
      expect(emitted).toEqual([11, 12, 13]);
    });

    it('stops when the finger leaves the button or the page scrolls, and the keyboard still works', () => {
      const { less, emitted } = stepper({ value: 10 });
      for (const end of ['pointerleave', 'pointercancel']) {
        press(less, 'pointerdown');
        press(less, end);
        vi.advanceTimersByTime(2000);
      }
      expect(emitted).toEqual([]);
      press(less, 'pointerdown');
      vi.advanceTimersByTime(400);
      press(less, 'pointerleave');
      less.click();
      expect(emitted).toEqual([9, 9]);
    });
  });
});
