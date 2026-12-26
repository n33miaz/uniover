import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TvInputs } from '../data/tv-inputs';
import { TvStore } from '../data/tv-store';
import { createFakeTvStore } from '../tv-test-kit';
import { InputButton, InputSheetRequest } from './input-button';

const MENU_NAME = 'Entradas: abrir o menu da TV';

describe('InputButton', () => {
  const listable = signal(false);
  const menuKey = signal(false);
  const keysLive = signal(true);
  const asked = vi.fn<(button: HTMLElement) => void>();
  let store: ReturnType<typeof createFakeTvStore>;
  let fixture: ReturnType<typeof TestBed.createComponent<InputButton>>;

  const button = () => (fixture.nativeElement as HTMLElement).querySelector('button');
  const render = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const open = async (where: { listable: boolean; menuKey: boolean }) => {
    listable.set(where.listable);
    menuKey.set(where.menuKey);
    fixture = TestBed.createComponent(InputButton);
    await render();
  };

  beforeEach(() => {
    vi.resetAllMocks();
    keysLive.set(true);
    store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: { ...store, keysLive } },
        { provide: TvInputs, useValue: { listable, menuKey } },
      ],
    });
    TestBed.inject(InputSheetRequest).asked.subscribe(asked);
  });

  it('is absent for a TV that neither lists its inputs nor has the key', async () => {
    await open({ listable: false, menuKey: false });
    expect(button()).toBeNull();
  });

  it.each([true, false])(
    'asks for the sheet with the tapped button where the TV lists inputs (key: %s)',
    async (hasKey) => {
      await open({ listable: true, menuKey: hasKey });
      expect(button()!.textContent?.trim()).toBe('Entradas');
      expect(button()!.getAttribute('aria-haspopup')).toBe('dialog');
      expect(button()!.hasAttribute('aria-label')).toBe(false);
      expect(button()!.hasAttribute('title')).toBe(false);

      button()!.click();

      expect(asked.mock.calls).toEqual([[button()]]);
      expect(store.sendKey).not.toHaveBeenCalled();
    },
  );

  it('sends the input key and names the menu of the TV where the inputs are not listed', async () => {
    await open({ listable: false, menuKey: true });
    expect(button()!.textContent?.trim()).toBe('Entradas');
    expect(button()!.hasAttribute('aria-haspopup')).toBe(false);
    expect(button()!.getAttribute('aria-label')).toBe(MENU_NAME);
    expect(button()!.title).toBe(MENU_NAME);

    button()!.click();

    expect(store.sendKey.mock.calls).toEqual([['INPUT']]);
    expect(asked).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'does nothing while the keys are off, and works once they return (listable: %s)',
    async (lists) => {
      keysLive.set(false);
      await open({ listable: lists, menuKey: true });
      expect(button()!.disabled).toBe(true);

      button()!.click();
      expect(asked).not.toHaveBeenCalled();
      expect(store.sendKey).not.toHaveBeenCalled();

      keysLive.set(true);
      await render();
      button()!.click();
      expect(asked.mock.calls.length + store.sendKey.mock.calls.length).toBe(1);
    },
  );

  it('follows the TV when what it offers changes', async () => {
    await open({ listable: false, menuKey: true });

    listable.set(true);
    await render();
    expect(button()!.getAttribute('aria-haspopup')).toBe('dialog');
    expect(button()!.hasAttribute('aria-label')).toBe(false);
    button()!.click();
    expect(asked).toHaveBeenCalledTimes(1);
    expect(store.sendKey).not.toHaveBeenCalled();

    listable.set(false);
    menuKey.set(false);
    await render();
    expect(button()).toBeNull();
  });
});
