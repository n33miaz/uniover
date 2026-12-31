import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { LoadingFrame } from '../../../shared/ui/skeleton/loading-frame';
import { RoutinesListSkeleton } from './routines-list-skeleton';

function render(withSwitch?: boolean) {
  const fixture = TestBed.createComponent(RoutinesListSkeleton);
  if (withSwitch !== undefined) fixture.componentRef.setInput('withSwitch', withSwitch);
  fixture.detectChanges();
  return { fixture, host: fixture.nativeElement as HTMLElement };
}

describe('RoutinesListSkeleton', () => {
  it('omits the switch and the bottom actions by default', () => {
    const { fixture, host } = render();

    expect(fixture.componentInstance.withSwitch()).toBe(false);
    expect(host.querySelector('.sk-switch')).toBeNull();
    expect(host.querySelector('.sk-actions')).toBeNull();
  });

  it('draws the switch and two bottom actions when the switch is requested', () => {
    const { host } = render(true);

    expect(host.querySelectorAll('.sk-switch').length).toBe(1);
    expect(host.querySelectorAll('.sk-actions').length).toBe(1);
    expect(host.querySelectorAll('.sk-actions .sk-start').length).toBe(2);
  });

  it.each([false, true])('always draws the next routine card (withSwitch: %s)', (withSwitch) => {
    const { host } = render(withSwitch);

    for (const shape of ['.sk-tile', '.sk-name', '.sk-sub', '.sk-start']) {
      expect(host.querySelectorAll(`.sk-next-card ${shape}`).length).toBe(1);
    }
    expect(host.querySelectorAll('.sk-more').length).toBe(1);
  });

  it('passes its label to the loading frame', () => {
    const { fixture, host } = render();

    const frame = fixture.debugElement.query(By.directive(LoadingFrame));
    const status = host.querySelector('[role="status"]');
    expect(frame.componentInstance.label()).toBe('Carregando as rotinas…');
    expect(status?.textContent?.trim()).toBe('Carregando as rotinas…');
  });

  it('keeps its own classes under the sk- prefix', () => {
    const { host } = render(true);

    const own = Array.from(host.querySelectorAll('.shape [class]'))
      .flatMap((element) => Array.from(element.classList))
      .filter((name) => !name.startsWith('ui-'));
    expect(own.length).toBeGreaterThan(0);
    expect(own.filter((name) => !name.startsWith('sk-'))).toEqual([]);
  });
});
