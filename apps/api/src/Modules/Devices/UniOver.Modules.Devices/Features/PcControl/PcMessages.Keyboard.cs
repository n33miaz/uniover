using System.Collections.Frozen;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>As mensagens do teclado: a tecla e o texto, com os nomes aceitos no fio.</summary>
internal static partial class PcMessages
{
    /// <summary>As teclas que a <c>pc.text.v2</c> aperta depois de digitar.</summary>
    public static FrozenDictionary<string, PcTextV2BodyKey> TextKeys { get; } = Enum.GetValues<PcTextV2BodyKey>()
        .ToFrozenDictionary(WireName, key => key, StringComparer.Ordinal);

    /// <summary>As mesmas teclas, no tipo da <c>pc.text.v3</c>.</summary>
    private static FrozenDictionary<string, PcTextV3BodyKey> TextV3Keys { get; } = Enum.GetValues<PcTextV3BodyKey>()
        .ToFrozenDictionary(WireName, key => key, StringComparer.Ordinal);

    public static FrozenDictionary<string, PcKeyV1BodyKey> Keys { get; } = Enum.GetValues<PcKeyV1BodyKey>()
        .ToFrozenDictionary(WireName, key => key, StringComparer.Ordinal);

    public static FrozenDictionary<string, PcKeyV1BodyModifiersItem> Modifiers { get; } = Enum.GetValues<PcKeyV1BodyModifiersItem>()
        .ToFrozenDictionary(WireName, modifier => modifier, StringComparer.Ordinal);

    public static FrozenDictionary<string, PcKeyV2BodyKey> KeysV2 { get; } = Enum.GetValues<PcKeyV2BodyKey>()
        .ToFrozenDictionary(WireName, key => key, StringComparer.Ordinal);

    public static FrozenDictionary<string, PcKeyV2BodyModifiersItem> ModifiersV2 { get; } = Enum.GetValues<PcKeyV2BodyModifiersItem>()
        .ToFrozenDictionary(WireName, modifier => modifier, StringComparer.Ordinal);

    public static FrozenDictionary<string, PcKeyV2BodyAction> KeyActions { get; } = Enum.GetValues<PcKeyV2BodyAction>()
        .ToFrozenDictionary(WireName, action => action, StringComparer.Ordinal);

    /// <summary>As teclas que dá para segurar (<c>DOWN</c>) e soltar (<c>UP</c>): só os modificadores.</summary>
    public static FrozenSet<string> HoldableKeys { get; } = new[] { "CTRL", "ALT", "SHIFT", "WIN" }.ToFrozenSet(StringComparer.Ordinal);

    public static OutboundMessage Key(PcKeyV1BodyKey key, IReadOnlyList<PcKeyV1BodyModifiersItem> modifiers) =>
        Live(AgentMessageTypes.PcKeyV1, BodyOf(new PcKeyV1Message
        {
            Body = new PcKeyV1Body { Key = key, Modifiers = modifiers.Count == 0 ? null : [.. modifiers] },
        }.ToJson()));

    /// <summary>
    /// A v1 serve todo pedido que ela sabe exprimir (tecla da v1, uma vez, apertada e solta): o agente anterior à v2 segue
    /// servido. Só o que a v1 não diz precisa da v2 (e da capacidade <see cref="KeyV2Capability"/>).
    /// </summary>
    public static bool KeyFitsV1(PcKeyRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        return Keys.ContainsKey(request.Key!)
            && (request.Repeat ?? 1) == 1
            && (request.Action is null || KeyActions[request.Action] == PcKeyV2BodyAction.Press);
    }

    /// <summary>Monta a mensagem da tecla (v1 quando cabe, v2 quando não) de um pedido já validado.</summary>
    public static OutboundMessage KeyFor(PcKeyRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (KeyFitsV1(request))
        {
            return Key(Keys[request.Key!], (request.Modifiers ?? []).Select(m => Modifiers[m]).ToList());
        }

        var modifiers = (request.Modifiers ?? []).Select(m => ModifiersV2[m]).ToList();
        var repeat = request.Repeat is > 1 ? request.Repeat : null;
        var action = request.Action is null ? PcKeyV2BodyAction.Press : KeyActions[request.Action];
        return Live(AgentMessageTypes.PcKeyV2, BodyOf(new PcKeyV2Message
        {
            Body = new PcKeyV2Body
            {
                Key = KeysV2[request.Key!],
                Modifiers = modifiers.Count == 0 ? null : [.. modifiers],
                Repeat = repeat,
                // PRESS é o padrão do contrato: só vai quando muda alguma coisa.
                Action = action == PcKeyV2BodyAction.Press ? null : action,
            },
        }.ToJson()));
    }

    public static OutboundMessage Text(string text) =>
        Live(AgentMessageTypes.PcTextV1, BodyOf(new PcTextV1Message { Body = new PcTextV1Body { Text = text } }.ToJson()));

