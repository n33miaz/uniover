import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { networkProblem } from '../../core/auth/api-problem';
import { LoadingFrame } from '../../shared/ui/skeleton/loading-frame';
import { type PcHistoryItem, PcShareApi } from './pc-share-api';
import { PcShareHistory } from './pc-share-history';

const step = (displayName: string, more: Partial<PcHistoryItem> = {}): PcHistoryItem => ({
  at: '2026-12-25T12:00:00Z',
  action: 'pc_lock',
  outcome: 'success',
  userId: 'b',
  displayName,
  memberId: null,
  memberName: null,
  ...more,
});

describe('PcShareHistory', () => {
  const api = { history: vi.fn() };

  beforeEach(() => {
    api.history.mockReset().mockResolvedValue([]);
    TestBed.configureTestingModule({ providers: [{ provide: PcShareApi, useValue: api }] });
  });

  async function render() {
    const fixture = TestBed.createComponent(PcShareHistory);
    fixture.componentRef.setInput('pcId', 'p1');
    fixture.componentRef.setInput('name', 'Mesa');
    const el = fixture.nativeElement as HTMLElement;
    const settle = async () => {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    };
    const again = () =>
      (
        fixture.debugElement.query(By.directive(LoadingFrame)).componentInstance as LoadingFrame
      ).retried.emit();
    const rows = () =>
      [...el.querySelectorAll('li')].map((row) => [
        row.querySelector('.ui-row-title')?.textContent?.trim(),
        row.querySelector('.ui-row-sub')?.textContent?.trim().split(' · ')[0],
      ]);
    await settle();
    return { el, settle, again, rows };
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

  it('tells what happened on the computer in the words of the activities', async () => {
    api.history.mockResolvedValue([
      step('Alice', { action: 'pc_member_changed', memberId: 'b', memberName: 'Bruno' }),
      step('Bruno'),
      step('', { action: 'pc_new_thing' }),
    ]);
    const { el, rows } = await render();
    expect(rows()).toEqual([
      ['Acesso da pessoa ao computador alterado: Bruno', 'Alice'],
      ['PC bloqueado', 'Bruno'],
      ['Outra ação', 'Conta sem nome'],
    ]);
    const when = new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date('2026-12-25T12:00:00Z'));
    expect(el.querySelector('.ui-row-sub')?.textContent?.trim()).toBe(`Alice · ${when}`);
  });

  it('holds the place of the list until it arrives', async () => {
    const read = held();
    const { el, settle } = await render();
    expect(el.querySelector('app-loading-frame')).not.toBeNull();
    expect(el.textContent).not.toContain('Nada ainda.');
    read.resolve([]);
    await settle();
    expect(el.querySelector('app-loading-frame')).toBeNull();
    expect(el.textContent).toContain('Nada ainda.');
  });

  it('says that the history did not come, and asks for it again', async () => {
    api.history.mockRejectedValueOnce(networkProblem());
    const { el, settle } = await render();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Não deu para ver');
    [...el.querySelectorAll('button')]
      .find((item) => item.textContent?.trim() === 'Tentar de Novo')!
      .click();
    await settle();
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(el.textContent).toContain('Nada ainda.');
  });

  it.each([
    ['arrives', (older: ReturnType<typeof held>) => older.resolve([step('Antigo')])],
    ['fails', (older: ReturnType<typeof held>) => older.reject(new Error('late'))],
  ])('keeps the newer list when an older read %s late', async (_, end) => {
    const older = held();
    const { el, settle, again, rows } = await render();
    api.history.mockResolvedValue([step('Novo')]);
    again();
    end(older);
    await settle();
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(rows()).toEqual([['PC bloqueado', 'Novo']]);
  });
});
