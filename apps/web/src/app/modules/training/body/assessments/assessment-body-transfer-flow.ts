import { computed, inject, signal, type Signal } from '@angular/core';
import type { LocalPhysicalAssessment } from '../../data/physical-assessments/physical-assessment';
import { BodyRepository } from '../../data/body/body-repository';
import { TRAINING_DB } from '../../data/training-db';
import {
  assessmentBodyCandidates,
  assessmentBodyDraft,
  assessmentBodyEntryMatchesField,
  assessmentBodyFingerprint,
  assessmentBodyNoteTooLong,
  assessmentBodyProvenance,
  assessmentBodyTransferKey,
  assessmentBodyTransferredFields,
  type AssessmentBodyCandidate,
  type AssessmentBodyField,
} from './assessment-body-transfer';

/**
 * Copies measures of an assessment to the Body history: which ones fit there, which were already copied, the ones chosen
 * on the screen and the registration itself. `assessment` is the one on the screen; `onSaved` runs when the chosen fields
 * are registered, right before the choice closes.
 *
 * Created by the page, in its injection context.
 */
export class AssessmentBodyTransferFlow {
  private readonly body = inject(BodyRepository);
  private readonly db = inject(TRAINING_DB);

  readonly opened = signal(false);
  readonly loading = signal(false);
  readonly checkComplete = signal(false);
  /** Every field that fits the Body history is already there. */
  readonly already = signal(false);
  readonly saving = signal(false);
  readonly error = signal('');
  readonly candidates = signal<AssessmentBodyCandidate[]>([]);
  private readonly doneFields = signal<readonly AssessmentBodyField[]>([]);
  private readonly fingerprint = signal<string | null>(null);
  private readonly selectedKeys = signal<readonly string[]>([]);

  readonly selected = computed(() => {
    const keys = new Set(this.selectedKeys());
    return this.candidates().filter((candidate) => keys.has(candidate.key));
  });
  readonly note = computed(() => {
    const row = this.assessment();
    return row ? assessmentBodyProvenance(row, this.selected()) : '';
  });
  readonly noteTooLong = computed(() => {
    const row = this.assessment();
    return row !== null && assessmentBodyNoteTooLong(row, this.selected());
  });

  constructor(
    private readonly assessment: Signal<LocalPhysicalAssessment | null>,
    private readonly onSaved: () => void,
  ) {}

  /** Opens the choice, or starts it over, and checks what the Body history already has. */
  async open(): Promise<void> {
    const row = this.assessment();
    if (!row) return;
    this.opened.set(true);
    this.loading.set(true);
    this.checkComplete.set(false);
    this.already.set(false);
    this.doneFields.set([]);
    this.fingerprint.set(null);
    this.error.set('');
    this.selectedKeys.set([]);
    const candidates = assessmentBodyCandidates(row);
    this.candidates.set(candidates);
    try {
      const fingerprint = await assessmentBodyFingerprint(row);
      this.fingerprint.set(fingerprint);
      const entries = await this.body.entries();
      const byId = new Map(entries.map((entry) => [entry.id, entry]));
      const byNotes = assessmentBodyTransferredFields(row, candidates, entries);
      const byFingerprint = await Promise.all(
        candidates.map(async (candidate) => {
          const marker = await this.db.meta.get(
            assessmentBodyTransferKey(fingerprint, candidate.field),
          );
          if (typeof marker?.value !== 'string') return null;
          const entry = byId.get(marker.value);
          if (!entry || !entry.note.includes('[assessment:')) return null;
          const savedFields = entry.note.match(/\[assessment-fields:([a-zA-Z0-9_,]+)\]/)?.[1];
          if (savedFields && !savedFields.split(',').includes(candidate.field)) return null;
          return assessmentBodyEntryMatchesField(row, candidate, entry) ? candidate.field : null;
        }),
      );
      this.doneFields.set([
        ...new Set([...byNotes, ...byFingerprint.filter((field) => field !== null)]),
      ]);
      this.already.set(candidates.length > 0 && this.doneFields().length === candidates.length);
      this.checkComplete.set(true);
    } catch {
      this.error.set(
        $localize`:@@training.assessments.transfer.check-failed:Não foi possível conferir o histórico local do Corpo. Tente novamente.`,
      );
    } finally {
      this.loading.set(false);
    }
  }

  close(): void {
    this.opened.set(false);
    this.selectedKeys.set([]);
  }

  isSelected(key: string): boolean {
    return this.selectedKeys().includes(key);
  }

  isDone(field: AssessmentBodyField): boolean {
    return this.doneFields().includes(field);
  }

  toggle(key: string, checked: boolean): void {
    this.selectedKeys.update((keys) =>
      checked ? [...new Set([...keys, key])] : keys.filter((item) => item !== key),
    );
    this.error.set('');
  }

  async save(): Promise<void> {
    const row = this.assessment();
    const selected = this.selected();
    const fingerprint = this.fingerprint();
    if (
      !row ||
      !this.checkComplete() ||
      !fingerprint ||
      selected.length === 0 ||
      selected.some(({ field }) => this.isDone(field)) ||
      this.noteTooLong()
    )
      return;
    this.saving.set(true);
    this.error.set('');
    try {
      const result = await this.body.saveEntry(assessmentBodyDraft(row, selected));
      if (result.status === 'saved') {
        this.doneFields.update((fields) => [
          ...new Set([...fields, ...selected.map(({ field }) => field)]),
        ]);
        await this.db.transaction('rw', this.db.meta, async () => {
          await Promise.all(
            selected.map(({ field }) =>
              this.db.meta.put({
                key: assessmentBodyTransferKey(fingerprint, field),
                value: result.entry.id,
              }),
            ),
          );
        });
        this.onSaved();
        this.close();
      } else if (result.status === 'storage-full') {
        this.error.set(
          $localize`:@@training.assessments.transfer.storage:Sem espaço no aparelho para guardar as medidas. Libere espaço e tente novamente.`,
        );
      } else if (result.status === 'invalid') {
        this.error.set(
          $localize`:@@training.assessments.transfer.invalid:As medidas ou a data não podem ser registradas no Corpo. Confira o histórico antes de tentar novamente.`,
        );
      } else {
        this.error.set(
          $localize`:@@training.assessments.transfer.failed:Não foi possível registrar as medidas no Corpo. Tente novamente.`,
        );
      }
    } catch {
      this.error.set(
        $localize`:@@training.assessments.transfer.failed:Não foi possível registrar as medidas no Corpo. Tente novamente.`,
      );
    } finally {
      this.saving.set(false);
    }
  }
}
