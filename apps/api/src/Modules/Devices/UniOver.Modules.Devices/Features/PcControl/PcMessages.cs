using System.Collections.Frozen;
using System.Text.Json;
using System.Text.Json.Nodes;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>
/// Monta as mensagens do controle do PC a partir dos tipos gerados do contrato: o botão, a tecla, a ação e o favorito
/// nunca vêm de texto livre. Os conversores gerados são internos do protocolo, então o corpo sai da serialização
/// pública da mensagem inteira (só o <c>body</c> é aproveitado; o envelope é montado e validado pelo gateway).
/// </summary>
internal static partial class PcMessages
{
    /// <summary>A confirmação de que o desfecho <paramref name="outcome"/> da contagem está resolvido na API (gravado agora ou antes).</summary>
    public static OutboundMessage PowerOutcomeAck(Guid countdownId, string outcome) =>
        Live(AgentMessageTypes.PcPowerOutcomeAckV1, JsonSerializer.SerializeToElement(new JsonObject
        {
            ["countdownId"] = countdownId.ToString(),
            ["outcome"] = outcome,
        }));

    /// <summary>O cancelamento com o identificador da contagem que o app mostra. Só para um agente que declarou <see cref="PowerCancelCapability"/>.</summary>
    public static OutboundMessage WithCountdown(OutboundMessage message, Guid countdownId)
    {
        ArgumentNullException.ThrowIfNull(message);
        var body = JsonNode.Parse(message.Body.GetRawText())!.AsObject();
        body["countdownId"] = countdownId.ToString();
        return message with { Body = JsonSerializer.SerializeToElement(body) };
    }

    /// <summary>O desligamento agendado para daqui a <paramref name="delaySeconds"/>. Só para um agente que declarou <see cref="PowerScheduleCapability"/>.</summary>
    public static OutboundMessage ScheduledShutdown(int delaySeconds) =>
        Live(AgentMessageTypes.PcPowerV1, JsonSerializer.SerializeToElement(new JsonObject
        {
            ["action"] = "SHUTDOWN",
            ["delaySeconds"] = delaySeconds,
        }));

    /// <summary>Os programas que o agente sabe reconhecer na frente (o <c>target</c> do contrato).</summary>
    public static FrozenSet<string> Targets { get; } = new[] { "browser", "spotify", "vlc" }.ToFrozenSet(StringComparer.Ordinal);

    /// <summary>A mesma mensagem com o <c>target</c> no corpo. Só para um agente que declarou <see cref="TargetCapability"/>.</summary>
    public static OutboundMessage WithTarget(OutboundMessage message, string target)
    {
        ArgumentNullException.ThrowIfNull(message);
        var body = JsonNode.Parse(message.Body.GetRawText())!.AsObject();
        body["target"] = target;
        return message with { Body = JsonSerializer.SerializeToElement(body) };
    }

    /// <summary>The commands that carry the <c>owner</c> mark: what moves the mouse or presses a key, and nothing else.</summary>
    private static readonly FrozenSet<string> _ownerTypes = new[]
    {
        AgentMessageTypes.PcPointerV1, AgentMessageTypes.PcPointerZoomV1, AgentMessageTypes.PcClickV1, AgentMessageTypes.PcClickV2,
        AgentMessageTypes.PcKeyV1, AgentMessageTypes.PcKeyV2, AgentMessageTypes.PcTextV1, AgentMessageTypes.PcTextV2, AgentMessageTypes.PcTextV3,
        AgentMessageTypes.PcRtcOfferV1,
    }.ToFrozenSet(StringComparer.Ordinal);

    /// <summary>
    /// The same message with the <c>owner</c> mark, when the account that sends it paired this PC and the agent declared
    /// <see cref="OwnerCapability"/> in the session of now. In any other case it goes as it came, which the agent reads as "not the owner".
    /// </summary>
    public static OutboundMessage WithOwner(OutboundMessage message, bool isOwner, DateTimeOffset? helloAt, IReadOnlyList<string> capabilities)
    {
        ArgumentNullException.ThrowIfNull(message);
        ArgumentNullException.ThrowIfNull(capabilities);
        return isOwner && helloAt is not null && _ownerTypes.Contains(message.Type) && capabilities.Contains(OwnerCapability, StringComparer.Ordinal)
            ? Marked(message)
            : message;
    }

