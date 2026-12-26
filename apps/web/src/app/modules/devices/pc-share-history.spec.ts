import { TestBed } from '@angular/core/testing';
import { type PcHistoryItem, PcShareApi } from './pc-share-api';
import { PcShareHistory } from './pc-share-history';

const step = (displayName: string | null): PcHistoryItem =>
  ({
    at: '2026-12-25T12:00:00Z',
    action: 'pc_lock',
    outcome: 'success',
    userId: 'b',
    displayName,
    memberId: null,
    memberName: null,
  }) as PcHistoryItem;

describe('PcShareHistory edge cases', () => {
  const api = { history: vi.fn() };

  beforeEach(() => {
    api.history.mockReset().mockResolvedValue([]);
    TestBed.configureTestingModule({ providers: [{ provide: PcShareApi, useValue: api }] });
  });

  async function render() {
    const fixture = TestBed.createComponent(PcShareHistory);
    fixture.componentRef.setInput('pcId', 'p1');
    const el = fixture.nativeElement as HTMLElement;
    const settle = async () => {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    };
    const open = async () => {
      el.querySelector('button')!.click();
      await settle();
    };
    const change = async (version: number) => {
      fixture.componentRef.setInput('version', version);
      await settle();
    };
    const who = () =>
      [...el.querySelectorAll('.ui-row-sub')].map((row) => row.textContent!.trim().split(' · ')[0]);
    await settle();
    return { el, open, change, settle, who };
  }

  /** A read that the test answers when it wants. */
  function held() {
    let resolve: (items: PcHistoryItem[]) => void = () => undefined;
    let reject: (error: Error) => void = () => undefined;
    api.history.mockReturnValueOnce(
      new Promise<PcHistoryItem[]>((done, fail) => {
        resolve = done;
        reject = fail;
      }),
    );
    return { resolve, reject };
  }

  it('reads nothing on a change of the sheet before it is opened', async () => {
    const { change } = await render();
    await change(1);
    await change(2);
    expect(api.history).not.toHaveBeenCalled();
  });

  it('holds the place of the list until it arrives', async () => {
    const read = held();
    const { el, open, settle } = await render();
    await open();
    expect(el.querySelector('app-loading-frame')).not.toBeNull();
    expect(el.textContent).not.toContain('Nada ainda.');
    read.resolve([]);
    await settle();
    expect(el.querySelector('app-loading-frame')).toBeNull();
    expect(el.textContent).toContain('Nada ainda.');
  });

  it('names an account without a name and dates the step', async () => {
    api.history.mockResolvedValue([step(null)]);
    const { el, open, who } = await render();
    await open();
    expect(who()).toEqual(['Conta sem nome']);
    const when = new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date('2026-12-25T12:00:00Z'));
    expect(el.querySelector('.ui-row-sub')?.textContent?.trim()).toBe(`Conta sem nome · ${when}`);
  });

  it('keeps the newer list when an older one arrives late', async () => {
    const older = held();
    const { open, change, settle, who } = await render();
    await open();
    api.history.mockResolvedValue([step('Novo')]);
    await change(1);
    older.resolve([step('Antigo')]);
    await settle();
    expect(who()).toEqual(['Novo']);
  });

  it('ignores the failure of an older read', async () => {
    const older = held();
    const { el, open, change, settle, who } = await render();
    await open();
    api.history.mockResolvedValue([step('Novo')]);
    await change(1);
    older.reject(new Error('late'));
    await settle();
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(who()).toEqual(['Novo']);
  });

  it('says that a later read failed instead of showing the old list', async () => {
    api.history.mockResolvedValueOnce([step('Bruno')]).mockRejectedValueOnce(new Error('x'));
    const { el, open, change } = await render();
    await open();
    await change(1);
    expect(el.querySelector('[role="alert"]')).not.toBeNull();
    expect(el.querySelector('li')).toBeNull();
  });
});