    /// <summary>O pedido tem texto, o que apagar ou uma tecla no fim: sem nada disso não há o que fazer.</summary>
    public static bool TextEditsAnything(PcTextRequest? request) =>
        request is not null && (!string.IsNullOrEmpty(request.Text) || (request.Erase ?? 0) > 0 || request.Key is not null);

    /// <summary>
    /// A v1 serve o texto puro: sem apagar e sem tecla no fim, o agente anterior à v2 segue servido. Só apagar ou apertar uma
    /// tecla depois precisam da v2 (e da capacidade <see cref="TextV2Capability"/>).
    /// </summary>
    public static bool TextFitsV1(PcTextRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        return (request.Erase ?? 0) == 0 && request.Key is null && !string.IsNullOrEmpty(request.Text) && !TextHasLines(request);
    }

    /// <summary>O texto traz quebra de linha ou tabulação: só a v3 o leva (e só para quem declarou <see cref="TextV3Capability"/>).</summary>
    public static bool TextHasLines(PcTextRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        return request.Text is { } text && text.AsSpan().IndexOfAny('\n', '\t') >= 0;
    }

    /// <summary>A capacidade que o agente precisa ter para o pedido: nenhuma (v1), a da v2 ou a da v3.</summary>
    public static string? TextCapability(PcTextRequest request) =>
        TextHasLines(request) ? TextV3Capability : TextFitsV1(request) ? null : TextV2Capability;

    /// <summary>
    /// Quantos apertos de tecla o pedido faz: cada Backspace, a tecla do fim e, na v3, cada quebra de linha e tabulação do texto
    /// (viram Enter e Tab no PC). O texto puro não conta.
    /// </summary>
    public static int TextPresses(PcTextRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        var lines = request.Text is { } text ? text.AsSpan().Count('\n') + text.AsSpan().Count('\t') : 0;
        return (request.Erase ?? 0) + (request.Key is null ? 0 : 1) + lines;
    }

    /// <summary>Monta a mensagem do texto (v1 quando cabe, v2 quando não) de um pedido já validado.</summary>
    public static OutboundMessage TextFor(PcTextRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (TextFitsV1(request))
        {
            return Text(request.Text!);
        }

        if (TextHasLines(request))
        {
            return Live(AgentMessageTypes.PcTextV3, BodyOf(new PcTextV3Message
            {
                Body = new PcTextV3Body
                {
                    Erase = request.Erase is > 0 ? request.Erase : null,
                    Text = request.Text,
                    Key = request.Key is null ? null : TextV3Keys[request.Key],
                },
            }.ToJson()));
        }

        return Live(AgentMessageTypes.PcTextV2, BodyOf(new PcTextV2Message
        {
            Body = new PcTextV2Body
            {
                Erase = request.Erase is > 0 ? request.Erase : null,
                Text = string.IsNullOrEmpty(request.Text) ? null : request.Text,
                Key = request.Key is null ? null : TextKeys[request.Key],
            },
        }.ToJson()));
    }

    private static string WireName(PcTextV2BodyKey key) =>
        BodyOf(new PcTextV2Message { Body = new PcTextV2Body { Key = key } }.ToJson()).GetProperty("key").GetString()!;

    private static string WireName(PcTextV3BodyKey key) =>
        BodyOf(new PcTextV3Message { Body = new PcTextV3Body { Key = key } }.ToJson()).GetProperty("key").GetString()!;

    private static string WireName(PcKeyV1BodyKey key) =>
        BodyOf(new PcKeyV1Message { Body = new PcKeyV1Body { Key = key } }.ToJson()).GetProperty("key").GetString()!;

    private static string WireName(PcKeyV1BodyModifiersItem modifier) =>
        BodyOf(new PcKeyV1Message { Body = new PcKeyV1Body { Key = PcKeyV1BodyKey.A, Modifiers = [modifier] } }.ToJson())
            .GetProperty("modifiers")[0].GetString()!;

    private static string WireName(PcKeyV2BodyKey key) =>
        BodyOf(new PcKeyV2Message { Body = new PcKeyV2Body { Key = key } }.ToJson()).GetProperty("key").GetString()!;

    private static string WireName(PcKeyV2BodyModifiersItem modifier) =>
        BodyOf(new PcKeyV2Message { Body = new PcKeyV2Body { Key = PcKeyV2BodyKey.A, Modifiers = [modifier] } }.ToJson())
            .GetProperty("modifiers")[0].GetString()!;

    private static string WireName(PcKeyV2BodyAction action) =>
        BodyOf(new PcKeyV2Message { Body = new PcKeyV2Body { Key = PcKeyV2BodyKey.Alt, Action = action } }.ToJson())
            .GetProperty("action").GetString()!;
}
