using System.Text.Json;
using Microsoft.AspNetCore.Http;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>
/// Troca o que o PC faz ao fechar a tampa, na tomada (<c>Ac</c>) e na bateria (<c>Dc</c>): <c>nothing</c> (segue ligado), <c>sleep</c> ou
/// <c>hibernate</c>. O lado que não vem fica como está.
/// </summary>
internal sealed record PcLidRequest(string? Ac = null, string? Dc = null);

/// <summary>
/// O que o Windows diz valer agora ao fechar a tampa. Além das três escolhas do app, pode ser <c>shutdown</c>, escolhido no próprio Windows.
/// </summary>
internal sealed record PcLidState(string Ac, string Dc, DateTimeOffset At);

internal static class PcLidValidator
{
    private const string ActionError = "Escolha nothing, sleep ou hibernate.";

    public static Dictionary<string, string[]> Change(PcLidRequest? request)
    {
        var errors = new Dictionary<string, string[]>();
        if (request is null or { Ac: null, Dc: null })
        {
            errors["ac"] = ["Informe a escolha na tomada, na bateria ou nas duas."];
            return errors;
        }

        if (!IsAction(request.Ac))
        {
            errors["ac"] = [ActionError];
        }

        if (!IsAction(request.Dc))
        {
            errors["dc"] = [ActionError];
        }

        return errors;
    }

    private static bool IsAction(string? action) => action is null or "nothing" or "sleep" or "hibernate";
}

/// <summary>
/// A resposta da tampa que o agente manda antes do resultado do comando. Fica presa ao pedido e ao agente, só existe enquanto o pedido espera
/// e sai uma vez.
/// </summary>
internal sealed class PcLidInbox
{
    private readonly object _gate = new();
    private readonly Dictionary<Guid, (string Agent, PcLidState State)?> _pending = [];

    /// <summary>Quantos pedidos esperam agora.</summary>
    public int Count
    {
        get
        {
            lock (_gate)
            {
                return _pending.Count;
            }
        }
    }

    public IDisposable Expect(Guid requestId)
    {
        lock (_gate)
        {
            _pending[requestId] = null;
        }

        return new Pending(this, requestId);
    }

    /// <summary>Guarda o que o agente mandou; sem ninguém esperando aquele pedido, é descartado.</summary>
    public void Set(string agentSlug, Guid requestId, PcLidState state)
    {
        lock (_gate)
        {
            if (_pending.ContainsKey(requestId))
            {
                _pending[requestId] = (agentSlug, state);
            }
        }
    }

    /// <summary>O que aquele agente mandou para o pedido; nulo se não mandou nada.</summary>
    public PcLidState? Take(string agentSlug, Guid requestId)
    {
        lock (_gate)
        {
            return _pending.GetValueOrDefault(requestId) is { } answer && answer.Agent == agentSlug ? answer.State : null;
        }
    }

    private sealed class Pending(PcLidInbox inbox, Guid requestId) : IDisposable
    {
        public void Dispose()
        {
            lock (inbox._gate)
            {
                inbox._pending.Remove(requestId);
            }
        }
    }
}

internal sealed class PcLidMessageHandler(PcLidInbox inbox) : IAgentMessageHandler
{
    public IReadOnlyCollection<string> HandledTypes { get; } = [AgentMessageTypes.PcPowerLidStateV1];

    public Task HandleAsync(InboundMessage message, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(message);

        // Sem o pedido de origem não há a quem entregar. O gateway já validou o corpo contra o contrato.
        if (message.CorrelationId is { } requestId)
        {
            inbox.Set(message.AgentId, requestId, message.Body.Deserialize<PcLidState>(JsonSerializerOptions.Web)!);
        }

        return Task.CompletedTask;
    }
}

/// <summary>A escolha da tampa do notebook, entregue pelo mesmo caminho dos comandos de energia (PC da pessoa, capacidade, aparelho, trilha).</summary>
internal sealed class PcLidHandler(PcControlHandler control, PcLidInbox inbox)
{
    /// <summary>Só leitura: sem linha na trilha.</summary>
    public Task<IResult> ReadAsync(Guid userId, ClientInfo client, CancellationToken cancellationToken) =>
        SendAsync(userId, PcMessages.Lid(), null, client, cancellationToken, isReading: true);

    public Task<IResult> ChangeAsync(Guid userId, PcLidRequest request, ClientInfo client, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendAsync(userId, PcMessages.Lid(request.Ac, request.Dc), PairingEvents.PcLidChanged, client, cancellationToken);
    }

    private async Task<IResult> SendAsync(
        Guid userId, OutboundMessage message, string? auditEvent, ClientInfo client, CancellationToken cancellationToken, bool isReading = false)
    {
        using var pending = inbox.Expect(message.RequestId!.Value);
        return await control.RunAsync(
            userId,
            message,
            PcControlHandler.PowerTimeout,
            auditEvent,
            client,
            cancellationToken,
            PcMessages.LidCapability,
            isReading: isReading,
            // O agente disse que deu certo sem dizer o que vale: a tela não pode mostrar um valor inventado.
            onSuccess: (slug, requestId) =>
                inbox.Take(slug, requestId) is { } state ? TypedResults.Ok(state) : RemoteCareProblems.CommandFailed(null));
    }
}
