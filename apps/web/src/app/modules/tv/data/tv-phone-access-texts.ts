import type { TvSceneName } from '../../../shared/ui/tv-scene';
import type { AccessBeginEnd, AccessPutEnd } from './tv-phone-access-api';

/** Every code `givePermission` rejects with. */
export const ACCESS_APP_ENDS = [
  'invalid',
  'unknown_tv',
  'unsupported',
  'not_paired',
  'no_identity',
  'code_refused',
  'cancelled',
  'hidden',
  'origin',
  'failed',
] as const;
export type AccessAppEnd = (typeof ACCESS_APP_ENDS)[number];

/** The PC did not pass to this TV: it does not see it, its own TV is away, somebody else's use holds it, or it stayed. */
type AccessMoveEnd = 'absent' | 'held' | 'in_use' | 'not_moved';

/** How a delivery ends, by who said it. */
export type AccessEnd =
  | `begin:${AccessBeginEnd}`
  | `app:${AccessAppEnd}`
  | `put:${AccessPutEnd}`
  | `move:${AccessMoveEnd}`;

/**
 * `code`: the PC shows it, and the tap opens the `window` of the app. From `looking` on, the PC drives another TV: `which`
 * of the found ones is this, `move` asks before anything changes, and `back` undoes it.
 */
export type AccessPhase =
  | 'choose'
  | 'finding'
  | 'code'
  | 'window'
  | 'sending'
  | 'looking'
  | 'which'
  | 'move'
  | 'moving'
  | 'back'
  | AccessEnd;

/** The PC, and the TV it has now; empty while nobody knows one. */
export interface AccessNames {
  readonly pc: string;
  readonly tv: string;
}

/** `main` is the action of the phase: `wait` and `leave` have only the way out, and `leave` still gives up. */
export interface AccessView {
  readonly scene: TvSceneName;
  readonly title: string;
  readonly text: string;
  readonly main: 'leave' | 'wait' | 'type' | 'move' | 'retry' | 'ready' | 'close';
}

const view = (
  scene: TvSceneName,
  main: AccessView['main'],
  title: string,
  text: string,
): AccessView => ({ scene, main, title, text });

