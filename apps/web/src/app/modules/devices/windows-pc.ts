/**
 * Se o navegador roda num computador com Windows (o único sistema para o qual o conector existe). Função pura: recebe
 * o que o navegador informa, para a tabela de agentes de usuário se testar sem navegador. O Windows Phone (extinto)
 * também diz "Windows NT" e fica de fora; tela de toque não exclui, porque há notebooks com ela.
 */
export function isWindowsPc(env: { readonly userAgent: string }): boolean {
  return /\bWindows NT\b/.test(env.userAgent) && !/\bWindows Phone\b/.test(env.userAgent);
}

/**
 * Se o navegador é de um celular ou tablet (Android, iPhone, iPad que ainda se anuncia como tal): a página explica que
 * o programa vai no computador e que o celular aprova depois. O iPad recente se diz Mac e cai no caso "outro
 * computador", cujo texto também serve.
 */
export function isPhone(env: { readonly userAgent: string }): boolean {
  return /\b(Android|iPhone|iPad|iPod)\b|\bMobile\b/.test(env.userAgent) && !isWindowsPc(env);
}

/** Caminho do conector que o site serve (ver `public/conectar`). */
export const CONNECTOR_URL = '/conectar/conectar-uniover.cmd';
