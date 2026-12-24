import { APP_CONFIG } from '../../../../core/config/app-config';

const BASE = `${APP_CONFIG.apiBase}/v1/training`;

/** Caminho da leitura incremental de exercícios (o puxador acrescenta `?after=&limit=`). */
export const EXERCISES_PATH = `${BASE}/exercises`;

/** Caminho da escolha de salto de carga de um exercício (escrita; sai pela fila). */
export function exerciseStepPath(id: string): string {
  return `${EXERCISES_PATH}/${encodeURIComponent(id)}/step`;
}

/** Caminho do `PUT` de um exercício próprio (escrita; sai pela fila). */
export function exercisePath(id: string): string {
  return `${EXERCISES_PATH}/${encodeURIComponent(id)}`;
}
