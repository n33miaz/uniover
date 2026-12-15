import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  DirectChannel,
  DirectSignaling,
  PC_RTC_FACTORY,
} from '../../../core/direct/direct-channel';
import { AccountScope } from '../../../core/session/account-scope';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { PcStore } from '../data/pc-store';
import { PcScreenAccess } from '../data/screen-access';
import {
  DEFAULT_SCREEN_TIPS,
  SCREEN_TIPS_CONFIG,
  type ScreenTipsConfig,
  screenTips,
  screenTipsSeenKey,
} from '../data/screen-tips';
import { createFakePcStore } from '../pc-test-kit';
import { ScreenPage } from './screen.page';

function setup(options: { touch?: boolean; config?: ScreenTipsConfig; warm?: boolean } = {}) {
  const factory = vi.fn(() => null);
  TestBed.configureTestingModule({
    providers: [
      { provide: ClientTelemetry, useValue: { record: vi.fn() } },
      {
        provide: DirectChannel,
        useValue: { pcSessionId: signal('pc-session'), pcOfferRefusal: signal(null) },
      },
      { provide: PcStore, useValue: createFakePcStore() },
      { provide: DirectSignaling, useValue: { offer: vi.fn(), close: vi.fn() } },
      { provide: PC_RTC_FACTORY, useValue: factory },
      { provide: AccountScope, useValue: { id: signal('account-1') } },
      {
        provide: PcScreenAccess,
        useValue: {
          allowed: signal(true),
          accountCanView: signal(true),
          touch: signal(options.touch ?? true),
        },
      },
      { provide: SCREEN_TIPS_CONFIG, useValue: options.config ?? DEFAULT_SCREEN_TIPS },
    ],
  });
  const fixture = TestBed.createComponent(ScreenPage);
  if (options.warm) fixture.componentRef.setInput('warm', true);
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;
  return {
    fixture,
    root,
    factory,
    button: () => root.querySelector<HTMLButtonElement>('.tips-open'),
  };
}

describe('ScreenPage gestures tips', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('shows the gestures button before the screen opens, marked until the account opens it', async () => {
    const { fixture, root, button } = setup();
    expect(button()?.textContent).toContain('Gestos');
    expect(button()?.classList).toContain('fresh');

    button()!.click();
    fixture.detectChanges();
    await fixture.whenStable();

    const sheet = root.querySelector('app-pc-screen-tips-sheet');
    expect(sheet?.textContent).toContain('Dois toques');
    expect(sheet?.textContent).toContain('Arrastar janelas e arquivos');
    expect(sheet?.textContent).toContain('Zoom na imagem');
    expect(button()?.classList).not.toContain('fresh');
    expect(localStorage.getItem(screenTipsSeenKey('account-1'))).not.toBeNull();
  });

  it('closes the gestures sheet when the screen leaves the area on show, so the page behind it responds', async () => {
    const { fixture, root, button } = setup();
    button()!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(root.querySelector('app-pc-screen-tips-sheet')).not.toBeNull();

    // The module shell hides the screen layer (display:none) instead of destroying it: a modal left open would still
    // block every other element of the page.
    fixture.componentRef.setInput('active', false);
    fixture.detectChanges();
    expect(root.querySelector('app-pc-screen-tips-sheet')).toBeNull();
    expect(document.querySelector('dialog[open]')).toBeNull();

    // Back on the screen, the sheet does not come back by itself.
    fixture.componentRef.setInput('active', true);
    fixture.detectChanges();
    expect(root.querySelector('app-pc-screen-tips-sheet')).toBeNull();
  });

  it('keeps the dot away once the account has seen the tips on this device', () => {
    localStorage.setItem(screenTipsSeenKey('account-1'), '1');
    const { button } = setup();
    expect(button()?.classList).not.toContain('fresh');
  });

  it('hides the button when the parameter turns the tips off', () => {
    const { button } = setup({ config: { enabled: false, markUntilOpened: true } });
    expect(button()).toBeNull();
  });
});

describe('screenTips', () => {
  it('lists the touchpad gestures in touchpad mode', () => {
    const gestures = screenTips('pad', true).map((tip) => tip.gesture);
    expect(gestures).toContain('Arrastar um dedo');
    expect(gestures).not.toContain('Dois toques');
  });

  it('draws the two-finger tap as two touches, not as the zoom arrows', () => {
    const tip = screenTips('pad', true).find((item) => item.gesture === 'Toque com dois dedos');
    expect(tip?.icon).toBe('two-tap');
  });

  it('keeps only the buttons when the PC does not take touch', () => {
    expect(screenTips('direct', false).map((tip) => tip.icon)).toEqual(['keyboard', 'full']);
  });

  it('keeps every account id inside its own key', () => {
    expect(screenTipsSeenKey('a/b c')).toBe('uniover.pc.screen.tips.seen.a%2Fb%20c');
  });
});

describe('ScreenPage hosted warm by the module shell', () => {
  it('opens by itself, without the "Ver a tela" tap', () => {
    const { factory } = setup({ warm: true });
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('waits for the tap when it is a page of its own', () => {
    const { factory } = setup();
    expect(factory).not.toHaveBeenCalled();
  });

  it('leaves the gestures and stop buttons to the bottom keys and the menu', () => {
    const { root, button } = setup({ warm: true });
    expect(button()).toBeNull();
    expect(root.textContent).not.toContain('Parar');
  });
});
