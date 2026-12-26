# 0055. No iPhone, o ícone novo entra na conta por um código que o app antigo confirma

- **Status:** Aceito (complementa o [0052](0052-instalacao-antiga-e-substituida.md))
- **Data:** 26/12/2026

## Contexto

No iPhone o nome e o ícone de um app instalado são os do dia em que ele foi criado: só um ícone novo mostra os novos. O app do
ícone novo tem cookies e armazenamento próprios e começa sem sessão. A ideia inicial era um passe de uso único no `start_url`
do manifest, para o ícone novo já abrir na conta. Ela depende de o iOS ler um manifest escolhido pela página, e o código do
WebKit mostra que não dá para contar com isso:

- `HTMLLinkElement::process` carrega o manifest assim que o `<link>` entra no documento, e `DocumentLoader` guarda esse
  carregamento: não busca outro no mesmo documento, mesmo que o `href` mude depois.
- O servidor já escreve o `<link>` no HTML. Um passe no fragmento do endereço só é visto pelo script, tarde demais.
- `blob:` e `data:` também são barrados pela CSP do site (`manifest-src 'self'`, [0014](0014-csp-com-nonce.md)).
- Uma rota só funcionaria com o passe no endereço ou num cookie que a busca do manifest talvez não leve.

## Decisão

- **Sem passe e sem rota nova.** O ícone novo usa a entrada por QR que já existe: na tela de entrada do app instalado num iPhone
  ou iPad, `Entrar pelo App Antigo` mostra o código público do pedido, para copiar. O pedido só é feito depois do toque.
- **O app antigo confirma.** Em `Ajustes > Aparência`, a linha `Atualizar Nome e Ícone` abre uma folha com os passos e o campo
  do código, que leva à mesma confirmação do QR (passkey, senha ou sessão recente). A sessão só se abre com `Confirmar Entrada`
  no app novo, que mostra a conta.
- **A linha nunca aparece sozinha.** Só no iPhone e no iPad, e só com a prova de uma instalação antiga do 0052. Nada cobre o app.
- **O antigo sai por último.** Ele continua na conta até o novo entrar, e a folha pede a remoção só no último passo.
- Na volta ao app novo a consulta vem antes da troca do código, porque a aprovação acontece com ele escondido.
- A tela de confirmação fala do app novo só quando a folha a abriu (estado da navegação); um link não muda o texto.

## Consequências

- Nenhum segredo entra num endereço, num manifest ou num ícone. O código não abre sessão sozinho, e a trilha é a do QR.
- A pessoa copia e cola um código e volta ao app novo. O código vale 2 minutos, e a aprovação, 1 minuto.
- Se o iOS fechar o app novo nesse intervalo, o segredo da consulta se perde, e basta pedir outro código.
- Como no QR, a confirmação vale para o app que mostrou o código: por isso a tela diz o aparelho e a rede e pede a prova.
- O que o app antigo guardou só no aparelho não passa para o novo.
- Nada foi conferido num iPhone de verdade.

## Alternativas consideradas

- **Passe no `start_url`:** pelos motivos acima. Exigiria também que o servidor escrevesse outro manifest no HTML.
- **Um código mais curto:** pediria outra tabela e um limite contra tentativas; copiar e colar dispensa digitar.
- **Ligar `outdatedLockIos`:** pede a remoção antes de o app novo entrar.

## Fontes

- github.com/WebKit/WebKit: `Source/WebCore/html/HTMLLinkElement.cpp`, `Source/WebCore/loader/DocumentLoader.cpp`
  (`loadApplicationManifest`), `Source/WebCore/Modules/applicationmanifest/ApplicationManifestParser.cpp` (`parseStartURL`).
