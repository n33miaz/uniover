import { tvElsewhereWords } from '../../../core/tv-permission/tv-choice';
import { type PairPhase, pairViews } from './pair-sheet-views';

type View = ReturnType<typeof pairViews>[PairPhase];
type Expected = [View['scene'], View['main'], string, string];

const OTHER_TV = 'O PC Está em Outra TV';

// Typed by phase, so a new phase does not compile until its view is listed here.
const EXPECTED: Record<PairPhase, Expected> = {
  asking: ['code', 'leave', 'Código na TV', 'A TV vai mostrar um código na tela. Digite-o aqui.'],
  searching: [
    'search',
    'leave',
    'Procurando a TV',
    'Deixe a TV ligada e o celular na mesma rede que ela.',
  ],
  choose: ['search', 'leave', 'Qual É a TV?', 'Toque na TV que você quer parear.'],
  confirm: [
    'allow',
    'confirm',
    'Foi na Sua TV?',
    'O pedido apareceu na tela da sua TV e você aceitou?',
  ],
  allow: ['allow', 'leave', 'Aceite na TV', 'Aperte OK no controle dela.'],
  entry: ['code', 'leave', 'Digite o Código', 'São os 6 caracteres que aparecem na TV.'],
  pairing: ['link', 'leave', 'Pareando…', 'Isso leva alguns segundos.'],
  done: ['done', 'ready', 'TV Pareada', 'O controle volta em instantes.'],
  refused: ['failed', 'code', 'Peça Outro Código', 'O código não serviu ou venceu.'],
  unconfirmed: ['failed', 'code', 'A TV Não Aceitou', 'Tente de novo com um código novo.'],
  wait: [
    'expired',
    'code',
    'Espere um Instante',
    'Deixe passar alguns segundos e peça outro código.',
  ],
  expired: ['expired', 'retry', 'Ninguém Aceitou na TV', 'Tente de novo e escolha Permitir.'],
  unreachable: [
    'silent',
    'retry',
    'A TV Não Respondeu',
    'Veja se ela está ligada e tente de novo.',
  ],
  another: ['failed', 'retry', 'É Outra TV da Sua Conta', 'Ligue a TV certa e tente de novo.'],
  failed: ['failed', 'retry', 'Não Deu Certo', 'Espere um instante e tente de novo.'],
  unsupported: [
    'update',
    'close',
    'Pareamento Indisponível',
    'Atualize o UniOver e tente de novo.',
  ],
  forbidden: [
    'locked',
    'close',
    'Só Quem Administra',
    'Peça a quem administra o app para parear a TV.',
  ],
  elsewhere: ['silent', 'choose', OTHER_TV, 'Escolha esta TV e tente de novo.'],
  elsewhereLocked: ['locked', 'close', OTHER_TV, 'Peça a quem cuida do PC para escolher esta TV.'],
};

describe('pairViews', () => {
  it('has a view for every phase and for nothing else', () => {
    expect(Object.keys(pairViews()).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(Object.entries(EXPECTED))(
    'shows the drawing, action and words of "%s"',
    (phase, [scene, main, title, text]) => {
      expect(pairViews()[phase as PairPhase]).toEqual({ scene, main, title, text });
    },
  );

  it('says of a PC on another TV the same words as the other sheet that meets it', () => {
    const words = tvElsewhereWords();
    const { elsewhere, elsewhereLocked } = pairViews();

    expect([elsewhere.title, elsewhere.text]).toEqual([words.title, words.choose]);
    expect([elsewhereLocked.title, elsewhereLocked.text]).toEqual([words.title, words.ask]);
  });
});
