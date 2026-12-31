# 0061. A TV pareada pelo celular também funciona por um PC ligado

- **Status:** Proposto
- **Data:** 31/12/2026

## Contexto

Uma TV pareada só pelo app fica na conta sem PC (`appOnly`, [ADR 0047](0047-tv-pelo-proprio-celular.md)). No navegador
ela dizia apenas "Só pelo app Android", mesmo com um PC da conta ligado ao lado dela. O app precisa continuar
bastando sozinho, e a web precisa funcionar quando há um PC ligado que alcança a TV.

O limite é físico: um PC só controla uma TV da rede em que ele está. Um PC em outra casa não a alcança.

O que já existe e serve aqui: o PC procura as TVs da rede dele (`tv.discovery.v1`), passa a controlar a escolhida
(`tv.select.v1`) e pede o aceite (`tv.permission.v1`, `tv.pair.v1`). A API só deixa procurar nos PCs que a conta pareou
ou num compartilhado e livre ([ADR 0043](0043-de-quem-e-a-tv.md)).

## Decisão

1. **O PC é um segundo caminho, com pareamento próprio.** Ele pede o próprio aceite à TV. O segredo do celular não sai
   do celular. Se um dia uma família exigir que um segredo viaje, ele vai selado para aquele PC, a API nunca o lê, e isso
   pede outro ADR ([ADR 0059](0059-aspirador-pelo-agente.md) descreve essa entrega).
2. **Quem responde se alcança a TV é o PC.** A web pergunta a um PC ligado quais TVs ele vê. Rede pública igual não prova
   nada. Se nenhum a vê, a tela diz que é preciso um PC ligado na mesma rede da TV e não promete mais que isso.
3. **Quem pode.** Valem as regras de hoje: a conta conecta pelos PCs que pareou ou por um compartilhado e livre. Quem
   recebeu a TV compartilhada a usa pelo caminho que existir; não muda a TV de um PC alheio. Um PC controla uma TV por
   vez, e trocar a dele pede confirmação.
4. **O que a TV pede de novo:**

   | Família | O que a pessoa faz na TV |
   | --- | --- |
   | Samsung | escolhe "Permitir" uma vez; o PC guarda o token dele |
   | Android TV | digita na tela do UniOver o código que a TV mostra; o PC tem certificado próprio |
   | ADB (extra da Android TV) | aceita a depuração para a chave daquele PC |
   | Roku | nada |

5. **A pessoa diz qual é a TV.** Nem o nome nem a família juntam duas TVs.
6. **Um só aparelho liga a TV.** No app, o celular que pareou a TV vai primeiro. O PC só entra quando o app afirma que
   nada foi enviado. Com o pedido de ligar ainda aberto ou incerto, o PC fica de fora.
7. **Negociação.** Nada novo no contrato nesta fatia. Um agente sem `tv.discovery.v1` ou `tv.select.v1` recebe a resposta
   `unsupported` de hoje, e a tela o diz.

## Etapas

- **1. Conectar pela página da TV (esta fatia, conferida com Samsung).** A página da TV sem PC oferece "Conectar por um
  PC", que abre o passo a passo que já existe. A TV conectada entra na lista como a TV do PC, e o registro do celular
  continua como está. São dois registros da mesma TV.
- **2. Um registro só.** Juntar os dois com `sameAs` hoje apaga o registro sem PC, e o celular ligado a ele esquece a TV
  no próximo contato com o servidor. Antes de a tela oferecer a junção, a API precisa dizer para qual TV o registro foi,
  e o app precisa seguir essa resposta sem perder o pareamento.
- **3. Ir direto ao PC.** Com um registro só, a página abre o controle pelo PC que já está pareado, sem passar pelo aviso,
  e pergunta sozinha a todos os PCs ligados da conta.
- **4. Android TV, ADB e Roku** conferidos em aparelho de verdade.

## Consequências

- Na web, quem tem um PC ligado na rede da TV passa a controlá-la depois de um aceite. O app não muda.
- Até a etapa 2, a TV aparece duas vezes na lista da conta que usa os dois caminhos.
- A TV pode mostrar dois controles autorizados, o celular e o PC. Tirar um não tira o outro.

## Alternativas consideradas

- **Mandar o segredo do celular ao PC:** a TV veria um aparelho só, e a chave sairia do lugar onde nasceu.
- **Juntar as TVs sozinho, por nome ou família:** duas TVs iguais na mesma casa seriam trocadas.
- **Juntar já nesta fatia com `sameAs`:** o celular perderia o pareamento, contra a regra de o app bastar sozinho.
- **Escolher o PC pelo endereço público:** PC e TV podem sair pela mesma internet e estar em redes separadas.
