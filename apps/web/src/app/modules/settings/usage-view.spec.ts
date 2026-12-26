import { TestBed } from '@angular/core/testing';
import type { PersonTime } from './people-api';
import { UsageView, timedModuleName } from './usage-view';
import { moduleUsage, personTime } from './usage-test-kit';

const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

const tv = (over: object = {}) =>
  moduleUsage('tv', {
    measured: true,
    minutesUsedToday: 40,
    minutesLeftToday: 20,
    minutesLast7Days: 90,
    minutesLast30Days: 200,
    days: [{ day: today(), minutes: 40 }],
    ...over,
  });

const pc = (over: object = {}) =>
  moduleUsage('pc', {
    measured: false,
    minutesUsedToday: 0,
    minutesLeftToday: null,
    minutesLast7Days: 30,
    minutesLast30Days: 60,
    days: [],
    ...over,
  });

/** Os textos das barras de módulos (a primeira lista `.bars.ui-plain`, antes do Detalhe por dia). */
const barTexts = (el: HTMLElement) =>
  Array.from(el.querySelector('.bars.ui-plain')!.querySelectorAll('li .line')).map((line) =>
    (line.textContent ?? '').replace(/\s+/g, ' ').trim(),
  );

const press = async (el: HTMLElement, text: string, fixture: { whenStable: () => Promise<unknown> }) => {
  const button = Array.from(el.querySelectorAll<HTMLButtonElement>('.periods button')).find(
    (b) => b.textContent?.trim() === text,
  )!;
  button.click();
  await fixture.whenStable();
};

describe('UsageView', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({});
  });

  async function render(time: PersonTime) {
    const fixture = TestBed.createComponent(UsageView);
    fixture.componentRef.setInput('time', time);
    await fixture.whenStable();
    return fixture;
  }

  it('names the modules TV and PC, falling back to PC', () => {
    expect(timedModuleName('module:tv')).toBe('TV');
    expect(timedModuleName('module:pc')).toBe('PC');
    expect(timedModuleName('module:outro')).toBe('PC');
  });

  it('renders one bar per module, with its name and time, for today', async () => {
    const fixture = await render(personTime(tv(), pc()));
    expect(barTexts(fixture.nativeElement as HTMLElement)).toEqual([
      'TV40 min',
      'PCainda não contado',
    ]);
  });

  it('draws the track only for measured modules', async () => {
    const fixture = await render(personTime(tv(), pc()));
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelectorAll('.track')).toHaveLength(1);
  });

  it('fills each bar relative to the most used module of the period', async () => {
    const fixture = await render(personTime(tv(), pc()));
    const el = fixture.nativeElement as HTMLElement;
    const tvFill = el.querySelector('.bars.ui-plain > li:first-child .fill') as HTMLElement;
    expect(parseFloat(tvFill.style.width)).toBeCloseTo(66.67, 1);
  });

  it('switches to the week and recomputes the bars', async () => {
    const fixture = await render(personTime(tv(), pc()));
    const el = fixture.nativeElement as HTMLElement;
    const buttons = Array.from(el.querySelectorAll<HTMLButtonElement>('.periods button'));
    expect(buttons[0].getAttribute('aria-pressed')).toBe('true');
    expect(buttons[1].getAttribute('aria-pressed')).toBe('false');

    await press(el, '7 Dias', fixture);

    expect(buttons[1].getAttribute('aria-pressed')).toBe('true');
    expect(buttons[0].getAttribute('aria-pressed')).toBe('false');
    expect(barTexts(el)[0]).toBe('TV1 h 30 min');
  });

  it('hides the day breakdown for today and opens it for the week', async () => {
    const fixture = await render(personTime(tv()));
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('details')).toBeNull();

    await press(el, '7 Dias', fixture);

    const details = el.querySelector('details')!;
    expect(details.hasAttribute('open')).toBe(true);
    expect(details.querySelector('.line strong')?.textContent).toBe('TV 40 min');
  });

  it('keeps the day breakdown closed for the month', async () => {
    const fixture = await render(personTime(tv()));
    const el = fixture.nativeElement as HTMLElement;
    await press(el, '30 Dias', fixture);
    const details = el.querySelector('details')!;
    expect(details.hasAttribute('open')).toBe(false);
  });

  it('says there is no last activity when there is none', async () => {
    const fixture = await render(personTime(tv(), pc()));
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Nenhuma ainda');
  });

  it('formats the last activity', async () => {
    const time = { ...personTime(tv(), pc()), lastActivityAt: '2026-12-07T15:00:00Z' };
    const fixture = await render(time);
    const el = fixture.nativeElement as HTMLElement;
    const expected = new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date('2026-12-07T15:00:00Z'));
    expect(el.textContent).not.toContain('Nenhuma ainda');
    expect(el.textContent).toContain(expected);
  });

  it('lists the used devices with module and time', async () => {
    const time = {
      ...personTime(tv(), pc()),
      devices: [{ module: 'module:tv', name: 'Sala', lastUsedAt: '2026-12-07T15:00:00Z' }],
    };
    const fixture = await render(time);
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h3')?.textContent).toBe('Aparelhos Usados');
    expect(el.textContent).toContain('Sala (TV)');
  });

  it('omits the devices section when there are none', async () => {
    const fixture = await render(personTime(tv(), pc()));
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h3')).toBeNull();
  });

  it('renders nothing when there are no modules', async () => {
    const fixture = await render(personTime());
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelectorAll('.bars.ui-plain > li')).toHaveLength(0);
    expect(el.querySelector('details')).toBeNull();
  });
});
