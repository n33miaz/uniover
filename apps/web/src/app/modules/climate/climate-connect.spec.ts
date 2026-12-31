import { signal, type WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { UnsavedWork } from '../../core/pwa/unsaved-work';
import { ClimateConnect } from './climate-connect';
import { ClimateStore } from './climate-store';

describe('ClimateConnect', () => {
  let fixture: ComponentFixture<ClimateConnect>;
  let store: {
    connection: WritableSignal<string>;
    connect: ReturnType<typeof vi.fn<(token: string, country: string) => Promise<string | null>>>;
  };
  let work: UnsavedWork;

  const screen = () => fixture.nativeElement as HTMLElement;
  const input = (id: string) => screen().querySelector<HTMLInputElement>(`#${id}`)!;
  const submit = () => {
    const event = new Event('submit', { cancelable: true });
    screen().querySelector('form')!.dispatchEvent(event);
    fixture.detectChanges();
    return event;
  };
  const type = (id: string, value: string) => {
    input(id).value = value;
    input(id).dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  const button = () => screen().querySelector<HTMLButtonElement>('button[type="submit"]')!;

  beforeEach(() => {
    store = {
      connection: signal('ok'),
      connect: vi
        .fn<(token: string, country: string) => Promise<string | null>>()
        .mockResolvedValue(null),
    };
    TestBed.configureTestingModule({
      imports: [ClimateConnect],
      providers: [{ provide: ClimateStore, useValue: store }],
    });
    work = TestBed.inject(UnsavedWork);
    fixture = TestBed.createComponent(ClimateConnect);
    fixture.detectChanges();
  });

  it('keeps the token private and enables submission only for a token and a two-letter country', () => {
    expect(input('climate-token').type).toBe('password');
    expect(input('climate-country').value).toBe('BR');
    expect(button().disabled).toBe(true);

    type('climate-token', '  private-token  ');
    expect(button().disabled).toBe(false);
    type('climate-country', 'U');
    expect(button().disabled).toBe(true);
    type('climate-country', 'USA');
    expect(button().disabled).toBe(true);
    type('climate-country', '  us  ');
    expect(button().disabled).toBe(false);
    type('climate-token', '   ');
    expect(button().disabled).toBe(true);
  });

  it('sends trimmed values with an uppercase country and clears the token after success', async () => {
    type('climate-token', '  my-token  ');
    type('climate-country', ' us ');
    submit();

    expect(store.connect).toHaveBeenCalledWith('my-token', 'US');
    expect(button().disabled).toBe(true);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(input('climate-token').value).toBe('');
    expect(button().disabled).toBe(true);
  });

  it('keeps the token and shows a returned failure, then clears the failure on retry', async () => {
    store.connect.mockResolvedValueOnce('Token inválido.').mockResolvedValueOnce(null);
    type('climate-token', 'still-here');
    submit();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(input('climate-token').value).toBe('still-here');
    expect(screen().querySelector('[role="alert"]')?.textContent?.trim()).toBe('Token inválido.');
    submit();
    expect(screen().querySelector('[role="alert"]')).toBeNull();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(input('climate-token').value).toBe('');
  });

  it('shows the refused-token banner when there is no form error', () => {
    store.connection.set('refused');
    fixture.detectChanges();

    expect(screen().querySelector('[role="alert"]')?.textContent).toContain(
      'A marca não aceita mais o token guardado.',
    );
  });

  it('registers a nonempty token as unsaved work and unregisters it when destroyed', () => {
    expect(work.hasUnsaved()).toBe(false);
    type('climate-token', 'token');
    expect(work.reasons()).toEqual(['form']);
    type('climate-token', '');
    expect(work.hasUnsaved()).toBe(false);

    type('climate-token', 'token');
    fixture.destroy();
    expect(work.hasUnsaved()).toBe(false);
  });

  it('ignores submission while busy and does not call the store for invalid values', async () => {
    type('climate-token', 'valid-token');
    type('climate-country', 'x');
    submit();
    expect(store.connect).not.toHaveBeenCalled();

    type('climate-country', 'BR');
    let finish: (failure: string | null) => void = () => undefined;
    store.connect.mockImplementation(
      () => new Promise<string | null>((resolve) => (finish = resolve)),
    );
    submit();
    submit();
    expect(store.connect).toHaveBeenCalledTimes(1);
    expect(button().disabled).toBe(true);
    finish(null);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(input('climate-token').value).toBe('');
  });
});
