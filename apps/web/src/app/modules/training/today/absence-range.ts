/** O maior intervalo de ausência aceito de uma vez (um ano); evita gravar milhares de dias por um erro de digitação. */
const MAX_ABSENCE_DAYS = 366;

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** O meio-dia UTC do dia, ou `null` quando não existe no calendário (o `Date` levaria 30/02 para março). */
function parseDay(key: string): Date | null {
  if (!DAY_KEY.test(key)) return null;
  const date = new Date(`${key}T12:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== key) return null;
  return date;
}

/**
 * Os dias civis (AAAA-MM-DD) de `from` até `to`, inclusive. Vazio quando uma ponta não é data, quando o fim vem antes do
 * começo ou quando o intervalo passa de um ano. A conta é em UTC ao meio-dia: nenhum horário de verão desloca o dia.
 */
export function absenceDays(from: string, to: string): string[] {
  if (from > to) return [];
  const cursor = parseDay(from);
  const end = parseDay(to);
  if (!cursor || !end) return [];
  const days: string[] = [];
  while (cursor <= end) {
    if (days.length >= MAX_ABSENCE_DAYS) return [];
    days.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}
