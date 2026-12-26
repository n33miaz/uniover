import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, vi } from 'vitest';
import { setupBody } from '../../data/body/body-data-test-kit';
import type { LocalPhysicalAssessment } from '../../data/physical-assessments/physical-assessment';
import { AssessmentBodyTransferFlow } from './assessment-body-transfer-flow';
import { AssessmentBodyTransferPanel } from './assessment-body-transfer-panel';

type Measure = NonNullable<LocalPhysicalAssessment['measurements']>[number];

const weight: Measure = { type: 'weight', reportedValue: 82.4, unit: 'kg', kind: 'measured' };
const waist: Measure = { type: 'waist', reportedValue: 86, unit: 'cm', kind: 'measured' };
const height: Measure = { type: 'height', reportedValue: 180, unit: 'cm', kind: 'measured' };

function assessment(
  measurements: Measure[] = [weight, waist],
  id = 'assessment-a',
): LocalPhysicalAssessment {
  return { id, assessedOn: '2025-09-08', measurements, createdAt: 1, updatedAt: 1 };
}

describe('AssessmentBodyTransferPanel', () => {
  afterEach(() => vi.restoreAllMocks());

  function setup(row: LocalPhysicalAssessment = assessment()) {
    const kit = setupBody();
    const onSaved = vi.fn();
    const flow = TestBed.runInInjectionContext(
      () => new AssessmentBodyTransferFlow(signal(row), onSaved),
    );
    const fixture = TestBed.createComponent(AssessmentBodyTransferPanel);
    fixture.componentRef.setInput('flow', flow);
    fixture.componentRef.setInput('measureCount', row.measurements?.length ?? 0);
    const page = fixture.nativeElement as HTMLElement;

    const render = () => fixture.whenStable();
    const text = () => page.textContent!.replace(/\s+/g, ' ');
    const button = (label: string) =>
      Array.from(page.querySelectorAll('button')).find(
        (item) => item.textContent!.trim() === label,
      );
    const confirm = () => button('Registrar Campos Selecionados');
    const boxes = () => Array.from(page.querySelectorAll<HTMLInputElement>('input'));
    const open = async () => {
      await flow.open();
      await render();
    };
    const click = async (element: HTMLElement) => {
      element.click();
      await render();
    };
    return { ...kit, flow, onSaved, page, render, text, button, confirm, boxes, open, click };
  }

  it('only announces the check while the Body history is being read', async () => {
    const { flow, render, text, page, boxes } = setup();

    const opening = flow.open();
    await render();

    expect(page.querySelector('[role="status"]')!.textContent).toContain(
      'Conferindo o histórico do Corpo',
    );
    expect(boxes()).toEqual([]);
    expect(page.querySelectorAll('button')).toHaveLength(0);
    expect(text()).toContain('Escolher Medidas para o Corpo');
    await opening;
  });

  it('offers each compatible measure with its value and origin, none chosen', async () => {
    const { open, boxes, page, confirm, text } = setup(
      assessment([
        { ...weight, reportedValue: '82,455', method: 'balança', source: 'laudo' },
        { type: 'body-fat', reportedValue: 15.5, unit: '%', kind: 'calculated', method: 'navy' },
        waist,
      ]),
    );

    await open();

    const options = Array.from(page.querySelectorAll('.transfer-option')).map((option) =>
      option.textContent!.replace(/\s+/g, ' ').trim(),
    );
    expect(options).toEqual([
      'Gordura corporal15,5 %Calculado pela origem · Método: navy',
      'Cintura86 cmMedido',
    ]);
    expect(boxes().map(({ checked, disabled }) => [checked, disabled])).toEqual([
      [false, false],
      [false, false],
    ]);
    for (const box of boxes()) {
      expect(page.querySelector(`label[for="${box.id}"]`)!.contains(box)).toBe(true);
    }
    expect(confirm()!.disabled).toBe(true);
    expect(page.querySelector('.transfer-note')).toBeNull();
    expect(page.querySelector('[role="alert"]')).toBeNull();
    // The weight has three decimals, more than the Body history takes.
    expect(text()).toContain('Só aparecem valores numéricos');
  });

  it('shows the value, the method and the source of a measure', async () => {
    const { open, text } = setup(
      assessment([{ ...weight, method: 'balança', source: 'laudo impresso' }]),
    );

    await open();

    expect(text()).toContain('82,4 kg');
    expect(text()).toContain('Medido · Método: balança · Procedência: laudo impresso');
    expect(text()).not.toContain('Só aparecem valores numéricos');
  });

  it('says that there is nothing to copy and only offers to cancel', async () => {
    const { open, text, boxes, page, button } = setup(assessment([height]));

    await open();

    expect(text()).toContain('não tem medidas compatíveis');
    expect(boxes()).toEqual([]);
    expect(page.querySelectorAll('button')).toHaveLength(1);
    expect(button('Cancelar')!.disabled).toBe(false);
  });

  it('shows the note that will be registered for the checked fields', async () => {
    const { flow, open, boxes, page, confirm, click } = setup(assessment([weight, waist, height]));
    await open();

    await click(boxes()[1]);

    expect(flow.selected().map(({ field }) => field)).toEqual(['waistCm']);
    expect(confirm()!.disabled).toBe(false);
    expect(page.querySelector('.transfer-note p')!.textContent).toBe(flow.note());
    expect(flow.note()).toContain('cintura/abdômen');

    await click(boxes()[1]);

    expect(flow.selected()).toEqual([]);
    expect(confirm()!.disabled).toBe(true);
    expect(page.querySelector('.transfer-note')).toBeNull();
  });

  it('registers the checked field when confirmed', async () => {
    const { flow, open, boxes, confirm, click, repository, onSaved } = setup();
    await open();
    await click(boxes()[0]);

    confirm()!.click();

    await vi.waitFor(() => expect(flow.opened()).toBe(false));
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(await repository.entries()).toEqual([
      expect.objectContaining({ weightKg: 82.4, waistCm: null }),
    ]);
  });

  it('locks confirm and cancel while the fields are being registered', async () => {
    const { open, boxes, confirm, button, click, render, repository } = setup();
    let finish!: () => void;
    vi.spyOn(repository, 'saveEntry').mockReturnValue(
      new Promise((resolve) => (finish = () => resolve({ status: 'storage-full' }))),
    );
    await open();
    await click(boxes()[0]);

    await click(confirm()!);

    expect(confirm()!.disabled).toBe(true);
    expect(button('Cancelar')!.disabled).toBe(true);

    finish();
    await render();

    await vi.waitFor(() => expect(button('Cancelar')!.disabled).toBe(false));
    expect(confirm()!.disabled).toBe(false);
  });

  it('closes the choice on cancel without registering anything', async () => {
    const { flow, open, boxes, button, click, repository } = setup();
    await open();
    await click(boxes()[0]);

    await click(button('Cancelar')!);

    expect(flow.opened()).toBe(false);
    expect(flow.selected()).toEqual([]);
    expect(await repository.entries()).toEqual([]);
  });

  it('disables a field that was already registered', async () => {
    const { flow, open, boxes, page, text } = setup();
    await open();
    flow.toggle('measurement-0', true);
    await flow.save();

    await open();

    expect(boxes().map(({ disabled }) => disabled)).toEqual([true, false]);
    expect(page.querySelector('.transfer-option')!.textContent).toContain(
      'Este campo já foi registrado',
    );
    expect(text().match(/Este campo já foi registrado/g)).toHaveLength(1);
  });

  it('says that everything was already transferred instead of offering it again', async () => {
    const { flow, open, boxes, text, confirm, button } = setup();
    await open();
    flow.toggle('measurement-0', true);
    flow.toggle('measurement-1', true);
    await flow.save();

    await open();

    expect(text()).toContain('Estas medidas já foram transferidas para o Corpo');
    expect(boxes()).toEqual([]);
    expect(confirm()).toBeUndefined();
    expect(button('Cancelar')).toBeDefined();
  });

  it('refuses a choice whose note does not fit until a field is unchecked', async () => {
    const measures: Measure[] = [
      weight,
      waist,
      { type: 'body-fat', reportedValue: 15, unit: '%', kind: 'measured' },
      { type: 'neck', reportedValue: 38, unit: 'cm', kind: 'measured' },
      { type: 'hip', reportedValue: 94, unit: 'cm', kind: 'measured' },
      { type: 'thigh', reportedValue: 58, unit: 'cm', kind: 'measured' },
    ];
    const { open, boxes, page, confirm, click } = setup(assessment(measures, 'a'.repeat(170)));
    await open();

    for (const box of boxes()) await click(box);

    expect(page.querySelector('[role="alert"]')!.textContent).toContain(
      'longa demais para a anotação',
    );
    expect(confirm()!.disabled).toBe(true);

    for (const box of boxes().slice(1)) await click(box);

    expect(page.querySelector('[role="alert"]')).toBeNull();
    expect(confirm()!.disabled).toBe(false);
  });

  it('explains a failed check, keeps confirm blocked and checks again on retry', async () => {
    const { flow, open, boxes, page, confirm, button, click, repository } = setup();
    vi.spyOn(repository, 'entries').mockRejectedValueOnce(new Error('closed'));

    await open();

    expect(page.querySelector('[role="alert"]')!.textContent).toContain(
      'Não foi possível conferir o histórico',
    );
    expect(confirm()!.disabled).toBe(true);
    expect(boxes()).toHaveLength(2);

    button('Tentar de Novo')!.click();

    await vi.waitFor(() => expect(flow.checkComplete()).toBe(true));
    await click(boxes()[0]);
    expect(page.querySelector('[role="alert"]')).toBeNull();
    expect(button('Tentar de Novo')).toBeUndefined();
    expect(confirm()!.disabled).toBe(false);
  });

  it('keeps the choice on screen with the reason when registering fails', async () => {
    const { flow, open, boxes, page, confirm, button, click, repository, onSaved } = setup();
    vi.spyOn(repository, 'saveEntry').mockResolvedValue({ status: 'storage-full' });
    await open();
    await click(boxes()[0]);

    await click(confirm()!);

    await vi.waitFor(() =>
      expect(page.querySelector('[role="alert"]')?.textContent).toContain('Sem espaço no aparelho'),
    );
    expect(boxes()[0].checked).toBe(true);
    expect(flow.opened()).toBe(true);
    expect(onSaved).not.toHaveBeenCalled();

    button('Tentar de Novo')!.click();

    await vi.waitFor(() => expect(flow.checkComplete()).toBe(true));
    await vi.waitFor(() => expect(boxes()[0].checked).toBe(false));
    expect(page.querySelector('[role="alert"]')).toBeNull();
  });
});
