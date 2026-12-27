import type { LatestMeasurements } from '../data/body/body-repository';
import { formatCm, formatMm } from './body-text';

/** Última medida de cada campo, na ordem da folha de registro; o que nunca foi medido volta sem valor. */
export function readMeasures(latest: LatestMeasurements) {
  const rows = [
    { key: 'waistCm', label: $localize`:@@training.body.measure.waist-short:Cintura` },
    { key: 'chestCm', label: $localize`:@@training.body.measure.chest-short:Tórax` },
    { key: 'abdomenCm', label: $localize`:@@training.body.measure.abdomen-short:Abdômen` },
    { key: 'neckCm', label: $localize`:@@training.body.measure.neck-short:Pescoço` },
    { key: 'hipCm', label: $localize`:@@training.body.measure.hip-short:Quadril` },
    { key: 'armCm', label: $localize`:@@training.body.measure.arm-short:Braço` },
    { key: 'armRightCm', label: $localize`:@@training.body.measure.arm-right-short:Braço D` },
    { key: 'armLeftCm', label: $localize`:@@training.body.measure.arm-left-short:Braço E` },
    {
      key: 'forearmRightCm',
      label: $localize`:@@training.body.measure.forearm-right-short:Antebraço D`,
    },
    {
      key: 'forearmLeftCm',
      label: $localize`:@@training.body.measure.forearm-left-short:Antebraço E`,
    },
    { key: 'thighCm', label: $localize`:@@training.body.measure.thigh-short:Coxa` },
    { key: 'thighRightCm', label: $localize`:@@training.body.measure.thigh-right-short:Coxa D` },
    { key: 'thighLeftCm', label: $localize`:@@training.body.measure.thigh-left-short:Coxa E` },
    {
      key: 'calfRightCm',
      label: $localize`:@@training.body.measure.calf-right-short:Panturrilha D`,
    },
    { key: 'calfLeftCm', label: $localize`:@@training.body.measure.calf-left-short:Panturrilha E` },
    {
      key: 'chestSkinfoldMm',
      label: $localize`:@@training.body.measure.chest-skinfold-short:Dobra Peitoral`,
    },
    {
      key: 'abdomenSkinfoldMm',
      label: $localize`:@@training.body.measure.abdomen-skinfold-short:Dobra Abdominal`,
    },
    {
      key: 'thighSkinfoldMm',
      label: $localize`:@@training.body.measure.thigh-skinfold-short:Dobra da Coxa`,
    },
  ] as const;
  return rows.map(({ key, label }) => {
    const found = latest[key];
    return {
      key,
      label,
      value: found
        ? key.endsWith('SkinfoldMm')
          ? formatMm(found.value)
          : formatCm(found.value)
        : null,
      date: found?.measuredOn ?? '',
    };
  });
}

/** De onde veio o percentual de gordura; sem método conhecido, foi a pessoa que informou. */
export function fatMethodLabel(method: string | null): string {
  return method === 'navy'
    ? $localize`:@@training.body.fat.method.navy:Marinha`
    : method === 'bioimpedance'
      ? $localize`:@@training.body.fat.method.bioimpedance:Bioimpedância`
      : $localize`:@@training.body.fat.method.manual:Informado por você`;
}