    /// <summary>The release of what <paramref name="press"/> holds down, with the mark that the press had.</summary>
    public static OutboundMessage WithOwnerOf(OutboundMessage release, OutboundMessage press)
    {
        ArgumentNullException.ThrowIfNull(release);
        ArgumentNullException.ThrowIfNull(press);
        return press.Body.TryGetProperty("owner", out _) ? Marked(release) : release;
    }

    private static OutboundMessage Marked(OutboundMessage message)
    {
        var body = JsonNode.Parse(message.Body.GetRawText())!.AsObject();
        body["owner"] = true;
        return message with { Body = JsonSerializer.SerializeToElement(body) };
    }

    /// <summary>
    /// A mensagem com o código da operação e o aparelho de origem, só para o que o agente declarou: o envelope dele é fechado, e um campo a
    /// mais mataria o comando. O movimento do mouse (<paramref name="withOperation"/> falso) nunca leva operação: é alta taxa. Antes do
    /// <c>hello</c> (servidor recém-trocado) não se sabe o que ele declarou: o gateway decide na saída.
    /// </summary>
    public static OutboundMessage WithOrigin(
        OutboundMessage message, IReadOnlyList<string> capabilities, PcOrigin? origin, bool withOperation,
        string operationCapability = OperationCapability)
    {
        ArgumentNullException.ThrowIfNull(message);
        ArgumentNullException.ThrowIfNull(capabilities);
        if (origin is null)
        {
            return message;
        }

        var isUnknown = capabilities.Count == 0;
        var operation = withOperation && (isUnknown || capabilities.Contains(operationCapability, StringComparer.Ordinal)) ? origin.OperationId : null;
        var device = origin.DeviceId is not null && capabilities.Contains(DeviceCapability, StringComparer.Ordinal);
        return message with
        {
            OperationId = operation,
            OperationCapability = operation is not null && isUnknown ? operationCapability : null,
            DeviceId = device ? origin.DeviceId : null,
            DeviceName = device ? origin.DeviceName : null,
        };
    }

    public static FrozenDictionary<string, PcClickV1BodyButton> Buttons { get; } = Enum.GetValues<PcClickV1BodyButton>()
        .ToFrozenDictionary(WireName, button => button, StringComparer.Ordinal);

    public static FrozenDictionary<string, PcClickV1BodyAction> ClickActions { get; } = Enum.GetValues<PcClickV1BodyAction>()
        .ToFrozenDictionary(WireName, action => action, StringComparer.Ordinal);

    public static FrozenDictionary<string, PcClickV2BodyModifiersItem> ClickModifiers { get; } = Enum.GetValues<PcClickV2BodyModifiersItem>()
        .ToFrozenDictionary(WireName, modifier => modifier, StringComparer.Ordinal);

    public static FrozenDictionary<string, PcMediaV1BodyAction> MediaActions { get; } = Enum.GetValues<PcMediaV1BodyAction>()
        .ToFrozenDictionary(WireName, action => action, StringComparer.Ordinal);

    public static FrozenDictionary<string, PcPowerV1BodyAction> PowerActions { get; } = Enum.GetValues<PcPowerV1BodyAction>()
        .ToFrozenDictionary(WireName, action => action, StringComparer.Ordinal);

    /// <summary>Todas as ações de energia do pedido HTTP (as quatro da v1 e as quatro da v2), pelo nome que vai no fio.</summary>
    public static FrozenDictionary<string, PcPowerV2BodyAction> PowerV2Actions { get; } = Enum.GetValues<PcPowerV2BodyAction>()
        .ToFrozenDictionary(WireName, action => action, StringComparer.Ordinal);

