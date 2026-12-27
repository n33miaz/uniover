import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { SectionSwitch } from './section-switch';

const LINKS = [
  { link: '/treino/exercicios', label: 'Catálogo' },
  { link: '/treino/rotinas', label: 'Rotinas' },
];

describe('SectionSwitch', () => {
  function create(current: number, label = 'Catálogo ou rotinas') {
    const fixture = TestBed.createComponent(SectionSwitch);
    fixture.componentRef.setInput('links', LINKS);
    fixture.componentRef.setInput('current', current);
    fixture.componentRef.setInput('label', label);
    const side = () => (fixture.componentInstance as unknown as { side(): number }).side();
    const track = () => (fixture.nativeElement as HTMLElement).querySelector('nav')!;
    return { fixture, side, track };
  }

  beforeEach(() => TestBed.configureTestingModule({ providers: [provideRouter([])] }));

  it('is the shared sliding pill over real links, with the open one marked', async () => {
    const { fixture, track } = create(1);
    await fixture.whenStable();
    expect(track().classList).toContain('slide-switch');
    expect(track().style.getPropertyValue('--slide-index')).toBe('1');
    expect(track().style.getPropertyValue('--slide-count')).toBe('2');
    expect(
      Array.from(track().querySelectorAll('a'), (link) => link.getAttribute('aria-current')),
    ).toEqual([null, 'page']);
  });

  it('starts where the switch it replaces was, and glides to its own side', async () => {
    const before = create(0);
    await before.fixture.whenStable();
    before.fixture.destroy();

    const after = create(1);
    expect(after.side()).toBe(0);
    await after.fixture.whenStable();
    expect(after.side()).toBe(1);
  });

  it('starts on its own side after another switch, or when the last one left long ago', async () => {
    const other = create(0, 'Seções de progresso');
    await other.fixture.whenStable();
    other.fixture.destroy();
    expect(create(1).side()).toBe(1);

    const old = create(0);
    await old.fixture.whenStable();
    old.fixture.destroy();
    await new Promise((resolve) => setTimeout(resolve));
    expect(create(1).side()).toBe(1);
  });

  it('opens the side a drag ends on', async () => {
    const { fixture, track } = create(0);
    await fixture.whenStable();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    vi.spyOn(track(), 'getBoundingClientRect').mockReturnValue({ left: 0, width: 208 } as DOMRect);
    const pointer = (type: string, clientX: number) =>
      track().dispatchEvent(
        Object.assign(new MouseEvent(type, { clientX, button: 0 }), { pointerId: 1 }),
      );
    pointer('pointerdown', 50);
    pointer('pointermove', 150);
    pointer('pointerup', 150);
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/treino/rotinas');
  });
});
