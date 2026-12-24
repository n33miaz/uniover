# 0048. O celular pode guardar o desligamento agendado da TV

- **Status:** Proposto
- **Data:** 24/12/2026

## Contexto

O agendamento da folha de desligar é guardado pelo servidor e cumprido pelo agente no computador. Com o ADR 0047 o app
controla a TV sem computador, e o agendamento precisa valer também ali. O site não pode cumpri-lo: na hora, a página
costuma estar fechada. Quem cumpre tem de estar ligado e na rede da TV.

## Decisão

1. **Um só guarda por TV.** Com o agente da TV online, o servidor e o agente, como antes. Sem computador, ou com o agente
   offline, o celular, se alcança a TV. A folha diz quem desliga. Ao mudar de lado, o agendamento sai do antigo antes de
   entrar no novo; sem essa confirmação o novo não é criado.
2. **Alarme do sistema.** O plugin `UniOverSchedule` usa `setAlarmClock`: é o alarme para o qual o Android sai do repouso
   antes da hora, e com isso a rede volta. A permissão é `USE_EXACT_ALARM` (no Android 12, `SCHEDULE_EXACT_ALARM`), que
   serve porque o app é instalado fora da loja.
3. **Sem página.** O alarme inicia um serviço em primeiro plano do tipo `connectedDevice`, que abre a sessão pelas mesmas
   famílias do controle, lê se a TV está ligada e aperta o botão no máximo uma vez.
4. **Antes de enviar, anota.** O que está prestes a sair fica gravado. Se o processo terminar ali, o resultado é incerto
   e nada se repete. A TV fora de alcance é tentada por até 2 minutos, só enquanto nada saiu.
5. **Nunca atrasado.** Mais de 10 minutos depois da hora, ou com o celular desligado nela, o resultado é "perdido".
6. **Fim do descanso do treino.** O plugin `UniOverRest` reaproveita o alarme e as notificações para um lembrete por vez, no
   máximo 30 minutos à frente, com vibração e sem som, só com o app fora da tela. Usa `setExactAndAllowWhileIdle`: não
   precisa de rede e não aparece como o próximo alarme do celular. Depois de reiniciar, ou com mais de 60 s de atraso, não há aviso.

## Consequências

- O limite é honesto e aparece na tela: o celular precisa estar ligado e na rede da TV. Depois de reiniciar, ele também
  precisa ter sido desbloqueado uma vez, porque antes disso o Android não abre os dados do app.
- Só este celular vê o agendamento que guarda. Outro aparelho da conta pode criar um no servidor quando o computador
  voltar; os dois leem a TV antes de apertar, então o segundo a encontra desligada.
- Uma TV com computador só passa para o celular com o servidor respondendo, porque é ele que confirma não ter outro.
- O Android mostra o alarme como o próximo do celular. A notificação do resultado é opcional; sem ela, a folha o mostra.
- As TVs pareadas e as famílias passam a ser uma por processo, para a página e o alarme não se desfazerem.
- Publicar o app na Play Store exigiria rever a permissão de alarme.

## Alternativas consideradas

- **WorkManager ou alarme inexato:** o Android pode adiar por muito mais que os minutos que a pessoa escolheu.
- **`setExactAndAllowWhileIdle`:** toca em repouso, mas dá só cerca de 10 s de folga e no máximo um a cada 9 minutos.
- **Temporizador da própria TV:** cada família teria o seu jeito, e os protocolos que o app usa não têm um comando para isso.
- **Celular e servidor ao mesmo tempo:** cobriria mais falhas, mas o botão alterna, e dois envios podem religar a TV.
