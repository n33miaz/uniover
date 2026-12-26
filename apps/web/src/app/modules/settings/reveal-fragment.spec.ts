import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { revealFragment } from './reveal-fragment';

const late = signal(false);

@Component({
  template: `
    <h2 id="near" i18n>perto</h2>
    <details>
      <summary id="folded" i18n>dobra</summary>
    </details>
    <h2 id="titled" i18n>título</h2>
    <details>
      <summary i18n>dobra do título</summary>
    </details>
    @if (late()) {
      <h2 id="late" i18n>depois</h2>
    }
  `,
})
class Screen {
  protected readonly late = late;
  constructor() {
    revealFragment();
  }
}

describe('revealFragment', () => {
  const fragment = new BehaviorSubject<string | null>(null);
  const scrolled = vi.fn();
  let grow: () => void;
  let stopped: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    late.set(false);
    scrolled.mockReset();
    stopped = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        disconnect = stopped;
        constructor(call: () => void) {
          grow = call;
        }
        observe() {
          grow();
        }
      },
    );
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled(this.id);
    };
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });

  async function open(id: string | null) {
    fragment.next(id);
    TestBed.configureTestingModule({
      providers: [{ provide: ActivatedRoute, useValue: { fragment } }],
    });
    const fixture = TestBed.createComponent(Screen);
    document.body.append(fixture.nativeElement);
    fixture.detectChanges();
    await fixture.whenStable();
    return fixture;
  }

  it('does nothing without a fragment', async () => {
    await open(null);
    expect(scrolled).not.toHaveBeenCalled();
  });

  it('brings the option to the top and gives it the focus', async () => {
    await open('near');
    expect(scrolled).toHaveBeenCalledWith('near');
    expect(document.activeElement?.id).toBe('near');
  });

  it('opens the fold the option is in', async () => {
    const fixture = await open('folded');
    expect((fixture.nativeElement as HTMLElement).querySelector('details')?.open).toBe(true);
  });

  it('opens the fold right after the title of the option', async () => {
    const fixture = await open('titled');
    const folds = (fixture.nativeElement as HTMLElement).querySelectorAll('details');
    expect([...folds].map((fold) => fold.open)).toEqual([false, true]);
    expect(document.activeElement?.id).toBe('titled');
  });

  it('waits for an option that only appears after the reading, and follows it while the screen grows', async () => {
    const fixture = await open('late');
    expect(scrolled).not.toHaveBeenCalled();
    late.set(true);
    fixture.detectChanges();
    grow();
    grow();
    expect(scrolled.mock.calls).toEqual([['late'], ['late']]);
  });

  it('lets go as soon as the person touches the screen', async () => {
    await open('near');
    expect(stopped).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('pointerdown'));
    expect(stopped).toHaveBeenCalled();
  });
});
