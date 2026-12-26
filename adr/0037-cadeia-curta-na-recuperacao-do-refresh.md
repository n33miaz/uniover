# 0037. Cadeia curta de recuperações do refresh

- **Status:** Aceito (substitui a regra "sem cadeia" do [0015](0015-recuperacao-do-refresh.md)); passar do teto pede antes a prova do aparelho, pelo [0054](0054-prova-do-aparelho-sem-o-cookie.md)
- **Data:** 14/12/2026

## Contexto

O [0015](0015-recuperacao-do-refresh.md) permite uma única recuperação por token girado: o aparelho que perdeu a
resposta do refresh prova que tem a chave da família e recebe um sucessor novo. Se a resposta da própria recuperação
também se perde, o aparelho volta a apresentar o mesmo token, que já foi recuperado, e a API revoga a família.

Isso aconteceu de fato: o iPhone que alterna a tela várias vezes em poucos segundos, somado a reinícios da API,
perdia duas respostas seguidas e saía da conta sozinho.

## Decisão

- O sucessor que uma recuperação consumiu (uso e recuperação no mesmo instante) nunca chegou ao aparelho e nunca
  recupera.
- O token que o aparelho apresentou pode recuperar de novo. A API segue os sucessores consumidos por recuperações até o
  primeiro sem uso, no máximo `RefreshRecoveryChainLimit` elos (padrão 5, teto 20; 0 volta à regra de uma só).
- Cada elo exige desafio de uso único e assinatura nova da chave do aparelho. O fim da cadeia precisa estar sem uso,
  sem revogação e sem vencimento; se alguém o usou num refresh comum, o token antigo foi copiado e a família é revogada.
- Passar do teto revoga a família, como antes.
- O restante do 0015 (janela, prova, trava por família) não muda.

## Consequências

- Respostas perdidas seguidas só derrubam a sessão depois do teto da cadeia.
- Quem tem só o cookie, sem a chave, continua revogando a família ao usá-lo depois de girado.
- Quem tem o cookie e controla um script na página consegue pedir mais assinaturas, no máximo até o teto; a CSP do
  [0014](0014-csp-com-nonce.md) segue sendo a defesa dessa parte.

## Alternativas consideradas

- **Manter uma recuperação só:** deixa o aparelho legítimo sem a sessão em redes ruins.
- **Teto sem limite:** alonga a janela de abuso de quem controla um script na página; o teto configurável a limita.