    /// <summary>
    /// As ações que perdem trabalho aberto ou derrubam a conexão com o PC: só saem com a confirmação explícita do pedido. Bloquear, cancelar o
    /// desligamento e apagar o monitor (qualquer toque no mouse o acende) valem na hora.
    /// </summary>
    public static FrozenSet<string> ConfirmedPowerActions { get; } =
        new[] { "SLEEP", "SHUTDOWN", "RESTART", "LOGOFF", "HIBERNATE" }.ToFrozenSet(StringComparer.Ordinal);

    /// <summary>
    /// A mesma mensagem com o <c>seq</c> do pedido (o contador comum dos de entrada pela nuvem) e a <c>epoch</c> da página no corpo. Só para um agente
    /// que declarou <see cref="RtcCapability"/>: o esquema dos comandos de entrada de um agente anterior é fechado.
    /// </summary>
    public static OutboundMessage WithSeq(OutboundMessage message, int? seq, string? epoch = null)
    {
        ArgumentNullException.ThrowIfNull(message);
        var body = JsonNode.Parse(message.Body.GetRawText())!.AsObject();
        if (seq is { } number)
        {
            body["seq"] = number;
        }

        if (epoch is not null)
        {
            body["epoch"] = epoch;
        }

        return message with { Body = JsonSerializer.SerializeToElement(body) };
    }

    public static OutboundMessage Pointer(int dx, int dy, int scrollX, int scrollY) =>
        Live(AgentMessageTypes.PcPointerV1, BodyOf(new PcPointerV1Message
        {
            Body = new PcPointerV1Body
            {
                Dx = dx,
                Dy = dy,
                ScrollX = scrollX == 0 ? null : scrollX,
                ScrollY = scrollY == 0 ? null : scrollY,
            },
        }.ToJson()));

    public static OutboundMessage Click(PcClickV1BodyButton button, PcClickV1BodyAction action) =>
        Live(AgentMessageTypes.PcClickV1, BodyOf(new PcClickV1Message
        {
            Body = new PcClickV1Body { Button = button, Action = action },
        }.ToJson()));

    /// <summary>
    /// A v1 serve todo clique que ela sabe exprimir (sem modificador e sem intervalo): o agente anterior à v2 segue servido.
    /// Só modificador ou intervalo precisam da v2 (e da capacidade <see cref="ClickV2Capability"/>).
    /// </summary>
    public static bool ClickFitsV1(PcClickRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        return (request.Modifiers ?? []).Length == 0 && (request.GapMs ?? 0) == 0;
    }

    /// <summary>Monta a mensagem do clique (v1 quando cabe, v2 quando não) de um pedido já validado.</summary>
    public static OutboundMessage ClickFor(PcClickRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        var action = request.Action is null ? PcClickV1BodyAction.Click : ClickActions[request.Action];
        if (ClickFitsV1(request))
        {
            return Click(Buttons[request.Button!], action);
        }

        var modifiers = (request.Modifiers ?? []).Select(m => ClickModifiers[m]).ToList();
        return Live(AgentMessageTypes.PcClickV2, BodyOf(new PcClickV2Message
        {
            Body = new PcClickV2Body
            {
                Button = Enum.Parse<PcClickV2BodyButton>(Buttons[request.Button!].ToString()),
                // CLICK é o padrão do contrato: só vai o que muda.
                Action = action == PcClickV1BodyAction.Double ? PcClickV2BodyAction.Double : null,
                Modifiers = modifiers.Count == 0 ? null : [.. modifiers],
                GapMs = request.GapMs is > 0 ? request.GapMs : null,
            },
        }.ToJson()));
    }

    public static OutboundMessage Media(PcMediaV1BodyAction action, int steps) =>
        Live(AgentMessageTypes.PcMediaV1, BodyOf(new PcMediaV1Message
        {
            Body = new PcMediaV1Body { Action = action, Steps = steps == 1 ? null : steps },
        }.ToJson()));

