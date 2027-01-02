import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ClimateConnect } from './climate-connect';
import { ClimateStore, type ClimateFailure } from './climate-store';
import { makeUnit } from './climate-test-kit';
import type { ClimateUnit } from './climate-types';

describe('ClimateConnect', () => {
  const units = signal<readonly ClimateUnit[]>([]);
  const connection = signal('none');
  const connect = vi.fn<(token: string) => Promise<ClimateFailure | null>>();

  function open() {
    const fixture = TestBed.createComponent(ClimateConnect);
    fixture.detectChanges();
    const send = (fixture.componentInstance as unknown as { connect: typeof connect }).connect;
    return { fixture, send, el: fixture.nativeElement as HTMLElement };
  }

  beforeEach(() => {
    units.set([]);
    connection.set('none');
    connect.mockReset().mockResolvedValue(null);
    TestBed.configureTestingModule({
      imports: [ClimateConnect],
      providers: [{ provide: ClimateStore, useValue: { connection, units, connect } }],
    });
  });

  it('holds the steps from the sending on, so the last one is seen', async () => {
    const { fixture, send } = open();
    let held = false;
    connect.mockImplementation(async () => {
      held = fixture.componentInstance.held();
      units.set([makeUnit('Sala')]);
      return null;
    });
    await send('synthetic-token');
    expect(connect).toHaveBeenCalledExactlyOnceWith('synthetic-token');
    expect(held).toBe(true);
    expect(fixture.componentInstance.held()).toBe(true);
  });

  it('lets the page speak when the account has no unit', async () => {
    const { fixture, send } = open();
    await send('synthetic-token');
    expect(fixture.componentInstance.held()).toBe(false);
  });

  it.each([false, true])('goes back to what it was after a failure (held: %s)', async (held) => {
    const failure = { kind: 'climate-token-refused', text: 'x' };
    connect.mockResolvedValue(failure);
    const { fixture, send } = open();
    fixture.componentInstance.held.set(held);
    expect(await send('synthetic-token')).toBe(failure);
    expect(fixture.componentInstance.held()).toBe(held);
  });

  it('starts at the brand, or where a token is made when the saved one was refused', () => {
    expect(open().el.querySelector('h2')?.textContent?.trim()).toBe('Qual É a Marca?');
    connection.set('refused');
    const { el } = open();
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Crie um Token');
    expect(el.querySelector('[role=alert]')?.textContent?.trim()).toBe(
      'A marca não aceita mais o token guardado. Crie outro.',
    );
  });
});