/** What the sheet says in each phase. A status or a code without a sentence here does not compile. */
export function accessViews({ pc, tv }: AccessNames): Readonly<Record<AccessPhase, AccessView>> {
  const moment = $localize`:@@tv.access.moment:Isso leva alguns segundos.`;
  const busy = $localize`:@@tv.access.busy.title:O PC Está Ocupado`;
  const limit = view(
    'expired',
    'retry',
    $localize`:@@tv.access.limit.title:Espere um Instante`,
    $localize`:@@tv.access.limit.text:Foram muitos pedidos seguidos. Tente de novo em um minuto.`,
  );
  const gone = view(
    'failed',
    'close',
    $localize`:@@tv.access.gone.title:Não Está Mais na Conta`,
    $localize`:@@tv.access.gone.text:Esta TV ou o PC ${pc}:pc: saiu da sua conta.`,
  );
  const wrong = $localize`:@@tv.access.failed.title:Não Deu Certo`;
  return {
    choose: view(
      'search',
      'leave',
      $localize`:@@tv.access.choose.title:Qual PC?`,
      $localize`:@@tv.access.choose.text:Ele também vai controlar esta TV.`,
    ),
    finding: view(
      'search',
      'leave',
      $localize`:@@tv.access.finding.title:Procurando a TV`,
      $localize`:@@tv.access.finding.text:O PC ${pc}:pc: está procurando. Deixe a TV ligada.`,
    ),
    code: view(
      'code',
      'type',
      $localize`:@@tv.access.code.title:Veja o Código no PC`,
      $localize`:@@tv.access.code.text:O código está na tela do PC ${pc}:pc:.`,
    ),
    window: view(
      'code',
      'leave',
      $localize`:@@tv.access.window.title:Digite o Código`,
      $localize`:@@tv.access.window.text:Use a janela que o app abriu.`,
    ),
    sending: view('link', 'wait', $localize`:@@tv.access.sending.title:Enviando ao PC…`, moment),
    looking: view(
      'search',
      'leave',
      $localize`:@@tv.access.looking.title:O PC Usa Outra TV`,
      $localize`:@@tv.access.looking.text:Procurando esta TV pelo PC ${pc}:pc:.`,
    ),
    which: view(
      'search',
      'leave',
      $localize`:@@tv.access.which.title:Qual É a TV?`,
      $localize`:@@tv.access.which.text:O PC ${pc}:pc: achou mais de uma. Toque nesta.`,
    ),
    move: view(
      'search',
      'move',
      $localize`:@@tv.access.move.title:Trocar a TV do PC?`,
      tv
        ? $localize`:@@tv.access.move.text:O PC ${pc}:pc: vai deixar a TV ${tv}:tv: e passar para esta.`
        : $localize`:@@tv.access.move.first:O PC ${pc}:pc: vai passar para esta TV.`,
    ),
    moving: view(
      'link',
      'wait',
      $localize`:@@tv.access.moving.title:Trocando a TV do PC…`,
      $localize`:@@tv.access.moving.text:Isso pode levar até 2 minutos.`,
    ),
    back: view(
      'link',
      'wait',
      $localize`:@@tv.access.back.title:Desfazendo a Troca…`,
      $localize`:@@tv.access.back.text:O PC ${pc}:pc: está voltando para a TV ${tv}:tv:.`,
    ),

    'begin:already_allowed': view(
      'done',
      'ready',
      $localize`:@@tv.access.already.title:O PC Já Controla a TV`,
      $localize`:@@tv.access.already.text:O PC ${pc}:pc: já tem a permissão dela.`,
    ),
    'begin:busy': view(
      'expired',
      'retry',
      busy,
      $localize`:@@tv.access.begin.busy:Ele ainda espera um código. Tente de novo em 5 minutos.`,
    ),
    'begin:no_screen': view(
      'locked',
      'retry',
      $localize`:@@tv.access.no-screen.title:Desbloqueie o PC`,
      $localize`:@@tv.access.no-screen.text:A tela do PC ${pc}:pc: está bloqueada ou desligada.`,
    ),
    'begin:tv_not_selected': view(
      'silent',
      'retry',
      $localize`:@@tv.access.begin.not-selected.title:O PC Não Vê Esta TV`,
      $localize`:@@tv.access.begin.not-selected.text:Veja se ela está ligada, na mesma rede do PC ${pc}:pc:.`,
    ),
    'begin:drop_pending': view(
      'expired',
      'retry',
      $localize`:@@tv.access.drop.title:Espere o PC Terminar`,
      $localize`:@@tv.access.drop.text:Ele ainda está apagando a permissão de antes.`,
    ),
    'begin:offline': view(
      'silent',
      'retry',
      $localize`:@@tv.access.begin.offline.title:O PC Não Respondeu`,
      $localize`:@@tv.access.begin.offline.text:Veja se o PC ${pc}:pc: está ligado e com internet.`,
    ),
    'begin:unsupported': view(
      'update',
      'close',
      $localize`:@@tv.access.begin.unsupported.title:Atualize o PC`,
      $localize`:@@tv.access.begin.unsupported.text:O PC ${pc}:pc: precisa de um UniOver mais novo.`,
    ),
    'begin:failed': view(
      'failed',
      'retry',
      wrong,
      $localize`:@@tv.access.begin.failed:O PC ${pc}:pc: não conseguiu começar.`,
    ),
    'begin:no_answer': view(
      'silent',
      'retry',
      $localize`:@@tv.access.no-answer.title:Sem Resposta`,
      $localize`:@@tv.access.no-answer.text:Veja a internet deste celular.`,
    ),
    'begin:gone': gone,
    'begin:limit': limit,

    'app:invalid': view(
      'update',
      'close',
      $localize`:@@tv.access.invalid.title:O App Recusou o Pedido`,
      $localize`:@@tv.access.invalid.text:Atualize o app neste celular.`,
    ),
    'app:unknown_tv': view(
      'failed',
      'close',
      $localize`:@@tv.access.unknown-tv.title:A TV Saiu do Celular`,
      $localize`:@@tv.access.unknown-tv.text:Pareie este celular com a TV antes.`,
    ),
    'app:unsupported': view(
      'locked',
      'close',
      $localize`:@@tv.access.app.unsupported.title:Só com TV Samsung`,
      $localize`:@@tv.access.app.unsupported.text:Esta TV não passa a permissão para um PC.`,
    ),
    'app:not_paired': view(
      'failed',
      'close',
      $localize`:@@tv.access.not-paired.title:Pareie o Celular Antes`,
      $localize`:@@tv.access.not-paired.text:A TV não aceita mais este celular. Pareie de novo pelo controle.`,
    ),
    'app:no_identity': view(
      'silent',
      'close',
      $localize`:@@tv.access.no-identity.title:Use o Controle Antes`,
      $localize`:@@tv.access.no-identity.text:Com a TV ligada, aperte uma tecla neste celular e volte aqui.`,
    ),
    'app:code_refused': view(
      'failed',
      'retry',
      $localize`:@@tv.access.refused.title:O Código Não Conferiu`,
      $localize`:@@tv.access.refused.text:Foram 5 erros. Em 5 minutos, peça outro código.`,
    ),
    'app:cancelled': view(
      'code',
      'type',
      $localize`:@@tv.access.cancelled.title:Falta o Código`,
      $localize`:@@tv.access.cancelled.text:Ele continua na tela do PC ${pc}:pc:.`,
    ),
    'app:hidden': view(
      'code',
      'type',
      $localize`:@@tv.access.hidden.title:O App Saiu da Tela`,
      $localize`:@@tv.access.hidden.text:Digite o código com o app aberto.`,
    ),
    'app:origin': view(
      'locked',
      'close',
      $localize`:@@tv.access.origin.title:Abra o App de Novo`,
      $localize`:@@tv.access.origin.text:Ele não reconheceu esta página.`,
    ),
    'app:failed': view(
      'failed',
      'retry',
      wrong,
      $localize`:@@tv.access.app.failed:O celular não conseguiu ler a permissão.`,
    ),

    'put:ok': view(
      'done',
      'ready',
      $localize`:@@tv.access.ok.title:O PC Já Pode Usar`,
      $localize`:@@tv.access.ok.text:O PC ${pc}:pc: também controla esta TV.`,
    ),
    'put:busy': view(
      'expired',
      'retry',
      busy,
      $localize`:@@tv.access.put.busy:Ele está terminando outro envio. Tente de novo em instantes.`,
    ),
    'put:expired': view(
      'expired',
      'retry',
      $localize`:@@tv.access.expired.title:O Código Venceu`,
      $localize`:@@tv.access.expired.text:Tente de novo para ver outro.`,
    ),
    'put:sealed_invalid': view(
      'failed',
      'retry',
      $localize`:@@tv.access.sealed.title:O PC Não Abriu o Envio`,
      $localize`:@@tv.access.sealed.text:Nada mudou nele. Tente com outro código.`,
    ),
    'put:tv_not_selected': view(
      'silent',
      'retry',
      $localize`:@@tv.access.put.not-selected.title:O PC Está em Outra TV`,
      $localize`:@@tv.access.put.not-selected.text:A TV que o PC ${pc}:pc: usa não é esta.`,
    ),
    'put:tv_unreachable': view(
      'silent',
      'retry',
      $localize`:@@tv.access.unreachable.title:A TV Não Respondeu`,
      $localize`:@@tv.access.unreachable.text:Veja se ela está ligada, na mesma rede do PC.`,
    ),
    'put:tv_standby': view(
      'off',
      'retry',
      $localize`:@@tv.access.standby.title:A TV Está Desligada`,
      $localize`:@@tv.access.standby.text:Ligue a TV e tente de novo.`,
    ),
    'put:phone_permission_refused': view(
      'failed',
      'close',
      $localize`:@@tv.access.tv-refused.title:A TV Não Aceitou o PC`,
      $localize`:@@tv.access.tv-refused.text:Este celular continua controlando a TV.`,
    ),
    'put:offline': view(
      'silent',
      'retry',
      $localize`:@@tv.access.put.offline.title:O PC Saiu da Internet`,
      $localize`:@@tv.access.put.offline.text:Nada foi enviado. Veja a conexão do PC ${pc}:pc:.`,
    ),
    'put:failed': view(
      'failed',
      'retry',
      wrong,
      $localize`:@@tv.access.put.failed:A TV não confirmou o PC ${pc}:pc:.`,
    ),
    'put:unknown': view(
      'silent',
      'retry',
      $localize`:@@tv.access.unknown.title:A Resposta Se Perdeu`,
      $localize`:@@tv.access.unknown.text:Pode ter dado certo. Tente de novo para saber.`,
    ),
    'put:gone': gone,
    'put:limit': limit,

    'move:absent': view(
      'silent',
      'retry',
      $localize`:@@tv.access.absent.title:O PC Não Achou a TV`,
      $localize`:@@tv.access.absent.text:Ligue a TV na mesma rede do PC ${pc}:pc:.`,
    ),
    'move:held': view(
      'off',
      'retry',
      $localize`:@@tv.access.held.title:Ligue a Outra TV`,
      $localize`:@@tv.access.held.text:O PC ${pc}:pc: usa a TV ${tv}:tv:, que não respondeu. Sem ela, não dá para desfazer a troca.`,
    ),
    'move:in_use': view(
      'locked',
      'close',
      $localize`:@@tv.access.in-use.title:O PC Já Está em Uso`,
      $localize`:@@tv.access.in-use.text:Só quem compartilhou o PC ${pc}:pc: troca a TV dele.`,
    ),
    'move:not_moved': view(
      'silent',
      'retry',
      $localize`:@@tv.access.not-moved.title:O PC Não Trocou de TV`,
      $localize`:@@tv.access.not-moved.text:Veja se o PC ${pc}:pc: e esta TV estão ligados.`,
    ),
  };
}

/** Said after the outcome: the PC should be on the TV it had, and is not. */
export function accessStuckText({ pc, tv }: AccessNames): string {
  return $localize`:@@tv.access.stuck:O PC ${pc}:pc: não voltou para a TV ${tv}:tv:. Abra essa TV no app e escolha-a de novo.`;
}
