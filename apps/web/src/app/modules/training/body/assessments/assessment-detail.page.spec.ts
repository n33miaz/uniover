import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { afterEach, vi } from 'vitest';
import { BrowserFileDownload } from '../../../../core/download/browser-file-download';
import { BodyRepository } from '../../data/body/body-repository';
import { PhysicalAssessmentExport } from '../../data/physical-assessments/physical-assessment-export';
import {
  PhysicalAssessmentDraft,
  PhysicalAssessmentRepository,
} from '../../data/physical-assessments/physical-assessment-repository';
import { eventually, setupScreen } from '../../shell/screen-test-kit';
import { TrainingHeaderActions } from '../../shell/training-header-actions';
import { TRAINING_ROUTES } from '../../training.routes';
import { PhysicalAssessmentDetailPage } from './assessment-detail.page';

describe('PhysicalAssessmentDetailPage', () => {
  afterEach(() => vi.restoreAllMocks());

  async function open(draft?: PhysicalAssessmentDraft, documents: string[] = [], id?: string) {
    const kit = await setupScreen([
      { path: 'treino', data: { title: 'Treino' }, children: TRAINING_ROUTES },
    ]);
    const repository = TestBed.inject(PhysicalAssessmentRepository);
    const row = await repository.save(draft ?? { assessedOn: '2026-01-12' });
    for (const name of documents) {
      const added = await repository.addDocument(
        row.id,
        new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }),
        name,
      );
      expect(added.status).toBe('saved');
    }
    const harness = await kit.harness();
    await harness.navigateByUrl(`/treino/corpo/avaliacoes/${id ?? row.id}`);
    const view = { detectChanges: () => harness.detectChanges() };
    const el = harness.routeNativeElement as HTMLElement;
    await eventually(view, () => {
      expect(el.querySelector('#title')).not.toBeNull();
      expect(el.querySelector('app-assessment-detail-skeleton')).toBeNull();
    });
    const button = (text: string) =>
      Array.from(el.querySelectorAll('button')).find((item) => item.textContent?.trim() === text)!;
    /** Uma ação dos três pontos do cabeçalho. */
    const act = (label: string) =>
      TestBed.inject(TrainingHeaderActions)
        .actions()
        .find((action) => action.label === label)!
        .run();
    const text = () => el.textContent!.replace(/\s+/g, ' ');
    return { kit, repository, row, harness, view, el, button, act, text };
  }

  it('shows the empty state of a record without optional data', async () => {
    const { el, text } = await open();

    expect(el.querySelector('#title')?.textContent).toContain('12 de janeiro de 2026');
    expect(text()).toContain('Origem não informada');
    expect(text()).toContain('Nenhuma medida registrada.');
    expect(text()).toContain('Nenhum arquivo anexado.');
    expect(text()).not.toContain('Contexto Informado no Relatório');
    expect(text()).not.toContain('Idade informada');
    expect(text()).not.toContain('Observações');
    expect(el.querySelector('.document-row')).toBeNull();
  });

  it('keeps a reported zero for age and frequency and shows the whole context', async () => {
    const { text } = await open({
      assessedOn: '2026-01-12',
      origin: 'Clínica sintética',
      professional: 'Profissional sintético',
      reportedAgeYears: 0,
      statedGoal: 'Objetivo sintético',
      activityStatus: 'Atividade sintética',
      plannedFrequencyPerWeek: 0,
      notes: 'Nota sintética',
    });

    expect(text()).toContain('Clínica sintética · Profissional sintético');
    expect(text()).toContain('Idade informada · 0');
    expect(text()).toContain('Objetivo informado · Objetivo sintético');
    expect(text()).toContain('Atividade informada · Atividade sintética');
    expect(text()).toContain('Frequência planejada informada · 0');
    expect(text()).toContain('Nota sintética');
  });

  it.each([
    ['goal', { statedGoal: 'Só objetivo' }, 'Objetivo informado · Só objetivo'],
    ['activity', { activityStatus: 'Só atividade' }, 'Atividade informada · Só atividade'],
    ['frequency', { plannedFrequencyPerWeek: 3 }, 'Frequência planejada informada · 3'],
  ])('opens the context card when only the %s is reported', async (_name, field, expected) => {
    const { el, text } = await open({ assessedOn: '2026-01-12', ...field });

    expect(text()).toContain(expected);
    expect(el.querySelectorAll('.context-card p')).toHaveLength(1);
  });

  it('labels sides and calculated values, and keeps an unknown measure type as written', async () => {
    const { el, text } = await open({
      assessedOn: '2026-01-12',
      measurements: [
        { type: 'calf', reportedValue: 39, unit: 'cm', kind: 'measured', side: 'left' },
        { type: 'thigh', reportedValue: 55, unit: 'cm', kind: 'calculated', side: 'right' },
        { type: 'medida-livre', reportedValue: '00', unit: '', kind: 'reference' },
      ],
    });
    const measures = Array.from(el.querySelectorAll('.measure'));

    expect(measures).toHaveLength(3);
    expect(measures[0].textContent).toContain('Esquerdo');
    expect(measures[1].textContent).toContain('Direito');
    expect(measures[1].textContent).toContain('Calculado pela origem');
    expect(measures[0].textContent).toContain('Medido');
    expect(measures[2].querySelector('.ui-row-title')?.textContent).toBe('medida-livre');
    expect(measures[2].querySelector('.value')?.textContent).toBe('00');
    expect(measures[2].querySelectorAll('.metadata span')).toHaveLength(1);
    expect(text()).not.toContain('Método');
    expect(text()).not.toContain('Procedência');
  });

  it('says the assessment was not found for an unknown id', async () => {
    const { el, text } = await open(undefined, [], 'id-inexistente');

    expect(text()).toContain('Avaliação Não Encontrada');
    expect(el.querySelector('a')?.getAttribute('href')).toBe('/treino/corpo/avaliacoes');
  });

  it.each(['get', 'documents'] as const)(
    'reports a failed %s apart from not found and loads on retry',
    async (read) => {
      vi.spyOn(PhysicalAssessmentRepository.prototype, read).mockRejectedValueOnce(
        new Error('database unavailable'),
      );
      const { el, view, button, text } = await open();

      expect(el.querySelector('[role="alert"]')?.textContent).toContain(
        'Não foi possível ler esta avaliação neste aparelho.',
      );
      expect(text()).not.toContain('Avaliação Não Encontrada');

      button('Tentar de Novo').click();

      await eventually(view, () =>
        expect(el.querySelector('#title')?.textContent).toContain('12 de janeiro de 2026'),
      );
      expect(el.querySelector('[role="alert"]')).toBeNull();
    },
  );

  it('does not read the database when the route has no id', async () => {
    await setupScreen(
      [],
      [{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({}) } } }],
    );
    const repository = TestBed.inject(PhysicalAssessmentRepository);
    const get = vi.spyOn(repository, 'get');
    const documents = vi.spyOn(repository, 'documents');
    const fixture = TestBed.createComponent(PhysicalAssessmentDetailPage);

    await eventually(fixture, () =>
      expect(fixture.nativeElement.textContent).toContain('Avaliação Não Encontrada'),
    );
    expect(get).not.toHaveBeenCalled();
    expect(documents).not.toHaveBeenCalled();
  });

  it('previews an attached image and closes the preview', async () => {
    const { el, view, button } = await open(undefined, ['relatorio.jpg']);

    button('relatorio.jpg').click();
    await eventually(view, () =>
      expect(el.querySelector('img.preview')?.getAttribute('src')).toBe(
        'data:image/jpeg;base64,/9j/',
      ),
    );
    button('Fechar').click();

    await eventually(view, () => expect(el.querySelector('img.preview')).toBeNull());
  });

  it('opens no preview when the file is gone from the device', async () => {
    const { el, view, button } = await open(undefined, ['relatorio.jpg']);
    const data = vi
      .spyOn(PhysicalAssessmentRepository.prototype, 'documentData')
      .mockResolvedValue(null);
    const read = vi.spyOn(FileReader.prototype, 'readAsDataURL');

    button('relatorio.jpg').click();
    await eventually(view, () => expect(data).toHaveBeenCalledTimes(1));

    expect(read).not.toHaveBeenCalled();
    expect(el.querySelector('img.preview')).toBeNull();
  });

  it.each(['onload', 'onerror'] as const)(
    'opens no preview when the file reader ends in %s without text',
    async (event) => {
      const { el, view, button } = await open(undefined, ['relatorio.jpg']);
      const read = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (
        this: FileReader,
      ) {
        this[event]?.(new ProgressEvent(event) as ProgressEvent<FileReader>);
      });

      button('relatorio.jpg').click();
      await eventually(view, () => expect(read).toHaveBeenCalledTimes(1));
      await Promise.resolve();
      view.detectChanges();

      expect(el.querySelector('img.preview')).toBeNull();
    },
  );

  it('keeps the file when the removal is not confirmed', async () => {
    const { el, repository, row } = await open(undefined, ['relatorio.jpg']);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const remove = vi.spyOn(PhysicalAssessmentRepository.prototype, 'removeDocument');

    el.querySelector<HTMLButtonElement>('[aria-label="Remover relatorio.jpg"]')!.click();

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
    expect(await repository.documents(row.id)).toHaveLength(1);
    expect(el.querySelectorAll('.document-row')).toHaveLength(1);
  });

  it('removes only the confirmed file and says so', async () => {
    const { el, view, repository, row, text } = await open(undefined, ['um.jpg', 'dois.jpg']);
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    el.querySelector<HTMLButtonElement>('[aria-label="Remover um.jpg"]')!.click();

    await eventually(view, () => expect(text()).toContain('Arquivo removido deste aparelho.'));
    expect(el.querySelectorAll('.document-row')).toHaveLength(1);
    expect((await repository.documents(row.id)).map((doc) => doc.name)).toEqual(['dois.jpg']);
  });

  it('downloads the export named after the assessment date', async () => {
    const { view, act, text, row } = await open();
    const save = vi
      .spyOn(TestBed.inject(BrowserFileDownload), 'save')
      .mockImplementation(() => undefined);

    act('Exportar Avaliação');

    await eventually(view, () => expect(text()).toContain('foram exportados'));
    const [blob, filename] = save.mock.calls[0];
    expect(filename).toBe('avaliacao-fisica-2026-01-12.json');
    expect(blob.type).toBe('application/json');
    expect(JSON.parse(await blob.text()).assessment.assessedOn).toBe(row.assessedOn);
  });

  it('downloads nothing and claims nothing when there is nothing to export', async () => {
    const { view, act, text } = await open();
    const build = vi
      .spyOn(PhysicalAssessmentExport.prototype, 'build')
      .mockResolvedValue(null as never);
    const save = vi.spyOn(TestBed.inject(BrowserFileDownload), 'save');

    act('Exportar Avaliação');
    await eventually(view, () => expect(build).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    view.detectChanges();

    expect(save).not.toHaveBeenCalled();
    expect(text()).not.toContain('foram exportados');
    expect(text()).not.toContain('Não foi possível salvar o arquivo');
  });

  it('reports a failed export and clears the alert when the next one works', async () => {
    const { el, view, act, text } = await open();
    vi.spyOn(PhysicalAssessmentExport.prototype, 'build').mockRejectedValueOnce(
      new Error('database unavailable'),
    );
    vi.spyOn(TestBed.inject(BrowserFileDownload), 'save').mockImplementation(() => undefined);

    act('Exportar Avaliação');
    await eventually(view, () =>
      expect(el.querySelector('[role="alert"]')?.textContent).toContain(
        'Não foi possível salvar o arquivo',
      ),
    );
    act('Exportar Avaliação');

    await eventually(view, () => expect(text()).toContain('foram exportados'));
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it('keeps the assessment when the deletion is not confirmed', async () => {
    const { act, repository, row } = await open();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const remove = vi.spyOn(PhysicalAssessmentRepository.prototype, 'delete');

    act('Excluir Avaliação');

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
    expect(await repository.get(row.id)).toBeDefined();
  });

  it('deletes the confirmed assessment with its files and returns to the list', async () => {
    const { act, repository, row, view } = await open(undefined, ['relatorio.jpg']);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const router = TestBed.inject(Router);

    act('Excluir Avaliação');

    await eventually(view, () => expect(router.url).toBe('/treino/corpo/avaliacoes'));
    expect(await repository.get(row.id)).toBeUndefined();
    expect(await repository.documents(row.id)).toEqual([]);
  });

  it('confirms on the page that the chosen measures were recorded in the body log', async () => {
    const { el, view, button, text } = await open({
      assessedOn: '2025-03-04',
      measurements: [{ type: 'waist', reportedValue: 81, unit: 'cm', kind: 'measured' }],
    });

    button('Levar Medidas ao Corpo…').click();
    await eventually(view, () => expect(el.querySelector('.transfer-option input')).not.toBeNull());
    expect(TestBed.inject(TrainingHeaderActions).actions()).toEqual([]);
    el.querySelector<HTMLInputElement>('.transfer-option input')!.click();
    await eventually(view, () =>
      expect(el.querySelector('.transfer-actions .primary')).not.toBeNull(),
    );
    el.querySelector<HTMLButtonElement>('.transfer-actions .primary')!.click();

    await eventually(view, () =>
      expect(text()).toContain('Os campos selecionados foram registrados no Corpo'),
    );
    expect(await TestBed.inject(BodyRepository).entries()).toHaveLength(1);
  });
});
