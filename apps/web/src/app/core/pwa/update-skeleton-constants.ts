/** Quanto a primeira tela pode demorar na abertura antes de o esqueleto cobri-la (abaixo disso, a troca é imperceptível). */
export const SLOW_BOOT_MS = 300;
/** Quanto uma navegação dentro do app (download do pedaço da tela, guarda) pode demorar antes de o esqueleto da tela de destino aparecer. */
export const ROUTE_WAIT_MS = 200;
/** Identificador do esqueleto estático do `index.html`, que cobre a tela antes de o Angular subir. */
export const BOOT_SKELETON_ID = 'boot-skeleton';
/** Tempo da saída do esqueleto estático (a animação `leaving` dura `--dur-exit`); passado isso ele é tirado do documento. */
export const BOOT_LEAVE_MS = 260;
/** Teto para registrar a demora sem expor a página incompleta por baixo da cobertura. */
export const PAGE_READY_TIMEOUT_MS = 8_000;
