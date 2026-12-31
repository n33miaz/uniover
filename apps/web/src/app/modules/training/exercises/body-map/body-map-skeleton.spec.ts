import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { LoadingFrame } from '../../../../shared/ui/skeleton/loading-frame';
import { BodyMapSkeleton } from './body-map-skeleton';

describe('BodyMapSkeleton', () => {
  function render(withHead?: boolean) {
    const fixture = TestBed.createComponent(BodyMapSkeleton);
    if (withHead !== undefined) fixture.componentRef.setInput('withHead', withHead);
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('omits the head by default', () => {
    const { fixture, el } = render();

    expect(fixture.componentInstance.withHead()).toBe(false);
    expect(el.querySelector('.sk-head')).toBeNull();
    expect(el.querySelector('.sk-title')).toBeNull();
    expect(el.querySelector('.sk-faces')).toBeNull();
  });

  it('renders the title and face selector placeholders when the head is requested', () => {
    const { el } = render(true);

    expect(el.querySelector('.sk-head > .sk-title.ui-skeleton')).not.toBeNull();
    expect(el.querySelector('.sk-head > .sk-faces.ui-skeleton')).not.toBeNull();
  });

  it.each([false, true])('renders the figure and three legend chips (withHead: %s)', (withHead) => {
    const { el } = render(withHead);

    expect(el.querySelector('.sk-stage > .sk-figure.ui-skeleton')).not.toBeNull();
    expect(el.querySelectorAll('.sk-stage > .sk-legend > .sk-chip.ui-skeleton')).toHaveLength(3);
  });

  it('passes its label to the loading frame', () => {
    const { fixture, el } = render();

    const frame = fixture.debugElement.query(By.directive(LoadingFrame))
      .componentInstance as LoadingFrame;

    expect(frame.label()).toBe('Carregando o mapa corporal…');
    expect(el.querySelector('[role="status"]')?.textContent?.trim()).toBe(frame.label());
  });

  it('prefixes its own classes with sk-, apart from the shared ui- ones', () => {
    const { el } = render(true);

    const classes = Array.from(el.querySelectorAll('.shape [class]')).flatMap((node) =>
      Array.from(node.classList),
    );

    expect(classes.length).toBeGreaterThan(0);
    expect(classes.filter((name) => !name.startsWith('sk-') && !name.startsWith('ui-'))).toEqual(
      [],
    );
  });
});
