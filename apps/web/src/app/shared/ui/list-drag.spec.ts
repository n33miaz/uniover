import { ListDrag } from './list-drag';

describe('ListDrag', () => {
  function setup() {
    const doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML = `
      <ul>
        <li data-id="a"><span>A</span></li>
        <li data-id="b"><span>B</span></li>
      </ul>
      <p>outside</p>`;
    const list = doc.querySelector('ul')!;
    const captured: number[] = [];
    list.setPointerCapture = (pointerId) => void captured.push(pointerId);
    const points: [number, number][] = [];
    let under: Element | null = null;
    doc.elementFromPoint = (x, y) => {
      points.push([x, y]);
      return under;
    };
    const event = (pointerId: number) =>
      ({ pointerId, currentTarget: list, clientX: 10, clientY: 20 }) as unknown as PointerEvent;
    const hover = (selector: string | null, pointerId = 1) => {
      under = selector ? doc.querySelector(selector) : null;
      return drag.over(event(pointerId));
    };
    const drag = new ListDrag();
    return { drag, doc, list, captured, points, event, hover };
  }

  it('starts idle and ignores moves and releases', () => {
    const { drag, event, hover } = setup();

    expect(drag.dragging()).toBeNull();
    expect(hover('[data-id="b"]')).toBeNull();
    drag.end(event(1));
    expect(drag.dragging()).toBeNull();
  });

  it('marks the row and captures the pointer on the list', () => {
    const { drag, list, captured, event } = setup();

    drag.start(event(7), 'a', list);

    expect(drag.dragging()).toBe('a');
    expect(captured).toEqual([7]);
  });

  it('ignores a second start until the drag ends', () => {
    const { drag, list, captured, event } = setup();
    drag.start(event(1), 'a', list);

    drag.start(event(2), 'b', list);
    drag.start(event(1), 'b', list);

    expect(drag.dragging()).toBe('a');
    expect(captured).toEqual([1]);
  });

  it('reports the other row under the pointer, also from a child of it', () => {
    const { drag, list, points, event, hover } = setup();
    drag.start(event(1), 'a', list);

    expect(hover('[data-id="b"]')).toEqual({ id: 'a', overId: 'b' });
    expect(hover('[data-id="b"] span')).toEqual({ id: 'a', overId: 'b' });
    expect(points[0]).toEqual([10, 20]);
  });

  it.each([
    ['the dragged row itself', '[data-id="a"] span'],
    ['an element outside every row', 'p'],
    ['no element at all', null],
  ])('has nothing to swap over %s', (_, selector) => {
    const { drag, list, event, hover } = setup();
    drag.start(event(1), 'a', list);

    expect(hover(selector)).toBeNull();
    expect(drag.dragging()).toBe('a');
  });

  it('ignores moves and releases of another pointer', () => {
    const { drag, list, event, hover } = setup();
    drag.start(event(1), 'a', list);

    expect(hover('[data-id="b"]', 2)).toBeNull();
    drag.end(event(2));

    expect(drag.dragging()).toBe('a');
  });

  it('ends on its pointer and lets another drag start', () => {
    const { drag, list, event, hover } = setup();
    drag.start(event(1), 'a', list);

    drag.end(event(1));

    expect(drag.dragging()).toBeNull();
    expect(hover('[data-id="b"]')).toBeNull();

    drag.start(event(2), 'b', list);
    expect(hover('[data-id="a"]', 1)).toBeNull();
    expect(hover('[data-id="a"]', 2)).toEqual({ id: 'b', overId: 'a' });
  });

  it('treats pointer id zero as any other pointer', () => {
    const { drag, list, event, hover } = setup();
    drag.start(event(0), 'a', list);

    expect(hover('[data-id="b"]', 0)).toEqual({ id: 'a', overId: 'b' });
    drag.end(event(0));

    expect(drag.dragging()).toBeNull();
  });

  it('has nothing to swap over a row with an empty id', () => {
    const { drag, doc, list, event, hover } = setup();
    doc.querySelector('[data-id="b"]')!.setAttribute('data-id', '');
    drag.start(event(1), 'a', list);

    expect(hover('[data-id=""] span')).toBeNull();
  });

  it('stays idle when capture fails and accepts the next start', () => {
    const { drag, list, event } = setup();
    const capture = list.setPointerCapture;
    list.setPointerCapture = () => {
      throw new DOMException('inactive pointer', 'NotFoundError');
    };

    expect(() => drag.start(event(1), 'a', list)).toThrow('inactive pointer');
    expect(drag.dragging()).toBeNull();

    list.setPointerCapture = capture;
    drag.start(event(2), 'b', list);
    expect(drag.dragging()).toBe('b');
  });

  it('works where pointer capture and hit testing are missing', () => {
    const { drag, doc, list, event } = setup();
    Object.assign(list, { setPointerCapture: undefined });
    Object.assign(doc, { elementFromPoint: undefined });

    drag.start(event(1), 'a', list);

    expect(drag.dragging()).toBe('a');
    expect(drag.over(event(1))).toBeNull();
  });
});
