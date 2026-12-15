import { TestBed } from '@angular/core/testing';
import { TvStore } from '../data/tv-store';
import { FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { DirectionalRing } from './directional-ring';

describe('DirectionalRing', () => {
  let store: FakeTvStore;
  let root: HTMLElement;
  let fixture: ReturnType<typeof TestBed.createComponent<DirectionalRing>>;

  const byLabel = (label: string) =>
    root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

  beforeEach(() => {
    store = createFakeTvStore();
    TestBed.configureTestingModule({ providers: [{ provide: TvStore, useValue: store }] });
    fixture = TestBed.createComponent(DirectionalRing);
    fixture.detectChanges();
    root = fixture.nativeElement;
  });

  it('is a labelled group with four arrows and the round OK in the middle', () => {
    expect(root.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe(
      'Setas de direção',
    );
    expect(root.querySelectorAll('.seg')).toHaveLength(4);
    expect(root.querySelector('.ok')?.textContent?.trim()).toBe('OK');
  });

  it.each([
    ['Para cima', 'UP'],
    ['Para baixo', 'DOWN'],
    ['Para a esquerda', 'LEFT'],
    ['Para a direita', 'RIGHT'],
  ])('%s sends %s', async (label, key) => {
    byLabel(label).click();
    await fixture.whenStable();
    expect(store.sendKey).toHaveBeenCalledWith(key);
  });

  it('OK sends OK', async () => {
    root.querySelector<HTMLButtonElement>('.ok')!.click();
    await fixture.whenStable();
    expect(store.sendKey).toHaveBeenCalledWith('OK');
  });

  it('ends the border light turn in the top-left corner, with a long fading tail, by default', () => {
    const host = root.style;
    expect(host.getPropertyValue('--ring-sweep-end')).toBe('320deg');
    expect(host.getPropertyValue('--ring-glow-tail')).toBe('190deg');
    expect(host.getPropertyValue('--ring-fade-ms')).toBe('1100ms');
  });

  it.each([
    [20, '45deg'],
    [-5, '45deg'],
    [400, '360deg'],
  ])('keeps a %s degree tail inside the soft gradient stops (%s)', (tail, expected) => {
    fixture.componentRef.setInput('glowTailDeg', tail);
    fixture.detectChanges();
    expect(root.style.getPropertyValue('--ring-glow-tail')).toBe(expected);
  });

  it('keeps the transparent gradient stop strictly before the fixed 320deg color stop', () => {
    fixture.componentRef.setInput('glowTailDeg', 0);
    fixture.detectChanges();
    const tail = parseFloat(root.style.getPropertyValue('--ring-glow-tail'));
    expect(360 - tail).toBeLessThan(320);
  });

  it('spins the border highlight on entering and again on a TV switch', async () => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const ring = root.querySelector<HTMLElement>('.ring')!;
    await frame();
    fixture.detectChanges();
    expect(ring.classList).toContain('sweep');

    // An icon animation bubbling up does not end the sweep; the ring's own does.
    root.querySelector('.seg')!.dispatchEvent(new Event('animationend', { bubbles: true }));
    fixture.detectChanges();
    expect(ring.classList).toContain('sweep');
    // The light's entry ends first; only the end of its fade turns it off.
    ring.dispatchEvent(
      Object.assign(new Event('animationend'), { animationName: 'ring-sweep-in' }),
    );
    fixture.detectChanges();
    expect(ring.classList).toContain('sweep');
    // In the browser the component's keyframes carry Angular's scope prefix.
    ring.dispatchEvent(
      Object.assign(new Event('animationend'), {
        animationName: '_ngcontent-ng-c1_ring-sweep-out',
      }),
    );
    fixture.detectChanges();
    expect(ring.classList).not.toContain('sweep');

    store.tvs.set([makeTv('tv-1'), makeTv('tv-2')]);
    fixture.detectChanges();
    await frame();
    fixture.detectChanges();
    expect(ring.classList).not.toContain('sweep');
    store.selectTv('tv-2');
    fixture.detectChanges();
    await frame();
    fixture.detectChanges();
    expect(ring.classList).toContain('sweep');
  });

  it('runs the border light only once while the TV list arrives and refreshes', async () => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const ring = root.querySelector<HTMLElement>('.ring')!;
    await frame();
    fixture.detectChanges();
    expect(ring.classList).toContain('sweep');
    ring.dispatchEvent(
      Object.assign(new Event('animationend'), { animationName: 'ring-sweep-out' }),
    );
    fixture.detectChanges();
    expect(ring.classList).not.toContain('sweep');

    // The first list and every refresh of it (same TV, new object) belong to the same visit.
    store.tvs.set([makeTv('tv-1')]);
    fixture.detectChanges();
    await frame();
    fixture.detectChanges();
    expect(ring.classList).not.toContain('sweep');
    store.tvs.set([makeTv('tv-1', { name: 'Sala' })]);
    fixture.detectChanges();
    await frame();
    fixture.detectChanges();
    expect(ring.classList).not.toContain('sweep');
  });

  it('every part is disabled when the remote cannot send', () => {
    store.canSend.set(false);
    fixture.detectChanges();
    for (const button of root.querySelectorAll('button')) {
      expect(button.hasAttribute('disabled')).toBe(true);
    }
  });

  describe('arrow press highlight', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('keeps the arrow lit 60 ms after release and fades it over 180 ms', () => {
      const up = byLabel('Para cima');
      up.dispatchEvent(new Event('pointerdown'));
      up.click();
      fixture.detectChanges();
      expect(up.style.getPropertyValue('--press-fade-ms')).toBe('180ms');

      vi.advanceTimersByTime(59);
      fixture.detectChanges();
      expect(up.classList).toContain('lit');
      vi.advanceTimersByTime(1);
      fixture.detectChanges();
      expect(up.classList).not.toContain('lit');
    });

    it('a repeated tap restarts the hold and a finger moving to another arrow leaves only that one lit', () => {
      const up = byLabel('Para cima');
      const right = byLabel('Para a direita');
      up.click();
      vi.advanceTimersByTime(40);
      up.click();
      vi.advanceTimersByTime(40);
      fixture.detectChanges();
      expect(up.classList).toContain('lit');

      up.dispatchEvent(new Event('pointerleave'));
      right.dispatchEvent(new Event('pointerdown'));
      vi.advanceTimersByTime(60);
      fixture.detectChanges();
      expect(up.classList).not.toContain('lit');
      expect(right.classList).toContain('lit');
    });

    it('the OK key keeps the default press timing', () => {
      const ok = root.querySelector<HTMLButtonElement>('.ok')!;
      ok.click();
      fixture.detectChanges();
      expect(ok.style.getPropertyValue('--press-fade-ms')).toBe('900ms');
    });
  });
});
