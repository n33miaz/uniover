import type { PhysicalAssessmentMeasure } from '../../data/physical-assessments/physical-assessment';
import { isAssessmentImage } from '../../data/physical-assessments/assessment-image';
import {
  ASSESSMENT_DOCUMENT_MAX_BYTES,
  ASSESSMENT_DOCUMENTS_MAX_BYTES,
} from '../../data/physical-assessments/physical-assessment-repository';

export interface ImportedDocument {
  readonly name: string;
  readonly mediaType: string;
  readonly dataBase64: string;
  selected: boolean;
}

export interface PreparedDocument {
  readonly name: string;
  readonly mediaType: string;
  readonly blob: Blob;
}

export interface ImportAssessment {
  assessedOn?: string;
  origin?: string | null;
  professional?: string | null;
  reportedAgeYears?: number | null;
  statedGoal?: string | null;
  activityStatus?: string | null;
  plannedFrequencyPerWeek?: number | null;
  notes?: string | null;
  measurements?: PhysicalAssessmentMeasure[];
  documents?: ImportedDocument[];
  /** Algum anexo do arquivo não é uma imagem legível: fica de fora e o resto da avaliação segue. */
  skippedDocuments?: boolean;
}

/** Reads the parsed JSON of an exported assessment; throws when it is not one. */
export function validateAssessmentExport(value: unknown): ImportAssessment {
  if (
    !isRecord(value) ||
    value['exportType'] !== 'physical-assessment' ||
    !isRecord(value['assessment'])
  )
    throw new Error('Formato não reconhecido');
  const raw = value['assessment'];
  if (typeof raw['assessedOn'] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw['assessedOn']))
    throw new Error('Data não reconhecida');
  const rawMeasurements = raw['measurements'] ?? [];
  const rawDocuments = raw['documents'] ?? [];
  if (!Array.isArray(rawMeasurements) || !rawMeasurements.every(isMeasure))
    throw new Error('Medição inválida');
  if (!Array.isArray(rawDocuments)) throw new Error('Anexos inválidos');
  const measurements = rawMeasurements;
  const documents: ImportedDocument[] = rawDocuments.filter(isDocument).map((document) => ({
    name: document['name'],
    mediaType: document['mediaType'],
    dataBase64: document['dataBase64'],
    selected: false,
  }));
  return {
    assessedOn: raw['assessedOn'],
    origin: stringOrNull(raw['origin']),
    professional: stringOrNull(raw['professional']),
    reportedAgeYears: numberOrNull(raw['reportedAgeYears']),
    statedGoal: stringOrNull(raw['statedGoal']),
    activityStatus: stringOrNull(raw['activityStatus']),
    plannedFrequencyPerWeek: numberOrNull(raw['plannedFrequencyPerWeek']),
    notes: stringOrNull(raw['notes']),
    measurements,
    documents,
    skippedDocuments: documents.length < rawDocuments.length,
  };
}

/** Decodes the chosen images; throws when one of them, or their total, is above the limit. */
export function prepareAssessmentDocuments(
  documents: readonly ImportedDocument[],
): PreparedDocument[] {
  let totalBytes = 0;
  return documents.map((document) => {
    const bytes = base64ToBytes(document.dataBase64);
    if (bytes.byteLength > ASSESSMENT_DOCUMENT_MAX_BYTES) throw new Error('Imagem acima do limite');
    totalBytes += bytes.byteLength;
    if (totalBytes > ASSESSMENT_DOCUMENTS_MAX_BYTES)
      throw new Error('Total de imagens acima do limite');
    return {
      name: document.name,
      mediaType: document.mediaType,
      blob: new Blob([bytes], { type: document.mediaType }),
    };
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}
function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
function isMeasure(value: unknown): value is PhysicalAssessmentMeasure {
  if (!(
    isRecord(value) &&
    typeof value['type'] === 'string' &&
    (typeof value['reportedValue'] === 'string' || typeof value['reportedValue'] === 'number') &&
    typeof value['unit'] === 'string' &&
    ['measured', 'calculated', 'reference'].includes(String(value['kind']))
  ))
    return false;
  const side = value['side'];
  return (
    (side === undefined || side === null || side === 'left' || side === 'right') &&
    (value['method'] === undefined ||
      value['method'] === null ||
      typeof value['method'] === 'string') &&
    (value['source'] === undefined ||
      value['source'] === null ||
      typeof value['source'] === 'string')
  );
}
function isDocument(value: unknown): value is Record<string, string> {
  if (!(
    isRecord(value) &&
    typeof value['name'] === 'string' &&
    typeof value['mediaType'] === 'string' &&
    typeof value['dataBase64'] === 'string'
  ))
    return false;
  return (
    value['name'].length > 0 &&
    value['name'].length <= 255 &&
    base64ByteLength(value['dataBase64']) !== null &&
    isAssessmentImage(base64ToBytes(value['dataBase64'].slice(0, 16)), value['mediaType'])
  );
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  if (base64ByteLength(value) === null) throw new Error('Base64 inválido');
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function base64ByteLength(value: string): number | null {
  if (!value || value.length % 4 !== 0) return null;
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  // Procura um caractere fora do alfabeto: um padrão com grupo repetido estoura a pilha em imagens de alguns MB.
  if (/[^A-Za-z0-9+/]/.test(value.slice(0, value.length - padding))) return null;
  const bytes = (value.length * 3) / 4 - padding;
  return bytes <= ASSESSMENT_DOCUMENT_MAX_BYTES ? bytes : null;
}
