import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { WidgetPref } from '../../core/modules/module-prefs';
import { HomeEditSheet } from './home-edit-sheet';

const initial: WidgetPref[] = [
  { id: 'tv', size: 'small', enabled: true },
  { id: 'training', size: 'wide', enabled: true },
];

function tapAcrossBounds(
  dialog: HTMLDialogElement,
  downTarget: Element,
  upTarget: Element,
  down: { x: number; y: number },
  up: { x: number; y: number },
): void {
  const pointerDown = Object.assign(
    new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: down.x, clientY: down.y }),
    { isPrimary: true },
  );
  downTarget.dispatchEvent(pointerDown);
  upTarget.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: up.x, clientY: up.y }));
}

@Component({
  imports: [HomeEditSheet],
  template: `<app-home-edit-sheet
    [widgets]="widgets()"
    [plannedIds]="planned"
    (changed)="save($event)"
    (closed)="closed = true"
  />`,
})
class Host {
  widgets = signal(initial);
  planned: ReadonlySet<string> | null = null;
  /** Every list the sheet sent, in order; the last one is what the home shows. */
  readonly sent: (readonly WidgetPref[])[] = [];
  closed = false;

  save(next: readonly WidgetPref[]): void {
    this.sent.push(next);
    this.widgets.set([...next]);
  }
}

