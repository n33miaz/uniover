import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { UnsavedWork } from '../../../../core/pwa/unsaved-work';
import { PhysicalAssessmentRepository } from '../../data/physical-assessments/physical-assessment-repository';
import { eventually, setupScreen } from '../../shell/screen-test-kit';
import { TRAINING_ROUTES } from '../../training.routes';

describe('PhysicalAssessmentEditorPage', () => {
  async function open(url: string) {
    const kit = await setupScreen([
      { path: 'treino', data: { title: 'Treino' }, children: TRAINING_ROUTES },
    ]);
    const harness = await kit.harness();
    await harness.navigateByUrl(url);
    const el = harness.routeNativeElement as HTMLElement;
    return { harness, el };
  }

  const saveButton = (el: HTMLElement) =>
    Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find(
      (node) => node.textContent?.trim() === 'Salvar Avaliação',
    )!;

  function type(el: HTMLElement, selector: string, value: string) {
    const input = el.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('keeps Save in the fixed bar, off until something changes', async () => {
    const { harness, el } = await open('/treino/corpo/avaliacoes/nova');
    await eventually({ detectChanges: () => harness.detectChanges() }, () =>
      expect(saveButton(el)).toBeDefined(),
    );
    expect(el.querySelector('.ui-action-bar')?.contains(saveButton(el))).toBe(true);
    expect(el.querySelector('form')?.classList.contains('ui-has-action-bar')).toBe(true);
    expect(saveButton(el).disabled).toBe(true);

    type(el, '#origin', 'Clínica sintética');
    harness.detectChanges();
    expect(saveButton(el).disabled).toBe(false);

    // Voltar ao que estava desfaz a mudança.
    type(el, '#origin', '');
    harness.detectChanges();
    expect(saveButton(el).disabled).toBe(true);
  });

  it('turns Save off when the date is cleared', async () => {
    const { harness, el } = await open('/treino/corpo/avaliacoes/nova');
    await eventually({ detectChanges: () => harness.detectChanges() }, () =>
      expect(saveButton(el)).toBeDefined(),
    );
    type(el, '#origin', 'Clínica sintética');
    harness.detectChanges();
    expect(saveButton(el).disabled).toBe(false);

    type(el, '#assessedOn', '');
    harness.detectChanges();
    expect(saveButton(el).disabled).toBe(true);
  });

  it('counts a measurement row and a staged file as changes', async () => {
    const { harness, el } = await open('/treino/corpo/avaliacoes/nova');
    await eventually({ detectChanges: () => harness.detectChanges() }, () =>
      expect(saveButton(el)).toBeDefined(),
    );
    const add = Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find((node) =>
      node.textContent?.includes('Adicionar Medida'),
    )!;
    add.click();
    harness.detectChanges();
    expect(saveButton(el).disabled).toBe(false);
  });

  it('stages only images whose first bytes match their type', async () => {
    const { harness, el } = await open('/treino/corpo/avaliacoes/nova');
    const view = { detectChanges: () => harness.detectChanges() };
    await eventually(view, () => expect(saveButton(el)).toBeDefined());
    const choose = (file: File) => {
      const input = el.querySelector<HTMLInputElement>('#documents')!;
      Object.defineProperty(input, 'files', { configurable: true, value: [file] });
      input.dispatchEvent(new Event('change'));
    };

    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    choose(new File([png], 'relatorio.jpg', { type: 'image/jpeg' }));
    await eventually(view, () =>
      expect(el.textContent).toContain('Esse formato de imagem não é aceito.'),
    );
    expect(saveButton(el).disabled).toBe(true);

    choose(new File([png], 'relatorio.png', { type: 'image/png' }));
    await eventually(view, () => expect(el.textContent).toContain('Imagens selecionadas.'));
    expect(saveButton(el).disabled).toBe(false);
  });

  it('is no longer unsaved work once saved, before navigating, even if the navigation then fails', async () => {
    const { harness, el } = await open('/treino/corpo/avaliacoes/nova');
    await eventually({ detectChanges: () => harness.detectChanges() }, () =>
      expect(saveButton(el)).toBeDefined(),
    );
    const unsaved = TestBed.inject(UnsavedWork);
    type(el, '#origin', 'Clínica sintética');
    harness.detectChanges();
    expect(unsaved.needsConfirmation()).toBe(true);

    let dirtyWhileNavigating: boolean | undefined;
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockImplementation(async () => {
      dirtyWhileNavigating = unsaved.needsConfirmation();
      // O pedaço de código da ficha sumiu com a versão nova: a navegação não acontece.
      return false;
    });
    saveButton(el).click();
    await vi.waitFor(() => expect(dirtyWhileNavigating).toBeDefined(), { timeout: 3000 });

    expect(dirtyWhileNavigating).toBe(false);
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('opens an existing assessment with Save off, and on after an edit', async () => {
    const kit = await setupScreen([
      { path: 'treino', data: { title: 'Treino' }, children: TRAINING_ROUTES },
    ]);
    const row = await TestBed.inject(PhysicalAssessmentRepository).save({
      assessedOn: '2026-01-12',
      origin: 'Clínica sintética',
      measurements: [],
    });
    const harness = await kit.harness();
    await harness.navigateByUrl(`/treino/corpo/avaliacoes/${row.id}/editar`);
    const el = harness.routeNativeElement as HTMLElement;
    await eventually({ detectChanges: () => harness.detectChanges() }, () =>
      expect(el.querySelector<HTMLInputElement>('#origin')?.value).toBe('Clínica sintética'),
    );
    expect(saveButton(el).disabled).toBe(true);

    type(el, '#notes', 'Observação nova');
    harness.detectChanges();
    expect(saveButton(el).disabled).toBe(false);
  });

  it('shows and accepts the measure by its name, and keeps the stored code', async () => {
    const kit = await setupScreen([
      { path: 'treino', data: { title: 'Treino' }, children: TRAINING_ROUTES },
    ]);
    const repository = TestBed.inject(PhysicalAssessmentRepository);
    const row = await repository.save({
      assessedOn: '2026-01-12',
      measurements: [
        { type: 'calf', reportedValue: '39', unit: 'cm', kind: 'measured' },
        { type: 'wrist', reportedValue: '17', unit: 'cm', kind: 'measured' },
      ],
    });
    const harness = await kit.harness();
    await harness.navigateByUrl(`/treino/corpo/avaliacoes/${row.id}/editar`);
    const el = harness.routeNativeElement as HTMLElement;
    const view = { detectChanges: () => harness.detectChanges() };
    const value = (selector: string) => el.querySelector<HTMLInputElement>(selector)?.value;
    await eventually(view, () => expect(value('#type-0')).toBe('Panturrilha'));
    expect(value('#type-1')).toBe('wrist');
    expect(saveButton(el).disabled).toBe(true);
    expect(el.querySelector('#measure-types option')?.getAttribute('value')).toBe('Peso');

    type(el, '#type-0', ' antebraço ');
    harness.detectChanges();
    saveButton(el).click();

    await vi.waitFor(async () =>
      expect((await repository.get(row.id))?.measurements?.map((measure) => measure.type)).toEqual([
        'forearm',
        'wrist',
      ]),
    );
  });

  it('moves to the new row when a measure is added', async () => {
    const { harness, el } = await open('/treino/corpo/avaliacoes/nova');
    document.body.append(harness.fixture.nativeElement);
    Array.from(el.querySelectorAll<HTMLButtonElement>('button'))
      .find((node) => node.textContent?.includes('Adicionar Medida'))!
      .click();
    await harness.fixture.whenStable();
    expect(document.activeElement?.id).toBe('type-0');
  });

  // The route provides its own repository instance, so spies go on the prototype.
  const repository = PhysicalAssessmentRepository.prototype;
  afterEach(() => vi.restoreAllMocks());

  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const image = () => new File([png], 'relatorio.png', { type: 'image/png' });

  function choose(el: HTMLElement, files: File[]) {
    const input = el.querySelector<HTMLInputElement>('#documents')!;
    Object.defineProperty(input, 'files', { configurable: true, value: files });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  async function openNew() {
    const { harness, el } = await open('/treino/corpo/avaliacoes/nova');
    const view = { detectChanges: () => harness.detectChanges() };
    await eventually(view, () => expect(saveButton(el)).toBeDefined());
    return { el, view };
  }

  const button = (el: HTMLElement, label: string) =>
    Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find(
      (node) => node.textContent?.trim() === label,
    )!;

  it('removes the chosen measure and leaves the other one', async () => {
    const { el, view } = await openNew();
    button(el, 'Adicionar Medida').click();
    button(el, 'Adicionar Medida').click();
    view.detectChanges();
    await eventually(view, () => expect(el.querySelector('#type-1')).not.toBeNull());
    type(el, '#type-0', 'Peso');
    type(el, '#type-1', 'Pescoço');
    view.detectChanges();

    el.querySelector<HTMLButtonElement>('[aria-label="Remover medida 1"]')!.click();

    await eventually(view, () => {
      expect(el.querySelectorAll('.measure-row')).toHaveLength(1);
      expect(el.querySelector<HTMLInputElement>('#type-0')?.value).toBe('Pescoço');
    });
  });

  it('saves every field of a measure and sums up the filled details on the fold', async () => {
    const { el, view } = await openNew();
    const save = vi.spyOn(repository, 'save');
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    button(el, 'Adicionar Medida').click();
    view.detectChanges();
    await eventually(view, () => expect(el.querySelector('#type-0')).not.toBeNull());
    const summary = () => el.querySelector('summary')?.textContent?.trim();
    expect(summary()).toBe('Mais Detalhes');
    const select = (selector: string, value: string) => {
      const node = el.querySelector<HTMLSelectElement>(selector)!;
      node.value = value;
      node.dispatchEvent(new Event('change', { bubbles: true }));
    };

    type(el, '#type-0', 'Panturrilha');
    type(el, '#value-0', '39');
    type(el, '[aria-label="Unidade"]', 'cm');
    select('#side-0', 'left');
    select('#kind-0', 'calculated');
    type(el, '#method-0', 'Fita');
    type(el, '#source-0', 'Página 2');
    await eventually(view, () => expect(summary()).toMatch(/.+ · Fita · Página 2$/));
    saveButton(el).click();

    await eventually(view, () =>
      expect(el.textContent).toContain('Registro salvo somente neste aparelho.'),
    );
    expect(save.mock.calls[0][0].measurements).toEqual([
      {
        type: 'calf',
        reportedValue: '39',
        unit: 'cm',
        side: 'left',
        kind: 'calculated',
        method: 'Fita',
        source: 'Página 2',
      },
    ]);
  });

  it('asks for the date and saves nothing when the form is submitted without it', async () => {
    const { el, view } = await openNew();
    const save = vi.spyOn(repository, 'save');
    type(el, '#assessedOn', '');

    el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));

    await eventually(view, () => expect(el.textContent).toContain('Informe a data da avaliação.'));
    expect(save).not.toHaveBeenCalled();
  });

  it('says the save failed and allows trying again', async () => {
    const { el, view } = await openNew();
    vi.spyOn(repository, 'save').mockRejectedValue(new Error('synthetic'));
    type(el, '#origin', 'Clínica sintética');
    view.detectChanges();

    saveButton(el).click();

    await eventually(view, () => {
      expect(el.textContent).toContain('Não foi possível salvar a avaliação neste aparelho.');
      expect(saveButton(el).disabled).toBe(false);
    });
  });

  it('points to the list when the saved record cannot be opened', async () => {
    const { el, view } = await openNew();
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(false);
    type(el, '#origin', 'Clínica sintética');
    view.detectChanges();

    saveButton(el).click();

    await eventually(view, () =>
      expect(el.textContent).toContain('Registro salvo. Abra-o pela lista de avaliações.'),
    );
  });

  it('keeps a refused image pending and retries it on the same record', async () => {
    const { el, view } = await openNew();
    const save = vi.spyOn(repository, 'save');
    const add = vi
      .spyOn(repository, 'addDocument')
      .mockResolvedValueOnce({ status: 'storage-full' });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    choose(el, [image()]);
    await eventually(view, () => expect(el.textContent).toContain('Imagens selecionadas.'));

    saveButton(el).click();
    await eventually(view, () => {
      expect(el.textContent).toContain('O navegador não tem espaço suficiente');
      expect(saveButton(el).disabled).toBe(false);
    });
    expect(el.textContent).toContain('1 arquivo(s) selecionado(s)');
    expect(navigate).not.toHaveBeenCalled();

    saveButton(el).click();
    await eventually(view, () => expect(navigate).toHaveBeenCalledOnce());
    const { id } = await save.mock.results[0].value;
    expect(save.mock.calls[1][1]).toBe(id);
    expect(add).toHaveBeenCalledTimes(2);
    expect(await TestBed.inject(PhysicalAssessmentRepository).documents(id)).toHaveLength(1);
  });

  it.each([
    ['one file over its limit', [13]],
    ['files over the total limit', [11, 11, 11]],
  ])('stages nothing for %s', async (_case, megabytes) => {
    const { el, view } = await openNew();
    const files = megabytes.map((size) =>
      Object.defineProperty(image(), 'size', { value: size * 1024 * 1024 }),
    );

    choose(el, files);

    await eventually(view, () =>
      expect(el.textContent).toContain('passa do limite de armazenamento'),
    );
    expect(el.textContent).not.toContain('arquivo(s) selecionado(s)');
    expect(saveButton(el).disabled).toBe(true);
  });

  it('says so when a chosen image cannot be read', async () => {
    const { el, view } = await openNew();
    const broken = Object.defineProperty(image(), 'slice', {
      value: () => {
        throw new Error('synthetic');
      },
    });

    choose(el, [broken]);

    await eventually(view, () =>
      expect(el.textContent).toContain('Não foi possível salvar este arquivo.'),
    );
    expect(saveButton(el).disabled).toBe(true);
  });

  it('says an assessment that no longer exists was not found', async () => {
    const { harness, el } = await open('/treino/corpo/avaliacoes/inexistente/editar');

    await eventually({ detectChanges: () => harness.detectChanges() }, () =>
      expect(el.textContent).toContain('Avaliação Não Encontrada.'),
    );
    expect(saveButton(el).disabled).toBe(true);
  });

  async function openStored() {
    const kit = await setupScreen([
      { path: 'treino', data: { title: 'Treino' }, children: TRAINING_ROUTES },
    ]);
    const stored = TestBed.inject(PhysicalAssessmentRepository);
    const row = await stored.save({
      assessedOn: '2026-01-12',
      origin: 'Clínica sintética',
      measurements: [{ type: 'calf', reportedValue: '39', unit: 'cm', kind: 'measured' }],
    });
    const harness = await kit.harness();
    await harness.navigateByUrl(`/treino/corpo/avaliacoes/${row.id}/editar`);
    const el = harness.routeNativeElement as HTMLElement;
    const view = { detectChanges: () => harness.detectChanges() };
    await eventually(view, () =>
      expect(el.querySelector('app-assessment-form-skeleton')).toBeNull(),
    );
    return { el, view, stored, row };
  }

  it('keeps the stored assessment when it could not be read', async () => {
    vi.spyOn(repository, 'get').mockRejectedValueOnce(new Error('synthetic'));
    const { el, view, stored, row } = await openStored();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);

    // The person fills in whatever form is on screen and saves it.
    if (el.querySelector('form')) {
      type(el, '#notes', 'Observação nova');
      view.detectChanges();
      saveButton(el).click();
      await eventually(view, () => expect(navigate).toHaveBeenCalled());
    }

    expect(await stored.get(row.id)).toEqual(row);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain(
      'Não foi possível ler esta avaliação neste aparelho.',
    );
    expect(saveButton(el)).toBeUndefined();
  });

  it.each(['get', 'documents'] as const)(
    'opens the assessment on a new try after "%s" failed',
    async (method) => {
      vi.spyOn(repository, method).mockRejectedValueOnce(new Error('synthetic'));
      const { el, view } = await openStored();
      expect(el.querySelector('form')).toBeNull();

      button(el, 'Tentar de Novo').click();

      await eventually(view, () =>
        expect(el.querySelector<HTMLInputElement>('#origin')?.value).toBe('Clínica sintética'),
      );
      expect(el.querySelector('[role="alert"]')).toBeNull();
      expect(saveButton(el).disabled).toBe(true);
    },
  );
});
