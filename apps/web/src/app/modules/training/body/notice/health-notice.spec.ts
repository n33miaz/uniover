import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { fullNoticeTexts, HealthNotice } from './health-notice';
import { BodyNoticeStore } from './notice-store';

describe('HealthNotice', () => {
  const prototype = HTMLDialogElement.prototype;
  const seen = signal<boolean | null>(null);
  const acknowledge = vi.fn(async () => seen.set(true));
  let missing: ('showModal' | 'close')[];
  let fixture: ComponentFixture<HealthNotice>;

  beforeEach(() => {
    seen.set(null);
    acknowledge.mockClear();
    // jsdom may not have the modal methods: what is added here is removed after each test.
    missing = (['showModal', 'close'] as const).filter((name) => !(name in prototype));
    for (const name of missing) {
      Object.defineProperty(prototype, name, {
        value: () => undefined,
        configurable: true,
        writable: true,
      });
    }
    vi.spyOn(prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    vi.spyOn(prototype, 'close').mockImplementation(function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    });
    TestBed.configureTestingModule({
      providers: [{ provide: BodyNoticeStore, useValue: { seen: seen.asReadonly(), acknowledge } }],
    });
    fixture = TestBed.createComponent(HealthNotice);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    for (const name of missing) Reflect.deleteProperty(prototype, name);
  });

  const host = () => fixture.nativeElement as HTMLElement;
  const find = <T extends Element = HTMLElement>(selector: string) =>
    host().querySelector<T>(selector);
  const items = (root: string) =>
    Array.from(host().querySelectorAll(`${root} li`), (li) => li.textContent?.trim());

  async function show(value: boolean | null): Promise<void> {
    seen.set(value);
    await fixture.whenStable();
  }

  async function click(selector: string): Promise<void> {
    find<HTMLButtonElement>(selector)!.click();
    await fixture.whenStable();
  }

  it('lists four distinct, non-empty full texts', () => {
    const texts = fullNoticeTexts();
    expect(texts).toHaveLength(4);
    expect(new Set(texts).size).toBe(4);
    expect(texts.every((text) => text.trim().length > 0)).toBe(true);
  });

  it('shows the full notice on the page, in order, while it has not been accepted', async () => {
    await show(false);

    expect(items('section.full')).toEqual(fullNoticeTexts());
    const title = find('section.full')!.getAttribute('aria-labelledby');
    expect(find(`#${title}`)?.textContent?.trim()).toBe('Antes de Começar');
    expect(find('button.short')).toBeNull();
    expect(find('dialog')).toBeNull();
  });

  it.each([null, true])('shows only the short card when seen is %j', async (value) => {
    await show(value);

    expect(find('button.short')?.getAttribute('aria-haspopup')).toBe('dialog');
    expect(find('section.full')).toBeNull();
    expect(find('dialog')).toBeNull();
  });

  it('replaces the full notice with the short card after "Entendi"', async () => {
    await show(false);

    await click('section.full button');

    expect(acknowledge).toHaveBeenCalledTimes(1);
    expect(find('section.full')).toBeNull();
    expect(find('button.short')).not.toBeNull();
    expect(find('dialog')).toBeNull();
  });

  it('opens the full text in a sheet from the short card and can reopen it', async () => {
    await show(true);

    for (let round = 0; round < 2; round++) {
      await click('button.short');

      expect(find('dialog')?.hasAttribute('open')).toBe(true);
      expect(find('dialog h2')?.textContent?.trim()).toBe('Aviso de Saúde');
      expect(items('dialog')).toEqual(fullNoticeTexts());

      await click('dialog .footer button');
      await vi.waitFor(() => expect(find('dialog')).toBeNull());
    }
    expect(acknowledge).not.toHaveBeenCalled();
  });
});
