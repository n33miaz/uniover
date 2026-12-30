import { slideIn } from './slide-in';

describe('slideIn', () => {
  let matchMediaDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    matchMediaDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'matchMedia');
  });

  afterEach(() => {
    if (matchMediaDescriptor) {
      Object.defineProperty(globalThis, 'matchMedia', matchMediaDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, 'matchMedia');
    }
  });

  function elementWithAnimate() {
    const element = document.createElement('div');
    const animate = vi.fn();
    Object.defineProperty(element, 'animate', { value: animate });
    return { element, animate };
  }

  function setReducedMotion(matches: boolean) {
    Object.defineProperty(globalThis, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches })),
    });
  }

  it('uses the default Y axis and standard animation settings', () => {
    setReducedMotion(false);
    const { element, animate } = elementWithAnimate();

    slideIn(element, 12);

    expect(animate).toHaveBeenCalledWith(
      [
        { opacity: 0.65, transform: 'translateY(12px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      { duration: 200, easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)' },
    );
  });

  it('supports the X axis and negative offsets', () => {
    setReducedMotion(false);
    const { element, animate } = elementWithAnimate();

    slideIn(element, -8, 'X');

    expect(animate).toHaveBeenCalledWith(
      [
        { opacity: 0.65, transform: 'translateX(-8px)' },
        { opacity: 1, transform: 'translateX(0)' },
      ],
      { duration: 200, easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)' },
    );
  });

  it('skips animation when reduced motion is preferred', () => {
    setReducedMotion(true);
    const { element, animate } = elementWithAnimate();

    slideIn(element, 12);

    expect(animate).not.toHaveBeenCalled();
  });

  it('handles missing matchMedia', () => {
    Reflect.deleteProperty(globalThis, 'matchMedia');
    const { element, animate } = elementWithAnimate();

    expect(() => slideIn(element, 12)).not.toThrow();
    expect(animate).toHaveBeenCalled();
  });

  it('handles a missing animate method', () => {
    setReducedMotion(false);
    const element = document.createElement('div');
    Object.defineProperty(element, 'animate', { value: undefined });

    expect(() => slideIn(element, 12)).not.toThrow();
  });
});