    /// <summary>O zoom da pinça: `steps` cliques de roda com o Ctrl apertado (positivo aproxima), de um pedido já validado.</summary>
    public static OutboundMessage Zoom(int steps) =>
        Live(AgentMessageTypes.PcPointerZoomV1, BodyOf(new PcPointerZoomV1Message
        {
            Body = new PcPointerZoomV1Body { Steps = steps },
        }.ToJson()));

    /// <summary>O volume absoluto de um pedido já validado: só vai ao agente o que o pedido traz (`level` e/ou `muted`).</summary>
    public static OutboundMessage Volume(int? level, bool? muted) =>
        Live(AgentMessageTypes.PcVolumeV1, BodyOf(new PcVolumeV1Message
        {
            Body = new PcVolumeV1Body { Level = level, Muted = muted },
        }.ToJson()));

    public static OutboundMessage Power(PcPowerV1BodyAction action) =>
        Live(AgentMessageTypes.PcPowerV1, BodyOf(new PcPowerV1Message { Body = new PcPowerV1Body { Action = action } }.ToJson()));

    /// <summary>As ações de energia da v2: só vão a um agente que declarou <see cref="PowerV2Capability"/>.</summary>
    public static OutboundMessage PowerV2(PcPowerV2BodyAction action) =>
        Live(AgentMessageTypes.PcPowerV2, BodyOf(new PcPowerV2Message { Body = new PcPowerV2Body { Action = action } }.ToJson()));

    /// <summary>A pergunta do "Tocando agora": só leitura, sem corpo.</summary>
    public static OutboundMessage MediaQuery() =>
        Live(AgentMessageTypes.PcMediaQueryV1, BodyOf(new PcMediaQueryV1Message { Body = new PcMediaQueryV1Body() }.ToJson()));

    /// <summary>A leitura do texto da área de transferência do PC: sem corpo.</summary>
    public static OutboundMessage ClipboardQuery() =>
        Live(AgentMessageTypes.PcClipboardQueryV1, BodyOf(new PcClipboardQueryV1Message { Body = new PcClipboardQueryV1Body() }.ToJson()));

    /// <summary>A troca do texto da área de transferência do PC, de um pedido já validado. O texto nunca vai para o registro.</summary>
    public static OutboundMessage ClipboardSet(string text) =>
        Live(AgentMessageTypes.PcClipboardSetV1, BodyOf(new PcClipboardSetV1Message { Body = new PcClipboardSetV1Body { Text = text } }.ToJson()));

    public static OutboundMessage AppLaunch(string appId) =>
        Live(AgentMessageTypes.PcAppLaunchV1, BodyOf(new PcAppLaunchV1Message { Body = new PcAppLaunchV1Body { AppId = appId } }.ToJson()));

    /// <summary>A oferta do canal direto, com o token de uso único que a primeira mensagem do canal precisa apresentar.</summary>
    public static OutboundMessage RtcOffer(
        Guid sessionId,
        string sdp,
        string token,
        int tokenTtlSeconds,
        int maxLifetimeSeconds,
        IReadOnlyList<string>? scopes = null,
        string? ticket = null,
        Guid? parentSessionId = null) =>
        Live(AgentMessageTypes.PcRtcOfferV1, BodyOf(new PcRtcOfferV1Message
        {
            Body = new PcRtcOfferV1Body
            {
                SessionId = sessionId,
                Sdp = sdp,
                Token = token,
                TokenTtlSeconds = tokenTtlSeconds,
                MaxLifetimeSeconds = maxLifetimeSeconds,
                Scopes = scopes?.Select(name => name switch
                {
                    PcRtcScopeNames.Tv => PcRtcOfferV1BodyScopesItem.Tv,
                    PcRtcScopeNames.Screen => PcRtcOfferV1BodyScopesItem.Screen,
                    PcRtcScopeNames.Files => PcRtcOfferV1BodyScopesItem.Files,
                    _ => PcRtcOfferV1BodyScopesItem.Pc,
                }).ToArray(),
                ParentSessionId = parentSessionId,
                Ticket = ticket,
            },
        }.ToJson()));

