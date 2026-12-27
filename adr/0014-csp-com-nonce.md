# 0014. CSP estrita com nonce por requisição, gerado pela API e injetado no `index.html`

- **Status:** Aceito
- **Data:** 18/10/2026

## Contexto

O app é um PWA em Angular servido pela própria API. Uma Content-Security-Policy sem `unsafe-inline` é a
principal defesa contra injeção de script e de estilo. O problema é que o Angular injeta os estilos dos
componentes em tempo de execução, e o build de produção ainda costumava embutir um `<style>` com o CSS crítico
no `index.html`. Com uma política estrita, nada disso funcionaria sem uma forma de autorizar esses estilos.

## Decisão

- A CSP não usa `unsafe-inline` em diretiva nenhuma. Scripts vêm só de `'self'`; estilos vêm de `'self'` e de
  um **nonce**.
- A API gera um nonce novo (16 bytes aleatórios) **por requisição**. A mesma instância escopada alimenta o
  cabeçalho `Content-Security-Policy` e o `index.html`, então os dois sempre combinam.
- O `index.html` publicado guarda o marcador `__CSP_NONCE__`. Ao entregar a página, a API troca o marcador pelo
  nonce da requisição. O `<app-root>` leva `ngCspNonce="__CSP_NONCE__"`, e é assim que o Angular passa o nonce
  aos estilos que ele injeta.
- **Mapa de importações:** o build pode fazer os arquivos de código importarem uns aos outros por um nome estável, com um
  `<script type="importmap">` no `index.html` que diz o nome com hash de cada um (`apps/web/scripts/stable-imports.mjs`,
  desligado por padrão). O navegador trata o mapa como script em linha, então `script-src` ganha o SHA-256 do texto dele, e
  só dele. A API calcula o hash uma vez, ao subir, a partir do `index.html` que serve. Sem o mapa a política não muda.
- O CSS crítico embutido (`inlineCritical`) fica **desligado no build de produção**: ele criava um `<style>` e
  um `<script>` sem nonce, e a página ficaria sem estilo.
- Os cabeçalhos são escritos no início da resposta, para sobreviver à limpeza que o tratador de exceções faz.
- **Trusted Types:** a API declara `require-trusted-types-for 'script'` e a lista de políticas permitidas, e o
  navegador que conhece o recurso confere que só valores aprovados por uma política chegam aos pontos que viram
  script ou HTML. O modo vem de `SecurityHeaders:TrustedTypes`; um valor desconhecido impede a API de subir.

  | Modo | O que a API envia |
  | --- | --- |
  | `Off` | Nada além da CSP principal. |
  | `ReportOnly` (padrão) | As duas diretivas em `Content-Security-Policy-Report-Only`; a CSP principal não muda. |
  | `Enforce` | As duas diretivas no fim da CSP principal. |

- **Políticas permitidas:** `angular`, que o framework traz no build de produção e cria sob demanda, e
  `uniover#sw`, criada em `register-sw.ts`, que aprova só o endereço `/sw.js`. As políticas `angular#unsafe-*`
  ficam fora da lista: o app não usa `bypassSecurityTrust*` (conferido no lint).
- O padrão só passa a `Enforce`, numa mudança própria, quando os testes de ponta a ponta no modo que barra
  estiverem verdes e aparelhos reais não tiverem nenhum relato no modo `ReportOnly`.

## Consequências

- Estilo ou script em linha sem nonce passa a ser bloqueado: bibliotecas novas precisam funcionar sem eles.
  Os testes de ponta a ponta do PWA falham em qualquer violação de CSP, o que pega esse caso cedo.
- O `index.html` não pode ser servido como arquivo estático cru; só a API o entrega, e o arquivo cru fica
  escondido do servidor de arquivos.
- **Service worker:** a página guardada em cache pelo worker carrega o nonce e o cabeçalho **da mesma
  resposta**, então o par continua coerente offline e a página não quebra (verificado nos testes de ponta a
  ponta, sem violação de CSP). O custo é que o nonce fica "congelado" naquela cópia até a próxima versão do
  worker, que renova o cache. Por isso nunca se deve servir HTML antigo com a CSP de outra época.
- Uma biblioteca nova que crie a própria política de Trusted Types precisa entrar na lista, no `SecurityHeaders.cs`
  e no servidor de testes. O navegador sem suporte ignora as diretivas, e o registro do worker usa o texto puro.
- `ReportOnly` não envia os relatos a um servidor: eles aparecem no console do navegador e no evento
  `securitypolicyviolation`, que os testes de ponta a ponta escutam.
- O hash do mapa vale para um texto só: qualquer passo que altere o mapa precisa rodar antes de a API subir. O servidor de
  testes repete a regra.
- Qualquer mudança no formato do marcador exige alterar API, `index.html` e servidor de testes juntos.

## Alternativas consideradas

- **Hash dos estilos e scripts:** exigiria recalcular a cada build do Angular e não cobre os estilos que o
  Angular injeta em tempo de execução, que não existem no arquivo. Só o mapa de importações o usa: é um texto único, conhecido
  quando a API sobe.
- **Nonce no mapa de importações:** o nonce em `script-src` liberaria qualquer script que o levasse; o hash libera um texto.
- **`unsafe-inline` em `style-src`:** resolveria o problema de estilos, mas abre a porta que a CSP existe para
  fechar.
- **Nonce fixo no build:** um valor previsível não protege nada; o nonce só vale se for imprevisível a cada
  resposta.
