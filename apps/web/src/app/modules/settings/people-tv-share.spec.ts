import { TestBed } from '@angular/core/testing';
import { AccountTv } from './people-api';
import { PeopleTvShare } from './people-tv-share';

// The texts of each TV are covered in people-api.spec.ts and the invite in guests-section.spec.ts; this file holds the rest.

const tv = (id: string, name: string): AccountTv => ({ id, name, isDefault: false, own: true });
const ONE = [tv('t1', 'Sala')];
const THREE = [...ONE, tv('t2', 'Quarto'), tv('t3', 'Cozinha')];

function render(tvs: readonly AccountTv[], shared: readonly string[], failed = false) {
  const fixture = TestBed.createComponent(PeopleTvShare);
  fixture.componentRef.setInput('tvs', tvs);
  fixture.componentRef.setInput('shared', shared);
  fixture.componentRef.setInput('failed', failed);
  const changes: (readonly string[])[] = [];
  fixture.componentInstance.shared.subscribe((ids) => changes.push(ids));
  const retried = vi.fn();
  fixture.componentInstance.retried.subscribe(retried);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const switches = () => Array.from(el.querySelectorAll('input'));
  const marked = () => switches().map((input) => input.checked);
  const press = (index: number) => {
    switches()[index].click();
    fixture.detectChanges();
  };
  return { fixture, el, changes, retried, switches, marked, press };
}

describe('PeopleTvShare choices', () => {
  it('turns the switch of a single TV on and off', () => {
    const { changes, marked, press } = render(ONE, []);
    press(0);
    expect(marked()).toEqual([true]);
    press(0);
    expect(marked()).toEqual([false]);
    expect(changes).toEqual([['t1'], []]);
  });

  it('marks and unmarks one TV of the list without touching the others', () => {
    const { changes, marked, press } = render(THREE, ['t2']);
    expect(marked()).toEqual([false, true, false]);
    press(2);
    expect(marked()).toEqual([false, true, true]);
    press(1);
    expect(marked()).toEqual([false, false, true]);
    expect(changes).toEqual([['t2', 't3'], ['t3']]);
  });

  it('keeps a marked TV that is not in the list', () => {
    const { changes, press } = render(ONE, ['t9']);
    press(0);
    press(0);
    expect(changes).toEqual([['t9', 't1'], ['t9']]);
  });

  it('follows the marks its host changes', () => {
    const { fixture, marked } = render(THREE, ['t1']);
    fixture.componentRef.setInput('shared', ['t2', 't3']);
    fixture.detectChanges();
    expect(marked()).toEqual([false, true, true]);
  });

  it('offers no switch after a failed read, even with TVs at hand, and only asks to try again', () => {
    const { el, changes, retried, switches } = render(THREE, ['t1'], true);
    expect(switches()).toHaveLength(0);
    expect(el.querySelector('[role="status"]')?.textContent).toContain('não compartilha nenhuma');
    expect(retried).not.toHaveBeenCalled();
    el.querySelector('button')!.click();
    expect(retried).toHaveBeenCalledOnce();
    expect(changes).toEqual([]);
  });
});
