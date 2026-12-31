using System.Text.Json.Serialization;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>
/// <c>Capabilities</c>: as capacidades <c>pc.*</c> opcionais que o agente declarou (<c>pc.key.v2</c>, <c>pc.text.v2</c>, <c>pc.click.v2</c>...), para a tela
/// esconder o que o PC não entende. Vazio com agente antigo, sem PC ou sem conexão ainda.
/// <c>AgentId</c>: o PC em uso, o mesmo que os comandos alcançam; o app o compara com o da oferta do canal direto.
/// <c>Schedule</c>: o desligamento agendado que espera no PC, o mesmo para todos os celulares da pessoa.
/// </summary>
internal sealed record PcStatusResponse(
    bool Available,
    bool Online,
    IReadOnlyList<PcApp> Apps,
    IReadOnlyList<string> Capabilities,
    PcVolumeState? Volume = null,
    string? System = null,
    PcMouseSettings? Mouse = null,
    PcPowerNotice? Power = null,
    string? Name = null,
    IReadOnlyList<PcSummary>? Pcs = null,
    IReadOnlyList<PcNearbySummary>? Nearby = null,
    Guid? AgentId = null,
    PcPowerSchedule? Schedule = null,
    string? StartupProtector = null);

/// <summary>Um PC da pessoa, ou compartilhado com ela, para o seletor do cabeçalho: o nome que ela deu (ou o do computador) e qual deles atende este pedido. <c>AgentId</c> é o que o app manda em <c>pcId</c> para escolhê-lo. <c>Shared</c>: é de outra conta, a de <c>OwnerName</c>. <c>Scopes</c>: o que a pessoa pode nele (<c>control</c>, <c>screen</c>, <c>power</c>; no próprio, tudo). <c>Until</c>: o primeiro instante sem o acesso a um PC recebido da família; nulo sem fim.</summary>
internal sealed record PcSummary(Guid AgentId, string Name, bool Online, bool Current, bool Shared, string? OwnerName, string[] Scopes, DateTimeOffset? Until = null);

/// <summary>
/// Os ajustes do mouse do Windows do PC, só lidos pelo agente (capacidade <c>pc.mouse.v1</c>): <c>Acceleration</c> é o "aprimorar a precisão
/// do ponteiro" e <c>Speed</c> a velocidade, de 1 a 20. O Windows já os aplica ao movimento que o app manda; a tela os mostra e segue a
/// aceleração enquanto a pessoa não escolheu a do app.
/// </summary>
internal sealed record PcMouseSettings(bool Acceleration, int Speed);

/// <summary>
/// O que o Windows diz estar tocando (<c>pc.media.state.v1</c>): <c>Status</c> é <c>playing</c>, <c>paused</c>, <c>stopped</c> ou <c>none</c>. O
/// título e o artista são conteúdo da pessoa: só passam por aqui em memória e nunca são registrados.
/// </summary>
internal sealed record PcNowPlaying(string Status, string Title, string Artist, string App, DateTimeOffset At);

/// <summary>O texto da área de transferência do PC, devolvido uma vez a quem pediu a leitura.</summary>
internal sealed record PcClipboardText(string Text);

/// <summary>O texto que o app quer pôr na área de transferência do PC (1 a 5000 caracteres, sem caracteres de controle além de tabulação e quebra de linha).</summary>
internal sealed record PcClipboardWriteRequest(string? Text);

/// <summary>O volume de agora do PC, como o agente avisou (<c>pc.volume.state.v1</c>): nível de 0 a 100 e mudo.</summary>
internal sealed record PcVolumeState(int Level, bool Muted);

/// <summary>
/// <c>Seq</c> é opcional: o app numera os pedidos de entrada pela nuvem (movimento, clique, tecla, texto e mídia) em ordem
/// crescente, com um contador só; nos pedidos de clique, tecla, texto e mídia, <c>Epoch</c> (16 hexadecimais sorteados quando a
/// página abre) diz de qual página vem o número (uma página reaberta recomeça a contagem). A API o valida e o repassa apenas a um agente que declarou <c>pc.rtc.v1</c> (o canal
/// direto o usa para separar o que a nuvem entrega tarde, depois da troca de caminho, do que é novo): o esquema desses
/// comandos num agente anterior é fechado e recusaria a mensagem inteira (o touchpad ficaria morto até ele atualizar).
/// </summary>
internal sealed record PcPointerRequest(int? Dx, int? Dy, int? ScrollX, int? ScrollY, int? Seq = null);

/// <summary>
/// <c>Modifiers</c> (Ctrl+clique) e <c>GapMs</c> (o intervalo desde o toque anterior, para o duplo clique) só existem na
/// <c>pc.click.v2</c>, e só valem para <c>CLICK</c> e <c>DOUBLE</c>: segurar o botão (<c>DOWN</c>/<c>UP</c>) nunca leva modificador.
/// </summary>
internal sealed record PcClickRequest(
    string? Button,
    string? Action,
    int? Seq = null,
    string? Epoch = null,
    string[]? Modifiers = null,
    [property: JsonNumberHandling(JsonNumberHandling.Strict)] int? GapMs = null);

