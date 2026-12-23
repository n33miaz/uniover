/**
 * Telas que funcionam sem sessão: a recusa de uma renovação não tira ninguém delas, porque o que a pessoa preenche ali (e o
 * segredo do link que a trouxe) só existe na memória da tela. Tudo o que fica sob `/entrar` conta como entrada.
 *
 * `/compras/convite` fica de fora de propósito: não tem guarda, mas entrar num grupo exige sessão.
 */
const PUBLIC_SCREENS: readonly string[] = [
  '/entrar',
  '/recuperar-senha',
  '/redefinir-senha',
  '/conectar',
  '/conhecer',
  '/instalar',
  '/convite',
  '/videos/compartilhar',
];

/** `url` é um endereço do roteador (com ou sem consulta e fragmento). */
export function isPublicScreen(url: string): boolean {
  const path = url.split(/[?#]/)[0];
  return PUBLIC_SCREENS.some((screen) => path === screen || path.startsWith(`${screen}/`));
}