describe('HomeEditSheet', () => {
  const order = (el: HTMLElement) =>
    Array.from(el.querySelectorAll<HTMLElement>('.row')).map((row) => row.dataset['id']);

  async function render(saved?: WidgetPref[]) {
    const fixture = TestBed.createComponent(Host);
    if (saved) fixture.componentInstance.widgets.set(saved);
    await fixture.whenStable();
    return { host: fixture.componentInstance, el: fixture.nativeElement as HTMLElement, fixture };
  }

  it('opens in the same frame as the TV control: title, groups of rows, restore and Concluir', async () => {
    const { el } = await render();
    const dialog = el.querySelector('app-customize-frame dialog')!;
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(dialog.querySelector('h2')?.textContent?.trim()).toBe('Personalizar');
    expect(el.querySelectorAll('.block > .ui-group > .row')).toHaveLength(2);
    expect(
      [...dialog.querySelectorAll('.footer button')].map((b) => b.textContent?.trim()),
    ).toEqual(['Voltar ao Padrão', 'Concluir']);
  });

  it('brings back the order and the modules of the catalog at once, and has nothing to restore after it', async () => {
    const { host, el, fixture } = await render([
      { id: 'training', size: 'small', enabled: false },
      { id: 'tv', size: 'wide', enabled: true },
    ]);
    const restore = el.querySelector<HTMLButtonElement>('.restore')!;
    expect(order(el)).toEqual(['training', 'tv']);
    expect(restore.disabled).toBe(false);
    restore.click();
    await fixture.whenStable();
    expect(order(el)).toEqual(['tv', 'training']);
    expect(host.sent).toEqual([
      [
        { id: 'tv', size: 'small', enabled: true },
        { id: 'training', size: 'small', enabled: true },
      ],
    ]);
    expect(restore.disabled).toBe(true);
    expect(host.closed).toBe(false);
  });

  it('disables moving up the first and down the last, with accessible names', async () => {
    const { el } = await render();
    const up = el.querySelectorAll<HTMLButtonElement>('.up');
    const down = el.querySelectorAll<HTMLButtonElement>('.down');
    expect(up[0].disabled).toBe(true);
    expect(down[1].disabled).toBe(true);
    expect(down[0].getAttribute('aria-label')).toBe('Descer TV');
    expect(up[1].getAttribute('aria-label')).toBe('Subir Treino');
  });

  it('sends each change at once, with the sheet still open', async () => {
    const { host, el, fixture } = await render();
    el.querySelector<HTMLButtonElement>('.down')!.click();
    await fixture.whenStable();
    expect(host.sent.at(-1)?.map((w) => w.id)).toEqual(['training', 'tv']);
    const checkbox = el.querySelectorAll<HTMLInputElement>('.show input')[1];
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(host.sent).toHaveLength(2);
    expect(host.sent.at(-1)?.[1]).toMatchObject({ id: 'tv', enabled: false });
    expect(host.closed).toBe(false);
  });

  it('keeps the focus on the arrow that was pressed, or on its pair at the end of the list', async () => {
    const { el, fixture } = await render([
      ...initial,
      { id: 'shopping', size: 'small', enabled: true },
    ]);
    document.body.append(el);
    const down = () => el.querySelector<HTMLButtonElement>('[data-id="tv"] .down')!;
    down().click();
    await fixture.whenStable();
    expect(document.activeElement).toBe(down());
    down().click();
    await fixture.whenStable();
    expect(document.activeElement).toBe(el.querySelector('[data-id="tv"] .up'));
  });

  it('moves a row up and keeps the focus on its arrow, or on the pair at the top of the list', async () => {
    const { host, el, fixture } = await render([
      ...initial,
      { id: 'shopping', size: 'small', enabled: true },
    ]);
    document.body.append(el);
    const up = () => el.querySelector<HTMLButtonElement>('[data-id="shopping"] .up')!;
    up().click();
    await fixture.whenStable();
    expect(host.sent.at(-1)?.map((w) => w.id)).toEqual(['tv', 'shopping', 'training']);
    expect(document.activeElement).toBe(up());
    up().click();
    await fixture.whenStable();
    expect(host.sent.at(-1)?.map((w) => w.id)).toEqual(['shopping', 'tv', 'training']);
    expect(document.activeElement).toBe(el.querySelector('[data-id="shopping"] .down'));
  });

  it('keeps a module the catalog does not know usable, with its id as the name and the TV drawing', async () => {
    const { host, el, fixture } = await render([
      { id: 'tv', size: 'small', enabled: true },
      { id: 'retired', size: 'wide', enabled: false },
    ]);
    expect(el.querySelectorAll('.block')).toHaveLength(1);
    const row = (id: string) => el.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
    const drawing = (id: string) =>
      [...row(id).querySelectorAll('.ico path')].map((path) => path.getAttribute('d'));
    expect(row('retired').querySelector('.name')?.textContent?.trim()).toBe('retired');
    expect(row('retired').querySelector('input')?.getAttribute('aria-label')).toBe(
      'Mostrar retired na Início',
    );
    expect(drawing('retired')).toEqual(drawing('tv'));

    el.querySelector<HTMLButtonElement>('.restore')!.click();
    await fixture.whenStable();
    expect(host.sent.at(-1)).toContainEqual({ id: 'retired', size: 'wide', enabled: true });
  });

  it('puts the modules that do not work yet in a group of their own, and nothing crosses it', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.planned = new Set(['health', 'monitor']);
    fixture.componentInstance.widgets.set(
      ['tv', 'training', 'health', 'monitor'].map((id) => ({ id, size: 'small', enabled: true })),
    );
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const groups = [...el.querySelectorAll<HTMLElement>('.block')];
    expect(groups.map((group) => group.querySelector('.label')?.textContent?.trim())).toEqual([
      'Módulos',
      'Em Breve',
    ]);
    expect(groups.map(order)).toEqual([
      ['tv', 'training'],
      ['health', 'monitor'],
    ]);
    const disabled = (id: string, way: string) =>
      el.querySelector<HTMLButtonElement>(`[data-id="${id}"] .${way}`)!.disabled;
    expect(disabled('training', 'down')).toBe(true);
    expect(disabled('health', 'up')).toBe(true);

    // Dragged over a row of the other group: the order stays.
    (el.ownerDocument as { elementFromPoint?: unknown }).elementFromPoint = () =>
      el.querySelector('[data-id="tv"]');
    for (const list of el.querySelectorAll<HTMLElement>('.rows'))
      list.setPointerCapture = () => undefined;
    const grip = el.querySelector('[data-id="health"] .grip')!;
    for (const type of ['pointerdown', 'pointermove', 'pointerup'])
      grip.dispatchEvent(new Event(type, { bubbles: true }));
    await fixture.whenStable();
    expect(fixture.componentInstance.sent).toEqual([]);
  });

  it('names each switch after its module and has no size choice or explanatory text', async () => {
    const { el } = await render();
    const labels = Array.from(el.querySelectorAll('.show input')).map((i) =>
      i.getAttribute('aria-label'),
    );
    expect(labels).toEqual(['Mostrar TV na Início', 'Mostrar Treino na Início']);
    expect(el.querySelectorAll('.size, .hint')).toHaveLength(0);
  });

  it('closes with the native cancel event (Esc) and keeps what was changed', async () => {
    const { host, el, fixture } = await render();
    el.querySelector<HTMLButtonElement>('.down')!.click();
    await fixture.whenStable();
    el.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(host.closed).toBe(true);
    expect(host.widgets().map((w) => w.id)).toEqual(['training', 'tv']);
  });

  it('closes on the backdrop, keeps clicks inside open, and waits for the exit motion', async () => {
    const { host, el } = await render();
    const dialog = el.querySelector('dialog')!;
    Object.defineProperty(dialog, 'getBoundingClientRect', {
      value: () => ({ left: 10, top: 10, right: 300, bottom: 500 }),
    });

    const row = el.querySelector('.row')!;
    tapAcrossBounds(dialog, row, row, { x: 20, y: 20 }, { x: 20, y: 20 });
    tapAcrossBounds(dialog, dialog, row, { x: 0, y: 0 }, { x: 20, y: 20 });
    tapAcrossBounds(dialog, row, dialog, { x: 20, y: 20 }, { x: 0, y: 0 });
    tapAcrossBounds(dialog, dialog, dialog, { x: 20, y: 20 }, { x: 20, y: 20 });
    expect(host.closed).toBe(false);

    let finish!: () => void;
    const finished = new Promise<void>((resolve) => (finish = resolve));
    dialog.getAnimations = () =>
      [
        { finished, effect: { getComputedTiming: () => ({ iterations: 1 }) } },
      ] as unknown as Animation[];
    tapAcrossBounds(dialog, dialog, dialog, { x: 0, y: 0 }, { x: 0, y: 0 });
    expect(dialog.classList.contains('closing')).toBe(true);
    expect(host.closed).toBe(false);

    finish();
    await vi.waitFor(() => expect(host.closed).toBe(true));
  });

  it('lists the planned modules too, each with its name and its own glyph', async () => {
    // A folha copia a lista ao abrir: a lista completa tem de estar pronta antes da primeira renderização.
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.widgets.set([
      ...initial,
      ...['health', 'monitor', 'network', 'backup', 'notifications', 'pc'].map((id) => ({
        id,
        size: 'small' as const,
        enabled: true,
      })),
    ]);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const names = Array.from(el.querySelectorAll('.row .name')).map((n) => n.textContent?.trim());
    expect(names).toEqual([
      'TV',
      'Treino',
      'Saúde e Eventos',
      'Monitor dos Serviços',
      'Rede da Casa',
      'Backup de Fotos',
      'Avisos',
      'PC',
    ]);
    const drawings = Array.from(el.querySelectorAll('.row .ico')).map((icon) =>
      Array.from(icon.querySelectorAll('path'))
        .map((path) => path.getAttribute('d'))
        .join('|'),
    );
    expect(new Set(drawings).size).toBe(8);
  });

  it('reorders by dragging the handle over another row, and sends it once, on release', async () => {
    const { host, el, fixture } = await render();
    const rows = el.querySelectorAll<HTMLElement>('.row');
    const doc = el.ownerDocument;
    (doc as { elementFromPoint?: unknown }).elementFromPoint = () => rows[1];
    const grip = rows[0].querySelector('.grip')!;
    // O jsdom recusa capturar um ponteiro que não está ativo; este toque é sintético.
    el.querySelector<HTMLElement>('.rows')!.setPointerCapture = () => undefined;
    grip.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    grip.dispatchEvent(new Event('pointermove', { bubbles: true }));
    await fixture.whenStable();
    expect(order(el)).toEqual(['training', 'tv']);
    expect(host.sent).toEqual([]);
    grip.dispatchEvent(new Event('pointerup', { bubbles: true }));
    grip.dispatchEvent(new Event('lostpointercapture', { bubbles: true }));
    await fixture.whenStable();
    expect(host.sent.map((list) => list.map((w) => w.id))).toEqual([['training', 'tv']]);
  });

  it('closed in the middle of a drag, keeps the order on the screen', async () => {
    const { host, el, fixture } = await render();
    const rows = el.querySelectorAll<HTMLElement>('.row');
    (el.ownerDocument as { elementFromPoint?: unknown }).elementFromPoint = () => rows[1];
    el.querySelector<HTMLElement>('.rows')!.setPointerCapture = () => undefined;
    const grip = rows[0].querySelector('.grip')!;
    grip.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    grip.dispatchEvent(new Event('pointermove', { bubbles: true }));
    await fixture.whenStable();
    el.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(host.widgets().map((w) => w.id)).toEqual(['training', 'tv']);
    expect(host.closed).toBe(true);
  });

  describe('a drag and its pointer', () => {
    const pointer = (type: string, pointerId: number) =>
      Object.assign(new MouseEvent(type, { bubbles: true }), { pointerId });

    async function dragUp() {
      const { el, fixture } = await render();
      const list = el.querySelector<HTMLElement>('.rows')!;
      const rows = () => Array.from(el.querySelectorAll<HTMLElement>('.row'));
      const order = () => rows().map((row) => row.dataset['id']);
      const grip = (id: string) => el.querySelector<HTMLElement>(`[data-id="${id}"] .grip`)!;
      let over = 'tv';
      (el.ownerDocument as { elementFromPoint?: unknown }).elementFromPoint = () =>
        el.querySelector(`[data-id="${over}"]`);
      // O jsdom não captura ponteiro: só registra quem pediu a captura.
      const captured: Element[] = [];
      for (const node of [list, grip('training')]) {
        node.setPointerCapture = () => captured.push(node);
      }
      const send = async (target: Element, type: string, pointerId = 1) => {
        target.dispatchEvent(pointer(type, pointerId));
        await fixture.whenStable();
      };
      await send(grip('training'), 'pointerdown');
      await send(grip('training'), 'pointermove');
      expect(order()).toEqual(['training', 'tv']);
      const hover = async (id: string, pointerId = 1) => {
        over = id;
        await send(list, 'pointermove', pointerId);
      };
      const active = () => el.querySelector('.row.dragging') !== null;
      return { list, captured, grip, send, hover, order, active };
    }

    it('ends an upward drag released away from the handle', async () => {
      const { list, captured, send, hover, order, active } = await dragUp();
      // A captura fica na lista, que não muda de lugar quando as linhas trocam.
      expect(captured).toEqual([list]);
      await send(list, 'pointerup');
      expect(active()).toBe(false);
      await hover('tv');
      expect(order()).toEqual(['training', 'tv']);
    });

    it('ends with the order it has when the capture is lost', async () => {
      const { list, send, order, active } = await dragUp();
      await send(list, 'lostpointercapture');
      expect(active()).toBe(false);
      expect(order()).toEqual(['training', 'tv']);
    });

    it('follows only the pointer that started it', async () => {
      const { list, grip, send, hover, order, active } = await dragUp();
      await send(grip('tv'), 'pointerdown', 2);
      await hover('tv', 2);
      await send(list, 'pointerup', 2);
      expect(active()).toBe(true);
      expect(order()).toEqual(['training', 'tv']);
      await hover('tv');
      expect(order()).toEqual(['tv', 'training']);
    });
  });
});
