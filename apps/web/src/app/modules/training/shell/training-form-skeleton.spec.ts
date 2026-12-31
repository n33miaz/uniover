import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { LoadingFrame } from '../../../shared/ui/skeleton/loading-frame';
import { TrainingFormSkeleton } from './training-form-skeleton';

describe('TrainingFormSkeleton', () => {
  async function render(inputs: { label?: string; fields?: number; rows?: number } = {}) {
    const fixture = TestBed.createComponent(TrainingFormSkeleton);
    for (const [name, value] of Object.entries({ label: 'Loading form', ...inputs })) {
      fixture.componentRef.setInput(name, value);
    }
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    const count = (selector: string) => host.querySelectorAll(selector).length;
    return { fixture, host, count };
  }

  it('renders four fields and no card list by default', async () => {
    const { fixture, count } = await render();

    expect(fixture.componentInstance.fields()).toBe(4);
    expect(fixture.componentInstance.rows()).toBe(0);
    expect(count('.sk-field')).toBe(4);
    expect(count('.sk-cards')).toBe(0);
    expect(count('.sk-card')).toBe(0);
    expect(count('.sk-add')).toBe(0);
  });

  it('forwards the label to the loading frame', async () => {
    const { fixture, host } = await render({ label: 'Loading routine' });
    const frame = fixture.debugElement.query(By.directive(LoadingFrame))
      .componentInstance as LoadingFrame;

    expect(frame.label()).toBe('Loading routine');
    expect(host.querySelector('[role="status"]')?.textContent?.trim()).toBe('Loading routine');
  });

  it('follows the fields count', async () => {
    const { fixture, count } = await render({ fields: 2 });
    expect(count('.sk-field')).toBe(2);
    expect(count('.sk-field-label')).toBe(2);
    expect(count('.sk-field-input')).toBe(2);

    fixture.componentRef.setInput('fields', 6);
    await fixture.whenStable();
    expect(count('.sk-field')).toBe(6);

    fixture.componentRef.setInput('fields', 0);
    await fixture.whenStable();
    expect(count('.sk-field')).toBe(0);
  });

  it('shows the cards and the add button only while there are rows', async () => {
    const { fixture, count } = await render({ rows: 3 });
    expect(count('.sk-cards')).toBe(1);
    expect(count('.sk-cards > .sk-card')).toBe(3);
    expect(count('.sk-add')).toBe(1);

    fixture.componentRef.setInput('rows', 0);
    await fixture.whenStable();
    expect(count('.sk-cards')).toBe(0);
    expect(count('.sk-add')).toBe(0);
  });

  it('lays out title, fields, cards, add button and actions inside the loading frame', async () => {
    const { host } = await render({ fields: 2, rows: 1 });
    const form = host.querySelector('app-loading-frame .sk-form') as HTMLElement;

    expect(
      Array.from(form.children, (child) =>
        Array.from(child.classList).find((name) => name.startsWith('sk-')),
      ),
    ).toEqual(['sk-title', 'sk-field', 'sk-field', 'sk-cards', 'sk-add', 'sk-actions']);
    expect(form.querySelectorAll('.sk-actions > .sk-action')).toHaveLength(2);
    expect(form.querySelectorAll('.sk-actions > .sk-wide')).toHaveLength(1);
  });

  it('draws every shape with the shared skeleton surface', async () => {
    const { host, count } = await render({ fields: 1, rows: 1 });

    // Title, field label and input, one card, add button and the two actions.
    expect(count('.ui-skeleton')).toBe(7);
    for (const shape of host.querySelectorAll('[class*="sk-"]:is(span)')) {
      expect(shape.classList).toContain('ui-skeleton');
      expect(shape.getAttribute('aria-hidden')).toBe('true');
    }
  });
});
