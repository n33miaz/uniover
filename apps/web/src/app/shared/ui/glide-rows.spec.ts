import { Injector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { glideRows } from './glide-rows';

/** A list whose rows report the position given to them, since the test DOM has no layout. */
function list(...ids: string[]) {
  const host = document.createElement('ul');
  let hostTop = 100;
  host.getBoundingClientRect = () => ({ top: hostTop }) as DOMRect;
  const tops = new Map<string, number>();
  const animations = new Map<string, ReturnType<typeof vi.fn>>();

  function add(id: string, top: number): HTMLElement {
    const row = document.createElement('li');
    row.dataset['row'] = id;
    tops.set(id, top);
    row.getBoundingClientRect = () => ({ top: hostTop + tops.get(id)! }) as DOMRect;
    const animate = vi.fn();
    row.animate = animate;
    animations.set(id, animate);
    host.append(row);
    return row;
  }

  ids.forEach((id, index) => add(id, index * 40));
  return {
    host,
    add,
    animated: (id: string) => animations.get(id)!,
    move: (id: string, top: number) => tops.set(id, top),
    scroll: (top: number) => (hostTop = top),
  };
}

function glide(host: HTMLElement): void {
  glideRows(host, 'row', TestBed.inject(Injector));
}

const timing = { duration: 200, easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)' };

describe('glideRows', () => {
  beforeEach(() => vi.stubGlobal('matchMedia', () => ({ matches: false })));
  afterEach(() => vi.unstubAllGlobals());

  it('slides each moved row from its old place after the next render', () => {
    const rows = list('a', 'b');
    glide(rows.host);
    rows.move('a', 40);
    rows.move('b', 0);
    expect(rows.animated('a')).not.toHaveBeenCalled();

    TestBed.tick();

    expect(rows.animated('a')).toHaveBeenCalledExactlyOnceWith(
      [{ transform: 'translateY(-40px)' }, { transform: 'none' }],
      timing,
    );
    expect(rows.animated('b')).toHaveBeenCalledExactlyOnceWith(
      [{ transform: 'translateY(40px)' }, { transform: 'none' }],
      timing,
    );
  });

  it('follows a row by its key when the element is replaced', () => {
    const rows = list('a');
    glide(rows.host);
    rows.host.replaceChildren();
    rows.add('a', 80);

    TestBed.tick();

    expect(rows.animated('a')).toHaveBeenCalledExactlyOnceWith(
      [{ transform: 'translateY(-80px)' }, { transform: 'none' }],
      timing,
    );
  });

  it('animates only on the render that follows the call', () => {
    const rows = list('a');
    glide(rows.host);
    TestBed.tick();
    rows.move('a', 40);

    TestBed.tick();

    expect(rows.animated('a')).not.toHaveBeenCalled();
  });

  it.each([
    [0, 0],
    [0.9, 0],
    [1, 1],
  ])('treats a shift of %s px as %i animations', (shift, calls) => {
    const rows = list('a');
    glide(rows.host);
    rows.move('a', shift);

    TestBed.tick();

    expect(rows.animated('a')).toHaveBeenCalledTimes(calls);
  });

  it('does not count scrolling the list as movement', () => {
    const rows = list('a', 'b');
    glide(rows.host);
    rows.scroll(-250);

    TestBed.tick();

    expect(rows.animated('a')).not.toHaveBeenCalled();
    expect(rows.animated('b')).not.toHaveBeenCalled();
  });

  it('leaves a row that just entered the list still', () => {
    const rows = list('a');
    glide(rows.host);
    rows.add('new', 0);
    rows.move('a', 40);

    TestBed.tick();

    expect(rows.animated('new')).not.toHaveBeenCalled();
    expect(rows.animated('a')).toHaveBeenCalledTimes(1);
  });

  it('does nothing for a list that had no rows', () => {
    const rows = list();
    glide(rows.host);
    rows.add('a', 40);

    TestBed.tick();

    expect(rows.animated('a')).not.toHaveBeenCalled();
  });

  it.each([
    ['asks for reduced motion', () => ({ matches: true })],
    ['cannot tell the preference', undefined],
  ])('swaps the rows without animation when the system %s', (_, matchMedia) => {
    vi.stubGlobal('matchMedia', matchMedia);
    const rows = list('a');
    glide(rows.host);
    rows.move('a', 40);

    TestBed.tick();

    expect(rows.animated('a')).not.toHaveBeenCalled();
  });
});