    public static OutboundMessage RtcCandidate(Guid sessionId, string candidate, string? sdpMid, long? sdpMLineIndex) =>
        Live(AgentMessageTypes.PcRtcCandidateV1, BodyOf(new PcRtcCandidateV1Message
        {
            Body = new PcRtcCandidateV1Body { SessionId = sessionId, Candidate = candidate, SdpMid = sdpMid, SdpMLineIndex = sdpMLineIndex },
        }.ToJson()));

    public static OutboundMessage RtcClose(Guid sessionId, PcRtcCloseV1BodyReason reason) =>
        Live(AgentMessageTypes.PcRtcCloseV1, BodyOf(new PcRtcCloseV1Message
        {
            Body = new PcRtcCloseV1Body { SessionId = sessionId, Reason = reason },
        }.ToJson()));

    /// <summary>A tela aberta segue por mais <paramref name="maxLifetimeSeconds"/>, contados do envio, sem oferta nova.</summary>
    public static OutboundMessage RtcExtend(Guid sessionId, Guid parentSessionId, int maxLifetimeSeconds) =>
        Live(AgentMessageTypes.PcRtcExtendV1, BodyOf(new PcRtcExtendV1Message
        {
            Body = new PcRtcExtendV1Body
            {
                SessionId = sessionId,
                ParentSessionId = parentSessionId,
                MaxLifetimeSeconds = maxLifetimeSeconds,
            },
        }.ToJson()));

    /// <summary>A resposta a <c>pc.rtc.reconcile.v1</c>: a sessão foi reconhecida e conferida, e o canal segue aberto.</summary>
    public static OutboundMessage RtcReconciled(Guid sessionId) =>
        Live(AgentMessageTypes.PcRtcReconciledV1, BodyOf(new PcRtcReconciledV1Message
        {
            Body = new PcRtcReconciledV1Body { SessionIds = [sessionId] },
        }.ToJson()));

    /// <summary>
    /// Todo comando do PC é ao vivo: sem sessão viva agora, falha na hora em vez de esperar a reconexão do agente (ver
    /// <see cref="AgentDelivery.Immediate"/>).
    /// </summary>
    private static OutboundMessage Live(string type, JsonElement body) => new(type, body, AgentDelivery.Immediate);

    private static string WireName(PcClickV1BodyButton button) =>
        BodyOf(new PcClickV1Message { Body = new PcClickV1Body { Button = button } }.ToJson()).GetProperty("button").GetString()!;

    private static string WireName(PcClickV1BodyAction action) =>
        BodyOf(new PcClickV1Message { Body = new PcClickV1Body { Button = PcClickV1BodyButton.Left, Action = action } }.ToJson())
            .GetProperty("action").GetString()!;

    private static string WireName(PcClickV2BodyModifiersItem modifier) =>
        BodyOf(new PcClickV2Message { Body = new PcClickV2Body { Button = PcClickV2BodyButton.Left, Modifiers = [modifier] } }.ToJson())
            .GetProperty("modifiers")[0].GetString()!;

    private static string WireName(PcMediaV1BodyAction action) =>
        BodyOf(new PcMediaV1Message { Body = new PcMediaV1Body { Action = action } }.ToJson()).GetProperty("action").GetString()!;

    private static string WireName(PcPowerV2BodyAction action) =>
        BodyOf(new PcPowerV2Message { Body = new PcPowerV2Body { Action = action } }.ToJson()).GetProperty("action").GetString()!;

    private static string WireName(PcPowerV1BodyAction action) =>
        BodyOf(new PcPowerV1Message { Body = new PcPowerV1Body { Action = action } }.ToJson()).GetProperty("action").GetString()!;

    private static JsonElement BodyOf(string messageJson)
    {
        using var document = JsonDocument.Parse(messageJson);
        return document.RootElement.GetProperty("body").Clone();
    }
}
