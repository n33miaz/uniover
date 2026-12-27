import { ComponentFixture, TestBed } from '@angular/core/testing';
import { AddScene, TvAddScene } from './tv-add-scene';

describe('TvAddScene', () => {
  let fixture: ComponentFixture<TvAddScene>;
  let host: HTMLElement;

  async function set(inputs: Record<string, unknown>): Promise<void> {
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    await fixture.whenStable();
  }

  const all = (selector: string) => host.querySelectorAll(selector);
  const one = <T extends Element = HTMLElement>(selector: string) =>
    host.querySelector<T>(selector);

  beforeEach(() => {
    fixture = TestBed.createComponent(TvAddScene);
    host = fixture.nativeElement;
  });

  it('is hidden from assistive technology and names its scene on the host', async () => {
    await set({ scene: 'search' });

    expect(host.getAttribute('aria-hidden')).toBe('true');
    expect(host.getAttribute('data-scene')).toBe('search');
  });

  it.each<[AddScene, number]>([
    ['search', 3],
    ['found', 3],
    ['quiet', 0],
  ])('draws the searching device for %s with %i waves', async (scene, waves) => {
    await set({ scene });

    expect(all('.src app-tv-add-device')).toHaveLength(1);
    expect(all('.wave')).toHaveLength(waves);
    expect(one('.tv')).toBeNull();
  });

  it('draws a PC by default and a phone when the phone searches', async () => {
    await set({ scene: 'search' });
    const pc = one('.src path')?.getAttribute('d');

    await set({ byPhone: true });
    const phone = one('.src path')?.getAttribute('d');

    expect(pc).toContain('M8.5 20.5h7');
    expect(phone).toContain('M11 18.2h2');
  });

  it('draws two ticked TVs when all are connected', async () => {
    await set({ scene: 'all' });

    expect(all('.row .tv .tick app-tv-icon')).toHaveLength(2);
    expect(one('.big')).toBeNull();
  });

  it('names the touched TV beside the current one when swapping', async () => {
    await set({ scene: 'swap', name: 'Sala' });

    expect(one('.side.new b')?.textContent?.trim()).toBe('Sala');
    expect(one('.side.old b')?.textContent?.trim()).toBe('TV de agora');
    expect(one('.tv.pc')).not.toBeNull();
    expect(one('.big')).toBeNull();
  });

  it('leaves the new side unnamed when no name is given', async () => {
    await set({ scene: 'swap' });

    expect(one('.side.new b')?.textContent).toBe('');
  });

  it.each([1, 0.5, 0])('draws the request to accept with %s of the time left', async (left) => {
    await set({ scene: 'allow', left });

    expect(one<SVGElement>('.time')?.style.getPropertyValue('--left')).toBe(String(left));
    expect(one('.big .ask')).not.toBeNull();
    expect(one('.remote b')?.textContent).toBe('OK');
  });

  it('starts with all the time to accept left', async () => {
    await set({ scene: 'allow' });

    expect(one<SVGElement>('.time')?.style.getPropertyValue('--left')).toBe('1');
  });

  const details = [
    '.time',
    '.ask',
    '.show',
    '.beam',
    '.no',
    '.lock',
    '.yes-mark',
    '.remote',
    '.bit',
  ];

  it.each<[AddScene, string[]]>([
    ['off', []],
    ['allow', ['.time', '.ask', '.remote']],
    ['code', ['.show']],
    ['link', ['.beam']],
    ['refused', ['.no']],
    ['locked', ['.lock']],
    ['done', ['.yes-mark', '.bit']],
  ])('draws on the big TV only what belongs to %s', async (scene, expected) => {
    await set({ scene });

    expect(all('.tv.big')).toHaveLength(1);
    expect(one('.src')).toBeNull();
    expect(details.filter((selector) => one(selector))).toEqual(expected);
  });

  it('draws the six places of the code', async () => {
    await set({ scene: 'code' });

    expect(all('.show i')).toHaveLength(6);
  });

  it('spreads the party of the end around the TV', async () => {
    await set({ scene: 'done' });

    const bits = [...all('.bit')] as HTMLElement[];
    const place = (at: number) => [
      bits[at].style.getPropertyValue('--x'),
      bits[at].style.getPropertyValue('--y'),
    ];

    expect(bits).toHaveLength(14);
    expect(place(0)).toEqual(['175px', '0px']);
    expect(place(7)).toEqual(['-175px', '0px']);
    expect(new Set(bits.map((_, at) => place(at).join())).size).toBe(14);
  });

  it('grows the big TV from the given place and keeps it between scenes', async () => {
    const from = 'translate(10px, 20px) scale(0.3)';
    await set({ scene: 'allow', from });
    const big = one('.tv.big');

    expect(big?.style.getPropertyValue('--from')).toBe(from);

    await set({ scene: 'done' });

    expect(one('.tv.big')).toBe(big);
    expect(host.getAttribute('data-scene')).toBe('done');
    expect(one('.remote')).toBeNull();
  });

  it('sets no starting place when none is given', async () => {
    await set({ scene: 'off' });

    expect(one('.tv.big')?.style.getPropertyValue('--from')).toBe('');
  });

  it('draws an empty big TV for a scene it does not know', async () => {
    await set({ scene: 'unknown' });

    expect(all('.tv.big')).toHaveLength(1);
    expect(details.filter((selector) => one(selector))).toEqual([]);
  });
});
