import { TestBed } from '@angular/core/testing';
import { RestReminder } from './rest-reminder';

interface Global {
  Capacitor?: unknown;
}

function install(plugin: object): void {
  (window as Global).Capacitor = { Plugins: { UniOverRest: plugin } };
}

describe('RestReminder', () => {
  afterEach(() => {
    delete (window as Global).Capacitor;
  });

  it('asks the app for the instant and takes it back', () => {
    const plugin = { set: vi.fn(async () => ({})), cancel: vi.fn(async () => ({})) };
    install(plugin);
    const reminder = TestBed.inject(RestReminder);

    reminder.set(1_000);
    reminder.cancel();

    expect(plugin.set).toHaveBeenCalledExactlyOnceWith({ at: 1_000 });
    expect(plugin.cancel).toHaveBeenCalledOnce();
  });

  it('does nothing in a browser and in an app without the function', () => {
    const reminder = TestBed.inject(RestReminder);
    expect(() => reminder.set(1_000)).not.toThrow();

    (window as Global).Capacitor = { Plugins: {} };
    expect(() => reminder.set(1_000)).not.toThrow();
    expect(() => reminder.cancel()).not.toThrow();
  });

  it.each([
    ['rejects', () => Promise.reject(new Error('no_alarm'))],
    [
      'throws',
      () => {
        throw new Error('failed');
      },
    ],
    ['answers nothing', () => undefined],
  ])('keeps quiet when the app %s', async (_name, answer) => {
    install({ set: answer, cancel: answer });
    const reminder = TestBed.inject(RestReminder);

    expect(() => reminder.set(1_000)).not.toThrow();
    expect(() => reminder.cancel()).not.toThrow();
    // An unhandled rejection would fail the run here.
    await new Promise((resolve) => setTimeout(resolve));
  });
});
