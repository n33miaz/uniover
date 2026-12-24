# 0040. Trabalhador de mídia no PC do dono

- **Status:** Aceito (núcleo e armazenamento implementados na `develop`; ligação da fila ao agente, download e transcrição ainda pendentes)
- **Data:** 20/12/2026

## Contexto

O player e a transcrição dos vídeos da caixa de entrada precisam do arquivo e do texto. Sem serviço pago e sem entrar no
Instagram. O PC do dono já roda o agente, que abre uma conexão para fora e não escuta porta nenhuma.

## Decisão

- O agente ganha um trabalhador de mídia com uma fila local (`core/media_queue.py`). O núcleo só decide; o download, o
  Whisper e o disco ficam em adaptadores.
- **Download:** só itens `transcribe` e `keep` (configurável), um por vez, com intervalo mínimo (padrão 30 s) contado do início e do fim do anterior, sem login
  e sem cookie. Item que exige entrar fica como falha e não é repetido sozinho.
- **Transcrição:** só itens `transcribe` já baixados, um processo por vez, na janela noturna (padrão 01:00 a 06:00,
  configurável, pode atravessar a meia-noite). Usa a GPU quando há e um modelo pequeno na CPU quando não há.
- **Arquivos:** `%LOCALAPPDATA%\UniOver\midia\videos\<código>.mp4`, `<código>.jpg` e `transcricoes\<código>.json` com
  `language`, `model` e `segments` (`{s, e, t}`). O código só vale se for um nome simples (`[A-Za-z0-9_-]{1,64}`) e não for nome de dispositivo do Windows (`CON`, `NUL`, `COM1`...). Sem `LOCALAPPDATA`, o agente não grava mídia.
- **Teto de disco:** padrão 10 GB. Sem orçamento, não baixa; acima do teto, apaga do mais antigo ao mais novo. Nunca apaga o
  item em andamento nem o baixado que espera a transcrição (`MediaQueue.protected`). Item apagado não volta a ser baixado,
  senão o teto apagaria e baixaria em ciclo; só volta quem ainda espera a transcrição e perdeu o arquivo por fora.
- **Uma vaga:** `MediaQueue.begin` recusa um segundo item enquanto há um em andamento.
- **Entrega ao site sem porta de entrada:** o site pede pelo canal de comandos que o agente já mantém. O agente responde
  com pedaços de até 1 MiB (`MediaStore.read_chunk`: deslocamento, tamanho e marca de último), pela mesma conexão de
  saída. O site monta o arquivo para o player; a transcrição vai inteira, é pequena. O canal já é o da conta que pareou o agente; além disso, só sai arquivo de código que está na caixa de entrada e fora da lixeira (`MediaQueue.deliverable`).

## Consequências

- Com o PC desligado, o vídeo e o texto não chegam; a caixa de entrada mostra o estado e tenta de novo depois.
- A transcrição noturna só avança com o PC ligado na janela.
- Os parâmetros (decisões baixadas, janela, intervalo, teto) são configuração com padrão, não constantes.
- Falta ligar a fila ao canal de comandos, ao `yt-dlp` e ao Whisper; este passo traz o núcleo e o armazenamento.

## Alternativas consideradas

- **Túnel ou porta aberta no PC:** expõe o PC e pede configuração de rede.
- **Subir o arquivo para um armazenamento na nuvem:** custa dinheiro e guarda vídeo de terceiros fora do PC.
- **Transcrever na hora do download:** disputa CPU e GPU com o uso normal do PC.
