# 0057. Ar-condicionado pela nuvem oficial do fabricante

- **Status:** Proposto (API implementada junto com este ADR)
- **Data:** 27/12/2026 (ajustado em 01/01/2027)

## Contexto

A pessoa quer controlar o próprio ar-condicionado pelo app sem comprar nem instalar nada, também com todos os computadores
desligados. O plano dos módulos previa a nuvem oficial pelo agente, com o token no cofre do PC: isso exige um PC ligado.
A comparação dos caminhos sem custo está em [`docs/plans/air-conditioner.md`](../docs/plans/air-conditioner.md).

## Decisão

1. **A API fala direto com a nuvem oficial (ThinQ Connect)**, com o token pessoal que cada pessoa cria no site do fabricante. São
   as mesmas chamadas HTTPS do SDK oficial, sem dependência nova.
2. **Módulo novo, `Climate`**, com schema próprio (`climate`): uma conexão por conta e os ids opacos dos aparelhos. O id do
   fabricante nunca sai da API, e nenhum estado de aparelho é gravado.
3. **O token é um segredo da pessoa.** Fica cifrado com AES-GCM, vinculado à conta, com uma chave só deste módulo (item 10). Sem a
   chave, ninguém conecta. Ele nunca sai numa resposta, num log ou num erro. Desconectar, perder o módulo ou ter a conta removida o
   apaga; uma pausa, não.
4. **O endereço é fixo no código**, por região, em https e sem seguir redirecionamento. O valor do `x-api-key` é o que o
   [SDK público do fabricante](https://github.com/thinq-connect/pythinqconnect/blob/bfeb37f75ae001c231dbcde771e4152b30f82346/thinqconnect/const.py)
   distribui a todos, igual para todo cliente dele: não é segredo do UniOver nem de uma pessoa. Um valor na configuração vence.
5. **O que a tela oferece vem do perfil do próprio aparelho**, nunca de uma lista fixa. Um pedido com algo que ele não tem é
   recusado inteiro, antes de qualquer comando.
6. **Nada roda sozinho.** Uma chamada só sai de uma leitura ou de um comando. A leitura vale por alguns segundos, por conta, e
   depois de "chamadas demais" o módulo espera e responde com o último estado conhecido.
7. **Acesso por `module:climate`.** Cada conta só alcança os próprios aparelhos, inclusive a do administrador; o de outra conta
   responde como um que não existe.
8. **Ligado no repositório, sem nenhum passo na hospedagem.** Ligado não quer dizer aberto: só o dono tem o módulo, e outra pessoa
   depende da permissão (item 7). `Modules__Climate__Enabled=false` no ambiente desliga tudo, com toda rota em 404. A [página pública da ThinQ API](https://smartsolution.developer.lge.com/en/apiManage/thinq_connect),
   na seção "PAT (Personal Access Token)", só permite o token para uso pessoal e não comercial; um serviço adicional, não sancionado
   pela LG Electronics, pede conversa com ela e consentimento por escrito.
9. **Sem o consentimento escrito do fabricante, `module:climate` é dado só a pessoas da casa do dono**, cada uma com o próprio
   token, para uso pessoal e não comercial. Oferecer o módulo a outras pessoas espera esse consentimento.
10. **O servidor faz a própria chave dos tokens.** Um `TokenKey` na configuração vence. Sem ele, o primeiro uso sorteia 32 bytes e os
    guarda numa linha só do schema `climate`, cifrados com AES-GCM sob uma chave derivada (HKDF-SHA256, com sal) da chave que assina as
    sessões. Quando essa chave muda e a anterior está em `PreviousSigningKey`, a linha passa para a atual. Quando nenhuma abre a linha, o
    módulo **falha fechado**: não sorteia outra, não apaga nada, responde `climate-key-unavailable` a quem conecta e escreve o remédio no
    log. Com a chave de assinatura temporária, a linha nunca é criada nem aberta.
11. **Ninguém informa o país.** `country` é opcional: sem ele, a API tenta o país do navegador (`Accept-Language`), o Brasil e um de
    cada outra região do fabricante, e guarda o que respondeu. Só uma recusa leva ao próximo, e são no máximo quatro chamadas. O token
    só vai aos endereços fixos do item 4. Quem manda `country` continua sendo atendido só nele.

## Consequências

- Funciona fora de casa e sem PC, e depende da internet e do serviço do fabricante.
- O servidor passa a guardar uma credencial que controla aparelhos da casa. Perder a chave do módulo obriga cada pessoa a
  conectar de novo, e só depois de alguém ligar `Modules:Climate:ReplaceUnreadableKey`.
- Uma cópia do banco junto com a chave de assinatura abre os tokens: é a mesma confiança das sessões. Só o banco não basta.
- Trocar a chave de assinatura sem `PreviousSigningKey` para o ar-condicionado até ela ser informada. Nada se perde.
- Restaurar um backup pode trazer de volta um token apagado depois dele.
- A espera e a leitura recente ficam na memória do processo e pressupõem uma instância da API, como outros serviços dela.
- A permissão mora no Identity, somada ao catálogo compartilhado, até entrar nele.
- Nada foi provado com um aparelho real; o que falta conferir está no plano.
- **Em aberto:** não foi encontrada regra sobre guardar o token num servidor. Os termos foram pesquisados só por palavras-chave:
  isso é "não encontrado", não "permitido".

## Alternativas consideradas

- **Integração da comunidade pelo serviço não oficial:** usa a conta do app do fabricante, que já bloqueia quem consulta demais.
- **Infravermelho do celular:** só envia, exige o celular no cômodo, e poucos aparelhos têm o emissor.
- **Nuvem oficial pelo agente, com o token no PC:** guarda o segredo fora do servidor, mas não funciona com o PC desligado.
- **SDK oficial em Python:** traria outro ambiente de execução para poucas chamadas HTTPS.
