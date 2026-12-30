import { TestBed } from '@angular/core/testing';
import { QrApproveSkeleton } from './qr-approve-skeleton';

describe('QrApproveSkeleton', () => {
  async function setup() {
    const fixture = TestBed.createComponent(QrApproveSkeleton);
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('announces the loading state while keeping the placeholder shapes hidden from assistive technology', async () => {
    const { el } = await setup();
    const frame = el.querySelector('app-loading-frame')!;
    const status = frame.querySelector('[role="status"]')!;
    const shape = frame.querySelector('.shape')!;

    expect(frame.getAttribute('aria-busy')).toBe('true');
    expect(status.textContent?.trim()).toBe('Abrindo…');
    expect(shape.getAttribute('aria-hidden')).toBe('true');
    expect(shape.querySelectorAll('[aria-hidden="true"].ui-skeleton')).toHaveLength(7);
  });

  it('renders two fact rows, a caution, and two button placeholders in order', async () => {
    const { el } = await setup();
    const content = el.querySelector('.content')!;
    const facts = Array.from(content.querySelectorAll('.fact'));

    expect(content.children).toHaveLength(5);
    expect(facts).toHaveLength(2);
    expect(facts.map((fact) => fact.querySelectorAll('.icon').length)).toEqual([1, 1]);
    expect(facts.map((fact) => fact.querySelectorAll('.line').length)).toEqual([1, 1]);
    expect(facts[0].querySelector('.line')?.classList.contains('short')).toBe(false);
    expect(facts[1].querySelector('.line')?.classList.contains('short')).toBe(true);
    expect(content.children[2].classList.contains('caution')).toBe(true);
    expect(Array.from(content.querySelectorAll('.button'))).toHaveLength(2);
  });

  it('keeps the placeholder dimensions within the intended shape variants', async () => {
    const { el } = await setup();
    const icons = Array.from(el.querySelectorAll('.icon'));
    const lines = Array.from(el.querySelectorAll('.line'));
    const caution = el.querySelector('.caution')!;
    const buttons = Array.from(el.querySelectorAll('.button'));

    expect(icons.map((icon) => [getComputedStyle(icon).width, getComputedStyle(icon).height])).toEqual([
      ['20px', '20px'],
      ['20px', '20px'],
    ]);
    expect(lines.map((line) => getComputedStyle(line).width)).toEqual(['55%', '70%']);
    expect(getComputedStyle(caution).width).toBe('60%');
    expect(buttons.map((button) => getComputedStyle(button).height)).toEqual(['48px', '48px']);
  });
});
