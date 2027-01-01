/** Esperas (ms) entre as tentativas de abrir o canal depois de uma falha; a última se repete. */
export const DIRECT_BACKOFF_MS: readonly number[] = [5_000, 15_000, 60_000];
/**
 * A primeira reabertura depois de o canal ter PARADO (`stalled`) é bem mais curta que o recuo de uma falha: um solavanco
 * de Wi-Fi não deve deixar a pessoa na nuvem lenta por 5 s. Só vale quando não houve outra reabertura assim há menos de
 * {@link STABLE_MS} (um canal que para toda hora volta ao recuo de sempre, e cresce).
 */
export const STALLED_FIRST_RETRY_MS = 1_500;
/**
 * With the image of the PC still arriving under the channel that dropped, the first try goes at once: the PC keeps the image for a
 * short time. Not again within this time (ms), so a channel that opens and drops in a loop follows the usual waits.
 */
export const AT_ONCE_RETRY_GAP_MS = 10_000;
/**
 * The PC is back: the wait in progress is dropped, but the tries this causes are never closer than this (ms), the shortest wait
 * after a failure. A PC that comes and goes does not make the app ask faster than a network that fails.
 */
export const RETURN_RETRY_GAP_MS = 5_000;
/** O comando que não recebe a resposta do agente no canal: resultado incerto (a mesma regra da nuvem). */
export const ACK_TIMEOUT_MS = 6_500;
/** Quanto antes do fim da vida do canal o app abre outro (a vida vem do agente, no `ready`). */
export const RENEW_MARGIN_MS = 30_000;
/** O canal que durou isto (ou mais) antes de cair já provou que funciona: o recuo recomeça do início. */
export const STABLE_MS = 60_000;
/** How long a hidden page keeps an open PC channel (the screen session it carries has the same grace); a page that goes away closes it at once. */
export const DIRECT_HIDDEN_GRACE_MS = 30_000;
/**
 * The same for a channel that only serves the TV, which has no screen session to keep. Under the 20 s of silence after which the
 * agent ends a channel by itself, so a page that was frozen meanwhile never comes back to one that is already gone.
 */
export const DIRECT_TV_HIDDEN_GRACE_MS = 15_000;
/** Wait before another renewal after one that failed with the channel in use still alive. */
export const RENEW_RETRY_MS = 5_000;
/** How long the new channel may take to serve once the one in use ended: past it, this is a drop like any other. */
export const RENEW_SWAP_LIMIT_MS = 8_000;
/** Teto da espera de silêncio da nuvem antes de o canal assumir (um pedido lento da nuvem não pode adiar o canal sem fim). */
export const MAX_CLOUD_IDLE_MS = 2_000;
/**
 * Acima disto de ida e volta medida no canal, a TV volta para a nuvem: um canal que demora mais que o piso da nuvem (200 a
 * 460 ms medidos) não ajuda, e a nuvem não custa nada. O sinal de vida mede a cada segundo.
 */
export const DIRECT_TV_MAX_RTT_MS = 250;
