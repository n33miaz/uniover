# 0064. O uso de um membro, para quem é a cabeça da família

- **Status:** Aceito (a leitura está na API; limites e minutos extras, itens 7 a 10, ainda não)
- **Data:** 01/01/2027

Altera os itens 2, 3, 4 e 8 do [ADR 0051](0051-administracao-de-pessoas-e-tempo-de-uso.md) e o item 9 do
[ADR 0058](0058-familia-e-convidados.md). O resto dos dois continua valendo.

## Contexto

Tempo de uso, limites e atividade só existem para o dono da instalação e para quem administra pessoas, e sempre sobre a conta inteira. A
cabeça da família, a conta que convida e compartilha, não vê nada do que um membro faz com as coisas que ela compartilhou. A tela nova da
Família mostra isso.

Dar a ela o que o 0051 dá a um administrador mostraria também o que o membro usa por conta própria e por outras famílias.

## Decisão

1. **Nenhum poder sobre a conta.** Tudo aqui vale para um par: uma família e um membro dela. Só a cabeça daquela família pergunta. Acaba
   quando o membro sai, é removido ou o acesso dele chega ao fim, e quando a família é apagada. Um membro pausado continua visível. Para
   qualquer outra conta, também a de quem administra pessoas, a resposta é a mesma de um membro que não existe: 404. Sem sessão, 401.
2. **O que conta.** O uso, pelo membro, de uma TV ou de um PC que é da cabeça e que ela compartilha com ele nesta família, desde que ele
   entrou (`JoinedAt`). O que é do próprio membro ou de outra família nunca aparece: nem linha, nem total, nem o sinal de que existe.
   - Quem é o dono da coisa vem do módulo, como em `IShareableThings`, e é o de agora.
   - O que é compartilhado com o membro vem das mesmas regras de quem recebe (`FamilyRules`), com uma diferença: a pausa não conta.
   - Quem sai e volta começa de novo, como já acontece com o tipo e o fim.
3. **A conta do tempo é uma só.** As fontes (`IUsageTimeSource`) ganham um filtro por coisas, e os minutos continuam saindo de
   `UsageClock`, no fuso do membro. Os totais por família não se somam: dois usos ao mesmo tempo contam em cada uma.
   - O filtro é pelo id da coisa, nunca pelo nome, que pode se repetir.
   - Na TV, ele vem depois de juntar a abertura e o fechamento de cada canal direto e de trocar um registro juntado pelo que ficou. Antes
     disso, mudaria a duração dos canais.
   - Um registro que não diz de qual coisa foi fica de fora.
   - De um uso que já estava em curso quando o membro entrou, só conta o que veio depois.
4. **A resposta tem menos campos que a do 0051.** Por módulo: se é medido, os minutos de hoje, de 7 e de 30 dias, e os dias. Mais o fuso, os
   aparelhos e a última atividade, só com as coisas da cabeça. Os limites da conta, quanto resta, se está aberto, os minutos extras e quantas
   vezes fechou ficam de fora: são da conta inteira, e o que resta diria quanto o membro usou em outro lugar.
5. **A atividade.** As linhas da trilha em que o membro agiu sobre uma coisa da cabeça, em páginas (50 por padrão, 200 no máximo), só dos
   módulos TV e PC, sem o endereço de rede nem o navegador, como no item 3 do 0051. O filtro entra na consulta de cada fonte, antes do limite
   da página: cortar depois daria páginas vazias, e elas já seriam um sinal. As linhas da conta (entradas, senha, outras famílias) não
   aparecem, e uma linha sem a coisa fica de fora. Também fica de fora o aviso do teto diário da trilha da TV (`tv.audit.limit`): ele
   conta as linhas da conta inteira, e diria que há uso em outro lugar.
6. **O membro sempre sabe.** `GET /me/usage` ganha uma lista de famílias: qual é, quem a tem e o que essa pessoa vê, com os mesmos números. Os
   dois lados saem da mesma leitura. A lista é um campo a mais, e a página já publicada o ignora.

### Limites e minutos extras: decididos aqui, em outra entrega

7. **Um limite por família, membro e módulo,** com os mesmos dias e horários do 0051. Ele fecha só o que veio por aquela família, onde se
   pergunta a `IFamilyAccess`. O que é do membro e o que vem de outra família continuam abertos.
8. **Os limites da conta continuam fechando tudo.** Com os dois, vale o mais rígido.
9. **Minutos extras** valem só no dia e são dados pela cabeça daquela família. Somam ao limite da família, nunca ao da conta.
10. **O que não passa pelo servidor não é fechado.** O celular que fala direto com a TV ([ADR 0047](0047-tv-pelo-proprio-celular.md)) fica fora
    do limite e da conta do tempo. A tela precisa dizer isso.

## Consequências

- Nenhuma tabela nova para a leitura: `tv.command_audit` guarda a TV, e `devices.pc_usage` e `devices.pairing_audit` guardam o computador.
- `UsageStretch` e `AuditRecord` só levam o nome do aparelho, ou nem isso. As portas do `SharedKernel` precisam receber os ids das coisas.
- Deixar de compartilhar uma coisa tira da tela o uso dela, também o passado. Compartilhar de novo o traz de volta.
- A troca de dono de uma coisa não tem data guardada. O que o membro fez com ela depois de entrar na família, e antes de ela ser da cabeça,
  passa a contar.
- A trilha não diz por qual caminho o acesso veio. Quem também usa a coisa por um link antigo do módulo tem os dois usos contados, desde que
  ela também seja compartilhada pela família.
- Num canal direto que leva o PC e a TV, o tempo da TV entra também no do PC, como no 0051. Se só o PC é compartilhado, esse tempo aparece nele.
- O painel mostra 30 dias. A trilha da TV dura 30, e o tempo do PC, 35.

## Alternativas consideradas

- **Dar à cabeça a marca de quem administra pessoas:** mostraria a conta inteira e daria poder sobre contas de fora da família.
- **Filtrar no Identity pelo nome do aparelho,** sem mudar as portas: duas TVs com o mesmo nome se misturariam, e a do membro apareceria.
- **Gravar a família em cada uso:** uma coluna em cada trilha e no caminho de cada tecla, e nada do que já foi gravado a teria.
- **Responder 403 a quem não é a cabeça:** diria que a pessoa está em alguma família.
- **Esconder a coisa que deixou de ser compartilhada só dali em diante:** exigiria guardar o histórico do que foi compartilhado.
