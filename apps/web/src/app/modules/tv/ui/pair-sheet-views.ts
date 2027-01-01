import { tvElsewhereWords } from '../../../core/tv-permission/tv-choice';
import type { TvSceneName } from '../../../shared/ui/tv-scene';
import type { TvPairFailure } from '../data/tv-pair';

/**
 * Em que ponto a folha está: pedindo o código à TV, esperando a pessoa digitá-lo (`entry`), pareando,
 * concluída ou com um problema a contar (`refused`: o código não serviu e é preciso pedir outro; os demais pedem para
 * tentar de novo ou só fechar).
 */
export type PairPhase =
  | 'asking'
  | 'entry'
  | 'pairing'
  | 'done'
  | 'refused'
  | 'unconfirmed'
  /** Só pelo celular: procurando a TV, escolhendo entre as achadas, esperando o "Permitir" nela, sem aceite. */
  | 'searching'
  | 'choose'
  | 'allow'
  | 'expired'
  /** The TV accepted, but it does not have the certificate of the pairing it would replace: only the person saw which TV asked. */
  | 'confirm'
  /** O aparelho achado já é outra TV da conta neste celular. */
  | 'another'
  /** The PC drives another TV: for who may choose this one, and for who may not. */
  | 'elsewhere'
  | 'elsewhereLocked'
  | Exclude<TvPairFailure, 'code'>;

/**
 * What a phase shows: the drawing, the words and its main action. In `leave` the sheet works or waits and the only way is
 * out; the others wait for the person.
 */
interface PairView {
  readonly scene: TvSceneName;
  readonly title: string;
  readonly text: string;
  readonly main: 'leave' | 'ready' | 'code' | 'retry' | 'choose' | 'confirm' | 'close';
}

export function pairViews(): Record<PairPhase, PairView> {
  const elsewhere = tvElsewhereWords();
  return {
    asking: {
      scene: 'code',
      title: $localize`:@@tv.pair.asking.title:Código na TV`,
      text: $localize`:@@tv.pair.asking.text:A TV vai mostrar um código na tela. Digite-o aqui.`,
      main: 'leave',
    },
    searching: {
      scene: 'search',
      title: $localize`:@@tv.pair.searching.title:Procurando a TV`,
      text: $localize`:@@tv.pair.searching.text:Deixe a TV ligada e o celular na mesma rede que ela.`,
      main: 'leave',
    },
    choose: {
      scene: 'search',
      title: $localize`:@@tv.pair.choose.title:Qual É a TV?`,
      text: $localize`:@@tv.pair.choose.text:Toque na TV que você quer parear.`,
      main: 'leave',
    },
    allow: {
      scene: 'allow',
      title: $localize`:@@tv.pair.allow.title:Aceite na TV`,
      text: $localize`:@@tv.pair.allow.text:Aperte OK no controle dela.`,
      main: 'leave',
    },
    entry: {
      scene: 'code',
      title: $localize`:@@tv.pair.entry.title:Digite o Código`,
      text: $localize`:@@tv.pair.entry.text:São os 6 caracteres que aparecem na TV.`,
      main: 'leave',
    },
    pairing: {
      scene: 'link',
      title: $localize`:@@tv.pair.pairing.title:Pareando…`,
      text: $localize`:@@tv.pair.pairing.text:Isso leva alguns segundos.`,
      main: 'leave',
    },
    done: {
      scene: 'done',
      title: $localize`:@@tv.pair.done.title:TV Pareada`,
      text: $localize`:@@tv.pair.done.text:O controle volta em instantes.`,
      main: 'ready',
    },
    refused: {
      scene: 'failed',
      title: $localize`:@@tv.pair.refused.title:Peça Outro Código`,
      text: $localize`:@@tv.pair.refused.text:O código não serviu ou venceu.`,
      main: 'code',
    },
    unconfirmed: {
      scene: 'failed',
      title: $localize`:@@tv.pair.unconfirmed.title:A TV Não Aceitou`,
      text: $localize`:@@tv.pair.unconfirmed.text:Tente de novo com um código novo.`,
      main: 'code',
    },
    wait: {
      scene: 'expired',
      title: $localize`:@@tv.pair.wait.title:Espere um Instante`,
      text: $localize`:@@tv.pair.wait.text:Deixe passar alguns segundos e peça outro código.`,
      main: 'code',
    },
    expired: {
      scene: 'expired',
      title: $localize`:@@tv.pair.expired.title:Ninguém Aceitou na TV`,
      text: $localize`:@@tv.pair.expired.text:Tente de novo e escolha Permitir.`,
      main: 'retry',
    },
    confirm: {
      scene: 'allow',
      title: $localize`:@@tv.pair.confirm.title:Foi na Sua TV?`,
      text: $localize`:@@tv.pair.confirm.text:O pedido apareceu na tela da sua TV e você aceitou?`,
      main: 'confirm',
    },
    unreachable: {
      scene: 'silent',
      title: $localize`:@@tv.pair.unreachable.title:A TV Não Respondeu`,
      text: $localize`:@@tv.pair.unreachable.text:Veja se ela está ligada e tente de novo.`,
      main: 'retry',
    },
    another: {
      scene: 'failed',
      title: $localize`:@@tv.pair.another.title:É Outra TV da Sua Conta`,
      text: $localize`:@@tv.pair.another.text:Ligue a TV certa e tente de novo.`,
      main: 'retry',
    },
    failed: {
      scene: 'failed',
      title: $localize`:@@tv.pair.failed.title:Não Deu Certo`,
      text: $localize`:@@tv.pair.failed.text:Espere um instante e tente de novo.`,
      main: 'retry',
    },
    unsupported: {
      scene: 'update',
      title: $localize`:@@tv.pair.unsupported.title:Pareamento Indisponível`,
      text: $localize`:@@tv.pair.unsupported.text:Atualize o UniOver e tente de novo.`,
      main: 'close',
    },
    forbidden: {
      scene: 'locked',
      title: $localize`:@@tv.pair.forbidden.title:Só Quem Administra`,
      text: $localize`:@@tv.pair.forbidden.text:Peça a quem administra o app para parear a TV.`,
      main: 'close',
    },
    elsewhere: {
      scene: 'silent',
      title: elsewhere.title,
      text: elsewhere.choose,
      main: 'choose',
    },
    elsewhereLocked: {
      scene: 'locked',
      title: elsewhere.title,
      text: elsewhere.ask,
      main: 'close',
    },
  };
}
