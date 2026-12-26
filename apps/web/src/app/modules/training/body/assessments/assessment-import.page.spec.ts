import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { vi } from 'vitest';
import { UnsavedWork } from '../../../../core/pwa/unsaved-work';
import { PhysicalAssessmentRepository } from '../../data/physical-assessments/physical-assessment-repository';
import { eventually, setupScreen } from '../../shell/screen-test-kit';
import { TRAINING_ROUTES } from '../../training.routes';

describe('PhysicalAssessmentImportPage', () => {
  const LIMIT = 64 * 1024 * 1024;
  const IMAGE = { name: 'scan.jpg', mediaType: 'image/jpeg', dataBase64: '/9j/' };
  const MEASURE = { type: 'waist', reportedValue: 81, unit: 'cm', kind: 'measured' };

  afterEach(() => vi.restoreAllMocks());

  async function open() {
    const kit = await setupScreen([
      { path: 'treino', data: { title: 'Treino' }, children: TRAINING_ROUTES },
    ]);
    const harness = await kit.harness();
    await harness.navigateByUrl('/treino/corpo/avaliacoes/importar');
    const el = harness.routeNativeElement as HTMLElement;
    const view = { detectChanges: () => harness.detectChanges() };
    const repository = TestBed.inject(PhysicalAssessmentRepository);
    // The route provides its own repository instance, so failures are injected on the prototype.
    const stored = PhysicalAssessmentRepository.prototype;
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const input = () => el.querySelector<HTMLInputElement>('#assessment-file')!;
    const status = () => el.querySelector('.status')?.textContent?.trim() ?? '';
    const button = () => el.querySelector<HTMLButtonElement>('button.primary')!;

    const pick = (files: unknown[]) => {
      Object.defineProperty(input(), 'files', { configurable: true, value: files });
      input().dispatchEvent(new Event('change'));
      harness.detectChanges();
    };
    const choose = async (assessment: Record<string, unknown>) => {
      const json = JSON.stringify({ exportType: 'physical-assessment', assessment });
      pick([new File([json], 'export.json', { type: 'application/json' })]);
      await eventually(view, () => {
        expect(button()).not.toBeNull();
        expect(status()).toContain('Prévia carregada');
      });
      // ngModel writes the fields asynchronously: edit them only after that.
      await harness.fixture.whenStable();
    };
    const toggle = (selector: string) => {
      el.querySelector<HTMLInputElement>(selector)!.click();
      harness.detectChanges();
    };
    const select = (key: string) => {
      const field = el.querySelector(`#field-${key}, #type-${key}`)!;
      field.closest('.candidate')!.querySelector<HTMLInputElement>('.confirm-field input')!.click();
      harness.detectChanges();
    };
    const confirm = async (message: string) => {
      button().click();
      await eventually(view, () => expect(status()).toContain(message));
    };
    const type = (selector: string, value: string) => {
      const field = el.querySelector<HTMLInputElement>(selector)!;
      field.value = value;
      field.dispatchEvent(new Event('input'));
      harness.detectChanges();
    };
    return {
      el,
      view,
      repository,
      stored,
      navigate,
      input,
      status,
      button,
      pick,
      choose,
      toggle,
      select,
      confirm,
      type,
    };
  }

  it('refuses a file one byte over the size limit without reading it', async () => {
    const page = await open();
    const text = vi.fn();
    const reset = vi.spyOn(page.input(), 'value', 'set');

    page.pick([{ size: LIMIT + 1, text }]);

    expect(page.status()).toContain('ultrapassa o limite de 64 MB');
    expect(text).not.toHaveBeenCalled();
    expect(reset).toHaveBeenCalledWith('');
    expect(page.button()).toBeNull();
  });

  it('reads a file exactly at the size limit', async () => {
    const page = await open();
    const json = { exportType: 'physical-assessment', assessment: { assessedOn: '2026-03-04' } };

    page.pick([{ size: LIMIT, text: async () => JSON.stringify(json) }]);

    await eventually(page.view, () => expect(page.status()).toContain('Prévia carregada'));
  });

  it.each([
    ['text that is not JSON', '{'],
    ['an empty file', ''],
    ['another export type', '{"exportType":"workout","assessment":{}}'],
  ])('drops the previous preview when the next file is %s', async (_, content) => {
    const page = await open();
    await page.choose({ assessedOn: '2026-03-04', documents: [IMAGE] });

    page.pick([new File([content], 'broken.json')]);

    await eventually(page.view, () =>
      expect(page.status()).toContain('Não foi possível ler este arquivo'),
    );
    expect(page.button()).toBeNull();
    expect(page.el.querySelector('#document-0')).toBeNull();
    expect(TestBed.inject(UnsavedWork).needsConfirmation()).toBe(false);
  });

  it('clears the preview when the selection is emptied', async () => {
    const page = await open();
    await page.choose({ assessedOn: '2026-03-04' });

    page.pick([]);

    expect(page.button()).toBeNull();
    expect(TestBed.inject(UnsavedWork).needsConfirmation()).toBe(false);
  });

  it('shows where the record came from, or that it is unknown', async () => {
    const page = await open();
    await page.choose({ assessedOn: '2026-03-04' });
    expect(page.el.querySelector('.preview-card')?.textContent).toContain('Origem não informada');

    await page.choose({ assessedOn: '2026-03-04', origin: 'Clinic', professional: 'Coach' });
    expect(page.el.querySelector('.preview-card')?.textContent).toMatch(/Clinic\s*· Coach/);
  });

  it.each([
    ['is not selected', '2026-03-04', true],
    ['does not exist in the calendar', '2026-02-30', false],
    ['was edited into something that is not a date', '2026-03-04', false],
  ])('saves nothing when the date %s', async (reason, assessedOn, unselect) => {
    const page = await open();
    const save = vi.spyOn(page.stored, 'save');
    await page.choose({ assessedOn });
    if (unselect) page.select('assessedOn');
    if (reason.startsWith('was edited')) page.type('#field-assessedOn', '04/2026');

    await page.confirm('Confirme uma data válida');

    expect(save).not.toHaveBeenCalled();
  });

  it('shows the date as people write it and saves the day that was typed', async () => {
    const page = await open();
    const save = vi.spyOn(page.stored, 'save');
    await page.choose({ assessedOn: '2026-04-05' });
    const field = page.el.querySelector<HTMLInputElement>('#field-assessedOn')!;
    expect(field.value).toBe('05/04/2026');

    page.type('#field-assessedOn', '6/4/2026');
    page.button().click();

    await eventually(page.view, () => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0].assessedOn).toBe('2026-04-06');
  });

  it('selects every field and image at once, and clears them again', async () => {
    const page = await open();
    await page.choose({
      assessedOn: '2026-03-04',
      origin: 'Clinic',
      measurements: [MEASURE],
      documents: [IMAGE],
    });
    const boxes = () => [...page.el.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    const all = () => page.el.querySelector<HTMLButtonElement>('.select-all')!;
    expect(all().textContent?.trim()).toBe('Selecionar Tudo');

    all().click();
    page.view.detectChanges();
    await eventually(page.view, () => expect(boxes().every((box) => box.checked)).toBe(true));
    expect(all().textContent?.trim()).toBe('Limpar Seleção');

    all().click();
    page.view.detectChanges();
    await eventually(page.view, () => expect(boxes().some((box) => box.checked)).toBe(false));
  });

  it.each([
    ['a measure without type', '#type-measurement-0', '  ', 'measurement-0'],
    ['a measure without value', '#value-measurement-0', '', 'measurement-0'],
    ['an age that is not a number', '#field-reportedAgeYears', 'forty', 'reportedAgeYears'],
    ['a negative frequency', '#field-plannedFrequencyPerWeek', '-1', 'plannedFrequencyPerWeek'],
  ])('saves nothing with %s selected', async (_, selector, value, key) => {
    const page = await open();
    const save = vi.spyOn(page.stored, 'save');
    await page.choose({
      assessedOn: '2026-03-04',
      reportedAgeYears: 40,
      plannedFrequencyPerWeek: 3,
      measurements: [MEASURE],
    });
    page.select(key);
    page.type(selector, value);

    await page.confirm('Corrija ou desmarque os campos inválidos');

    expect(save).not.toHaveBeenCalled();
  });

  it('saves the selected fields trimmed, with blank ones as null', async () => {
    const page = await open();
    const save = vi.spyOn(page.stored, 'save');
    await page.choose({
      assessedOn: '2026-03-04',
      origin: 'Clinic',
      professional: 'Coach',
      reportedAgeYears: 40,
      statedGoal: 'Strength',
      activityStatus: 'Active',
      plannedFrequencyPerWeek: 3,
      notes: 'Note',
    });
    for (const key of [
      'origin',
      'professional',
      'reportedAgeYears',
      'statedGoal',
      'activityStatus',
      'plannedFrequencyPerWeek',
      'notes',
    ])
      page.select(key);
    page.type('#field-origin', '  Other clinic  ');
    page.type('#field-notes', '   ');
    page.type('#field-reportedAgeYears', '');
    page.type('#field-plannedFrequencyPerWeek', '2.5');

    await page.confirm('Campos confirmados e salvos neste aparelho.');

    expect(save).toHaveBeenCalledWith({
      assessedOn: '2026-03-04',
      origin: 'Other clinic',
      professional: 'Coach',
      reportedAgeYears: null,
      statedGoal: 'Strength',
      activityStatus: 'Active',
      plannedFrequencyPerWeek: 2.5,
      notes: null,
      measurements: [],
    });
    const [row] = await page.repository.list();
    expect(page.navigate).toHaveBeenCalledWith(['/treino/corpo/avaliacoes', row.id]);
  });

  it('saves only the images still selected and says how many', async () => {
    const page = await open();
    await page.choose({
      assessedOn: '2026-03-04',
      documents: [IMAGE, { ...IMAGE, name: 'other.jpg' }],
    });
    page.toggle('#document-0');
    page.toggle('#document-1');
    page.toggle('#document-0');

    await page.confirm('1 arquivo(s) também foi(ram) salvo(s)');

    const [row] = await page.repository.list();
    const documents = await page.repository.documents(row.id);
    expect(documents.map((document) => document.name)).toEqual(['other.jpg']);
  });

  it('saves nothing when a chosen image cannot be prepared', async () => {
    const page = await open();
    const save = vi.spyOn(page.stored, 'save');
    await page.choose({ assessedOn: '2026-03-04', documents: [IMAGE] });
    // Reading already decoded the image: make only the decoding done on confirmation fail.
    vi.spyOn(globalThis, 'atob').mockImplementation(() => {
      throw new DOMException('invalid', 'InvalidCharacterError');
    });
    page.toggle('#document-0');

    await page.confirm('Não foi possível validar as imagens escolhidas');

    expect(save).not.toHaveBeenCalled();
  });

  it('keeps the review pending when the record cannot be saved', async () => {
    const page = await open();
    vi.spyOn(page.stored, 'save').mockRejectedValue(new Error('quota'));
    const remove = vi.spyOn(page.stored, 'delete');
    await page.choose({ assessedOn: '2026-03-04' });

    await page.confirm('Nenhuma parte dela foi mantida');

    expect(remove).not.toHaveBeenCalled();
    expect(page.navigate).not.toHaveBeenCalled();
    expect(page.button().disabled).toBe(false);
    expect(TestBed.inject(UnsavedWork).needsConfirmation()).toBe(true);
  });

  it.each([
    ['refused', async () => ({ status: 'storage-full' as const })],
    [
      'rejected',
      async () => {
        throw new Error('database closed');
      },
    ],
  ])('removes the record when an image is %s', async (_, addDocument) => {
    const page = await open();
    vi.spyOn(page.stored, 'addDocument').mockImplementation(addDocument);
    await page.choose({ assessedOn: '2026-03-04', documents: [IMAGE] });
    page.toggle('#document-0');

    await page.confirm('Nenhuma parte dela foi mantida');

    expect(await page.repository.list()).toEqual([]);
    expect(page.navigate).not.toHaveBeenCalled();
    expect(page.button().disabled).toBe(false);
  });

  it('asks to check the list when the rollback also fails', async () => {
    const page = await open();
    vi.spyOn(page.stored, 'addDocument').mockResolvedValue({ status: 'too-large' });
    vi.spyOn(page.stored, 'delete').mockRejectedValue(new Error('database closed'));
    await page.choose({ assessedOn: '2026-03-04', documents: [IMAGE] });
    page.toggle('#document-0');

    await page.confirm('não conseguiu concluir nem reverter');

    expect(await page.repository.list()).toHaveLength(1);
    expect(page.navigate).not.toHaveBeenCalled();
    expect(page.button().disabled).toBe(false);
  });

  it('turns the button off while the record is being saved', async () => {
    const page = await open();
    let fail!: (error: Error) => void;
    vi.spyOn(page.stored, 'save').mockReturnValue(new Promise((_, reject) => (fail = reject)));
    await page.choose({ assessedOn: '2026-03-04' });

    page.button().click();
    await eventually(page.view, () => expect(page.button().disabled).toBe(true));
    fail(new Error('quota'));

    await eventually(page.view, () => expect(page.button().disabled).toBe(false));
  });

  it('shows the measure by its name and stores its code', async () => {
    const page = await open();
    const save = vi.spyOn(page.stored, 'save');
    await page.choose({ assessedOn: '2026-03-04', measurements: [MEASURE] });
    const field = page.el.querySelector<HTMLInputElement>("[id^='type-']")!;
    expect(field.value).toBe('Cintura');

    field.closest('.candidate')!.querySelector<HTMLInputElement>('.confirm-field input')!.click();
    await page.confirm('Campos confirmados');

    expect(save.mock.calls[0][0].measurements?.map((measure) => measure.type)).toEqual(['waist']);
  });
});
