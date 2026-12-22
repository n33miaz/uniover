using System.Text.Json;
using Microsoft.Extensions.Logging;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.SharedKernel;

namespace UniOver.Modules.Devices.Features.UnlockApproval;

/// <summary>O que o agente respondeu ao pedido de códigos. Não é um <c>record</c>: os códigos não podem sair num <c>ToString</c>.</summary>
internal sealed class UnlockCodes(uint session, IReadOnlyList<string> keyIds, IReadOnlyList<byte[]> codes)
{
    public uint Session { get; } = session;

    public IReadOnlyList<string> KeyIds { get; } = keyIds;

    public IReadOnlyList<byte[]> Codes { get; } = codes;

    /// <summary>De 1 a 4 códigos de 32 bytes, sem repetição. O contrato já exige isto; quem assina confere de novo.</summary>
    public bool IsValid =>
        Codes.Count is >= 1 and <= UnlockProof.MaxCodes
        && Codes.All(c => c.Length == UnlockProof.CodeBytes)
        && Codes.Select(Convert.ToHexString).Distinct(StringComparer.Ordinal).Count() == Codes.Count;
}

/// <summary>
/// Junta as respostas do agente à aprovação que as espera, pelo <c>requestId</c> e <b>pelo agente</b>. Uma aprovação por
/// agente por vez. Só em memória, nunca registrado.
/// </summary>
internal sealed class UnlockExchanges(TimeProvider time)
{
    private readonly object _gate = new();
    private readonly Dictionary<string, Exchange> _active = new(StringComparer.Ordinal);

    /// <summary>Abre a espera, ou nulo se este agente já tem uma aprovação em andamento.</summary>
    public Exchange? TryBegin(string agentSlug)
    {
        lock (_gate)
        {
            var exchange = new Exchange(this, agentSlug, time);
            return _active.TryAdd(agentSlug, exchange) ? exchange : null;
        }
    }

    public bool CompleteCodes(string agentSlug, Guid requestId, UnlockCodes codes) =>
        Find(agentSlug, requestId)?.Codes.TrySetResult(codes) == true;

    public bool CompleteResult(string agentSlug, Guid requestId, IReadOnlyList<bool> accepted) =>
        Find(agentSlug, requestId)?.Accepted.TrySetResult(accepted) == true;

    private Exchange? Find(string agentSlug, Guid requestId)
    {
        lock (_gate)
        {
            return _active.TryGetValue(agentSlug, out var exchange) && exchange.RequestId == requestId ? exchange : null;
        }
    }

    private void Release(Exchange exchange)
    {
        lock (_gate)
        {
            if (_active.TryGetValue(exchange.AgentSlug, out var current) && ReferenceEquals(current, exchange))
            {
                _active.Remove(exchange.AgentSlug);
            }
        }
    }

    /// <summary>Uma aprovação em andamento; descartar libera a vez do agente.</summary>
    internal sealed class Exchange(UnlockExchanges owner, string agentSlug, TimeProvider time) : IDisposable
    {
        public string AgentSlug { get; } = agentSlug;

        public Guid RequestId { get; } = IdGenerator.NewId();

        public TaskCompletionSource<UnlockCodes> Codes { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public TaskCompletionSource<IReadOnlyList<bool>> Accepted { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        /// <summary>A resposta esperada, ou nulo se não veio no prazo.</summary>
        public async Task<T?> WaitAsync<T>(TaskCompletionSource<T> reply, TimeSpan grace)
            where T : class
        {
            try
            {
                return await reply.Task.WaitAsync(grace, time);
            }
            catch (TimeoutException)
            {
                return null;
            }
        }

        public void Dispose() => owner.Release(this);
    }
}

/// <summary>Entrega <c>pc.unlock.codes.v1</c> e <c>pc.unlock.result.v1</c> a quem espera; sem ninguém esperando, descarta.</summary>
internal sealed partial class UnlockMessageHandler(UnlockExchanges exchanges, ILogger<UnlockMessageHandler> logger) : IAgentMessageHandler
{
    public IReadOnlyCollection<string> HandledTypes { get; } = [AgentMessageTypes.PcUnlockCodesV1, AgentMessageTypes.PcUnlockResultV1];

    public Task HandleAsync(InboundMessage message, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(message);

        var body = message.Body;
        var requestId = body.GetProperty("requestId").GetGuid();
        var delivered = string.Equals(message.Type, AgentMessageTypes.PcUnlockCodesV1, StringComparison.Ordinal)
            ? exchanges.CompleteCodes(message.AgentId, requestId, ReadCodes(body))
            : exchanges.CompleteResult(
                message.AgentId, requestId, [.. body.GetProperty("accepted").EnumerateArray().Select(a => a.GetBoolean())]);
        if (!delivered)
        {
            LogDiscarded(message.AgentId, message.Type);
        }

        return Task.CompletedTask;
    }

    private static UnlockCodes ReadCodes(JsonElement body) => new(
        body.GetProperty("session").GetUInt32(),
        [.. body.GetProperty("keyIds").EnumerateArray().Select(k => k.GetString()!)],
        [.. body.GetProperty("codes").EnumerateArray().Select(c => Convert.FromHexString(c.GetString()!))]);

    [LoggerMessage(Level = LogLevel.Information, Message = "Resposta {Type} do agente {AgentId} descartada: ninguém espera por ela.")]
    private partial void LogDiscarded(string agentId, string type);
}
