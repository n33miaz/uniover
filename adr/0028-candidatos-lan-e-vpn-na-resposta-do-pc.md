# 0028. Candidatos de LAN e VPN na resposta SDP do PC

- **Status:** Aceito
- **Data:** 04/12/2026

## Contexto

Uma VPN roteada dá ao celular outro caminho até o PC. Quando a configuração de uma faixa extra
restringe a resposta SDP a essa faixa, o celular perde os candidatos da rede doméstica. Se o PC
não tem um endereço na faixa configurada, a resposta fica sem candidatos locais.

## Decisão

As respostas SDP de controle e tela começam com a seleção padrão de endereços locais do PC e
acrescentam os endereços locais nas faixas extras validadas, de qualquer interface, inclusive de
adaptadores VPN.
Cada endereço é anunciado uma só vez. A seleção padrão prefere IPv4 privado e IPv6 ULA de
interfaces físicas e usa interfaces virtuais como alternativa quando necessário.

Esta decisão substitui a exclusão de endereços de VPN da resposta no
[ADR 0023](0023-faixa-vpn-no-canal-direto-do-pc.md). As faixas continuam opcionais e vazias por
padrão. A validação das faixas, a filtragem dos candidatos remotos e a conferência do par ICE
seguem as regras desse ADR.

## Consequências

A rede doméstica continua disponível quando o celular está em casa, inclusive se o adaptador
VPN estiver indisponível. Quando uma faixa configurada corresponde a um endereço da VPN, o SDP
revela esse IP do PC e a porta UDP efêmera do candidato à API de sinalização e ao app que recebe
a resposta. Quem recebe a resposta pela VPN também vê os endereços da rede local do PC, junto com o
da VPN. O agente tenta usar esses endereços para ICE. A rota, o firewall e as regras de acesso
da VPN determinam quem pode alcançá-lo, e o controle e a tela continuam sujeitos às permissões e
à autenticação da sessão.

## Alternativas consideradas

- Anunciar só os candidatos da faixa extra elimina caminhos válidos pela rede doméstica.
- Anunciar endereços VPN automaticamente amplia a exposição para instalações sem configuração da faixa.
