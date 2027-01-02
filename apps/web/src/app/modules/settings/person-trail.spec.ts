import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { LoadingSkeleton } from '../../shared/ui/skeleton/loading-skeleton';
import { AuditApi } from './audit-api';
import { formatWhen } from './audit-labels';
import { AuditItem, AuditPage, EMPTY_QUERY } from './audit-model';
import { PersonTrail } from './person-trail';

const AT = '2026-03-04T15:30:00Z';

const item = (id: string, over: Partial<AuditItem> = {}): AuditItem => ({
  id,
  module: 'identity',
  action: 'something-new',
  outcome: 'success',
  occurredAt: AT,
  actor: { id: 'p1', displayName: 'Ana' },
  targetAccount: null,
  target: null,
  detail: null,
  ip: null,
  userAgent: null,
  ...over,
});

const page = (items: AuditItem[], nextCursor: string | null = null): AuditPage => ({
  items,
  nextCursor,
});

function deferred() {
  let resolve!: (value: AuditPage) => void;
  const promise = new Promise<AuditPage>((done) => (resolve = done));
  return { promise, resolve };
}

describe('PersonTrail', () => {
  const api = { list: vi.fn() };

  beforeEach(() => {
    api.list.mockReset().mockResolvedValue(page([]));
    TestBed.configureTestingModule({ providers: [{ provide: AuditApi, useValue: api }] });
  });

  async function render() {
    const fixture = TestBed.createComponent(PersonTrail);
    fixture.componentRef.setInput('personId', 'p1');
    const el = fixture.nativeElement as HTMLElement;
    const settle = async () => {
      await new Promise((done) => setTimeout(done));
      fixture.detectChanges();
    };
    const button = (text: string) =>
      Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
    const press = async (text: string) => {
      button(text)!.click();
      await settle();
    };
    const texts = (selector: string) =>
      Array.from(el.querySelectorAll(selector), (node) => node.textContent?.trim());
    const skeleton = () => fixture.debugElement.query(By.directive(LoadingSkeleton));
    fixture.detectChanges();
    await settle();
    return { fixture, el, settle, button, press, texts, skeleton };
  }

  it('asks for the first page of the person', async () => {
    await render();

    expect(api.list.mock.calls).toEqual([[{ ...EMPTY_QUERY, person: 'p1' }, null]]);
  });

  it('shows only the skeleton while the first page is on its way', async () => {
    api.list.mockReturnValue(deferred().promise);

    const { el, skeleton, button } = await render();

    expect(skeleton()).not.toBeNull();
    expect(el.querySelector('.empty')).toBeNull();
    expect(el.querySelector('ul')).toBeNull();
    expect(button('Carregar Mais')).toBeUndefined();
  });

  it('says there is no activity when the page is empty', async () => {
    const { el, skeleton, button } = await render();

    expect(el.querySelector('.empty')?.textContent).toContain('Nenhuma atividade ainda.');
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(skeleton()).toBeNull();
    expect(button('Carregar Mais')).toBeUndefined();
  });

  it('adds the target to the title only when it is not the person', async () => {
    api.list.mockResolvedValue(
      page([
        item('1', { targetAccount: { id: 'p1', displayName: 'Ana' } }),
        item('2', { targetAccount: { id: 'p2', displayName: 'Bia' } }),
        item('3'),
      ]),
    );

    const { texts } = await render();

    expect(texts('.ui-row-title')).toEqual(['Outra ação', 'Outra ação: Bia', 'Outra ação']);
  });

  it('names a session ended by the system with the words of the trail', async () => {
    api.list.mockResolvedValue(
      page([item('1', { action: 'refresh_reuse_detected', actor: null, detail: 'no-key' })]),
    );

    const { el, texts } = await render();

    expect(texts('.ui-row-title')).toEqual(['Sessão encerrada pelo sistema por segurança']);
    expect(el.textContent).not.toContain('no-key');
  });

  it('names who acted only when it was not the person', async () => {
    api.list.mockResolvedValue(
      page([
        item('1'),
        item('2', { actor: { id: 'p2', displayName: 'Bia' } }),
        item('3', { actor: { id: 'p3', displayName: null } }),
        item('4', { actor: null }),
      ]),
    );

    const { texts } = await render();
    const when = formatWhen(AT);

    expect(texts('.ui-row-sub')).toEqual([
      when,
      `Bia · ${when}`,
      `Conta apagada · ${when}`,
      `Sem conta · ${when}`,
    ]);
  });

  it('appends the next page and drops the button at the end', async () => {
    api.list.mockResolvedValueOnce(page([item('1')], 'c1'));
    const next = deferred();
    api.list.mockReturnValueOnce(next.promise);
    const { el, button, press, settle, skeleton } = await render();

    await press('Carregar Mais');

    expect(api.list).toHaveBeenLastCalledWith({ ...EMPTY_QUERY, person: 'p1' }, 'c1');
    expect(button('Carregar Mais')?.disabled).toBe(true);
    expect(skeleton()).toBeNull();

    next.resolve(page([item('2')]));
    await settle();

    expect(el.querySelectorAll('li')).toHaveLength(2);
    expect(button('Carregar Mais')).toBeUndefined();
  });

  it('offers to retry when the first page fails', async () => {
    api.list.mockRejectedValueOnce(new Error('offline'));
    const { el, press, skeleton } = await render();

    expect(el.querySelector('[role="alert"]')?.textContent).toContain(
      'Não foi possível carregar as atividades.',
    );
    expect(el.querySelector('.empty')).toBeNull();
    expect(skeleton()).toBeNull();

    api.list.mockResolvedValue(page([item('1')]));
    await press('Tentar de Novo');

    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(el.querySelectorAll('li')).toHaveLength(1);
  });

  it('keeps the rows and retries from the same cursor when a later page fails', async () => {
    api.list
      .mockResolvedValueOnce(page([item('1')], 'c1'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(page([item('2')]));
    const { el, button, press } = await render();

    await press('Carregar Mais');

    expect(el.querySelectorAll('li')).toHaveLength(1);
    expect(el.querySelector('[role="alert"]')).not.toBeNull();
    expect(button('Carregar Mais')).toBeUndefined();

    await press('Tentar de Novo');

    expect(api.list).toHaveBeenLastCalledWith({ ...EMPTY_QUERY, person: 'p1' }, 'c1');
    expect(el.querySelectorAll('li')).toHaveLength(2);
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it('asks again when the skeleton gives up waiting', async () => {
    api.list.mockReturnValueOnce(deferred().promise);
    const { el, settle, skeleton } = await render();
    api.list.mockResolvedValue(page([item('1')]));

    skeleton().triggerEventHandler('retried');
    await settle();

    expect(api.list).toHaveBeenCalledTimes(2);
    expect(el.querySelectorAll('li')).toHaveLength(1);
  });

  it('does not repeat the rows when the answer that was late also arrives', async () => {
    const late = deferred();
    api.list.mockReturnValueOnce(late.promise);
    const { el, settle, skeleton } = await render();
    api.list.mockResolvedValue(page([item('1')]));
    skeleton().triggerEventHandler('retried');
    await settle();

    late.resolve(page([item('1')]));
    await settle();

    expect(el.querySelectorAll('li')).toHaveLength(1);
  });

  it('starts over when the person changes', async () => {
    api.list.mockResolvedValueOnce(page([item('1')], 'c1'));
    const { fixture, el, button, settle } = await render();
    api.list.mockResolvedValue(page([item('2'), item('3')]));

    fixture.componentRef.setInput('personId', 'p2');
    fixture.detectChanges();
    await settle();

    expect(api.list).toHaveBeenLastCalledWith({ ...EMPTY_QUERY, person: 'p2' }, null);
    expect(el.querySelectorAll('li')).toHaveLength(2);
    expect(button('Carregar Mais')).toBeUndefined();
  });

  it('discards a late page of the previous person', async () => {
    const late = deferred();
    api.list.mockReturnValueOnce(late.promise);
    const { fixture, el, button, settle, texts } = await render();
    api.list.mockResolvedValue(page([item('2', { actor: null })]));
    fixture.componentRef.setInput('personId', 'p2');
    fixture.detectChanges();
    await settle();

    late.resolve(page([item('1')], 'stale'));
    await settle();

    expect(el.querySelectorAll('li')).toHaveLength(1);
    expect(texts('.ui-row-sub')).toEqual([`Sem conta · ${formatWhen(AT)}`]);
    expect(button('Carregar Mais')).toBeUndefined();
  });
});