/// <summary>
/// <c>Repeat</c> (1 a 50) aperta a tecla várias vezes num pedido só; <c>Action</c> (<c>PRESS</c>, padrão, <c>DOWN</c>, <c>UP</c>)
/// segura e solta um modificador entre toques. Os dois só existem na <c>pc.key.v2</c>.
/// </summary>
/// <remarks>
/// <c>Repeat</c> só é número JSON (nada de texto como "5"): a rota não herda a leitura frouxa de números do resto. <c>Target</c> (na tecla
/// e no texto) é o programa que precisa estar na frente (<c>browser</c>, <c>spotify</c>, <c>vlc</c>): o agente não aperta nada se não estiver.
/// </remarks>
internal sealed record PcKeyRequest(
    string? Key,
    string[]? Modifiers,
    [property: JsonNumberHandling(JsonNumberHandling.Strict)] int? Repeat = null,
    string? Action = null,
    int? Seq = null,
    string? Epoch = null,
    string? Target = null);

/// <summary>Soltar um modificador que o app segurou (<c>CTRL</c>, <c>ALT</c>, <c>SHIFT</c> ou <c>WIN</c>).</summary>
internal sealed record PcKeyReleaseRequest(string? Key, int? Seq = null, string? Epoch = null);

/// <summary>
/// <c>Erase</c> (Backspaces) e <c>Key</c> (<c>ENTER</c> ou <c>TAB</c> no fim) só existem na <c>pc.text.v2</c>: o agente apaga, digita e
/// aperta a tecla, nesta ordem, num toque só. <c>Text</c> pode faltar quando um dos outros dois vem.
/// </summary>
internal sealed record PcTextRequest(
    string? Text,
    int? Seq = null,
    string? Epoch = null,
    [property: JsonNumberHandling(JsonNumberHandling.Strict)] int? Erase = null,
    string? Key = null,
    string? Target = null);

internal sealed record PcMediaRequest(string? Action, int? Steps, int? Seq = null, string? Epoch = null);

/// <summary>
/// O zoom da pinça (<c>pc.pointer.zoom.v1</c>): <c>Steps</c> cliques de roda com o Ctrl apertado, de -12 a 12 e nunca zero (positivo aproxima).
/// <c>Steps</c> e <c>Seq</c> só são número JSON (nada de texto como "2").
/// </summary>
internal sealed record PcZoomRequest(
    [property: JsonNumberHandling(JsonNumberHandling.Strict)] int? Steps,
    [property: JsonNumberHandling(JsonNumberHandling.Strict)] int? Seq = null,
    string? Epoch = null);

/// <summary>
/// O volume absoluto (<c>pc.volume.v1</c>): <c>Level</c> (0 a 100) e/ou <c>Muted</c> (liga ou desliga o mudo, sem alternar); pelo menos um dos dois.
/// <c>Level</c> e <c>Seq</c> só são número JSON.
/// </summary>
internal sealed record PcVolumeRequest(
    [property: JsonNumberHandling(JsonNumberHandling.Strict)] int? Level,
    bool? Muted,
    [property: JsonNumberHandling(JsonNumberHandling.Strict)] int? Seq = null,
    string? Epoch = null);

/// <summary>
/// <c>CountdownId</c> (só com <c>CANCEL_SHUTDOWN</c>): a contagem que a tela mostra, devolvida quando ela foi agendada. Com ele só essa contagem
/// é cancelada; sem ele, a que estiver em andamento.
/// <c>ForcedCloseWarned</c> (só lido em <c>SHUTDOWN</c> e <c>RESTART</c>): se a folha avisou que os programas podem fechar à força. Com
/// <c>false</c>, um agente que pode forçar não recebe o pedido; sem o campo (um cliente anterior), o pedido segue como antes.
/// <c>DelaySeconds</c> (só com <c>SHUTDOWN</c>, de 60 a 86400, número JSON): agenda o desligamento para daqui a tantos segundos; troca o
/// agendamento que estiver esperando.
/// </summary>
internal sealed record PcPowerRequest(
    string? Action,
    bool? Confirm,
    Guid? CountdownId = null,
    bool? ForcedCloseWarned = null,
    [property: JsonNumberHandling(JsonNumberHandling.Strict)] int? DelaySeconds = null);

/// <summary>
/// Desligar ou reiniciar aceito pelo agente: <c>CountdownId</c> identifica a contagem (para cancelá-la e reconhecer o desfecho dela) e
/// <c>At</c>, só num desligamento agendado, a hora marcada.
/// </summary>
internal sealed record PcPowerScheduled(Guid CountdownId, DateTimeOffset? At = null);
