using System.Text.Json;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>
/// As sessões de arquivos abertas, em memória e da instância: uma por pessoa, login e PC. Abre com a passkey de há pouco e termina depois de
/// <see cref="DevicesModuleOptions.PcFilesIdleMinutes"/> sem uso, ou na hora em que o login ou o acesso acaba. Perdida (a API reiniciou), o app
/// confirma de novo.
/// </summary>
internal sealed class PcFilesSessions(TimeProvider time, IOptions<DevicesModuleOptions> options)
{
    private readonly object _gate = new();
    private readonly Dictionary<(Guid User, Guid Family, Guid Agent), DateTimeOffset> _until = [];

    private DateTimeOffset NextLimit() => time.GetUtcNow() + options.Value.PcFilesIdle;

    public void Open(Guid userId, Guid family, Guid agentId)
    {
        lock (_gate)
        {
            var now = time.GetUtcNow();
            foreach (var ended in _until.Where(s => s.Value <= now).Select(s => s.Key).ToList())
            {
                _until.Remove(ended);
            }

            _until[(userId, family, agentId)] = NextLimit();
        }
    }

    /// <summary>A sessão está aberta? Se está, este uso adia o fim dela.</summary>
    public bool Renew(Guid userId, Guid? family, Guid agentId)
    {
        if (family is not { } login)
        {
            return false;
        }

        lock (_gate)
        {
            var key = (userId, login, agentId);
            if (!_until.TryGetValue(key, out var until) || until <= time.GetUtcNow())
            {
                return false;
            }

            _until[key] = NextLimit();
            return true;
        }
    }

    public void Close(Guid userId, Func<Guid, bool> ofLogin)
    {
        lock (_gate)
        {
            foreach (var key in _until.Keys.Where(k => k.User == userId && ofLogin(k.Family)).ToList())
            {
                _until.Remove(key);
            }
        }
    }
}

/// <summary>O login ou o acesso acabou: a sessão de arquivos acaba junto, sem esperar o token de acesso vencer.</summary>
internal sealed class PcFilesAccessListener(PcFilesSessions sessions) : IUserAccessListener
{
    public Task ChangedAsync(UserAccessChange change, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(change);

        Func<Guid, bool>? ended = change.Kind switch
        {
            UserAccessChangeKind.SessionEnded => family => family == change.SessionId,
            UserAccessChangeKind.SessionsEnded => family => family != change.SessionId,
            UserAccessChangeKind.AccountDisabled => _ => true,
            UserAccessChangeKind.ModuleRemoved when change.Module == AccessPermissions.PcModule => _ => true,
            UserAccessChangeKind.PermissionRemoved when change.Permission == AccessPermissions.PcFiles => _ => true,
            _ => null,
        };
        if (ended is not null)
        {
            sessions.Close(change.UserId, ended);
        }

        return Task.CompletedTask;
    }
}

/// <summary>
/// A resposta com dados de um pedido de arquivos (raízes, página, começo de troca), que o agente manda antes do resultado do comando. São nomes
/// da pessoa: fica presa ao agente, ao pedido e ao tipo esperado, só existe enquanto o pedido espera e nunca é registrada.
/// </summary>
internal sealed class PcFilesInbox
{
    private readonly object _gate = new();
    private readonly Dictionary<(string Agent, Guid Request), Pending> _pending = [];

    public Pending Expect(string agentSlug, Guid requestId, string type)
    {
        var pending = new Pending(this, (agentSlug, requestId), type);
        lock (_gate)
        {
            _pending[(agentSlug, requestId)] = pending;
        }

        return pending;
    }

    public void Set(string agentSlug, Guid requestId, string type, JsonElement body)
    {
        lock (_gate)
        {
            if (_pending.TryGetValue((agentSlug, requestId), out var pending) && pending.Type == type)
            {
                pending.Body = body.Clone();
            }
        }
    }

    internal sealed class Pending(PcFilesInbox inbox, (string Agent, Guid Request) key, string type) : IDisposable
    {
        public string Type { get; } = type;

        public JsonElement? Body { get; set; }

        /// <summary>O que o agente mandou para este pedido; nulo se não mandou nada.</summary>
        public JsonElement? Take()
        {
            lock (inbox._gate)
            {
                return Body;
            }
        }

        public void Dispose()
        {
            lock (inbox._gate)
            {
                inbox._pending.Remove(key);
            }
        }
    }
}

internal sealed class PcFilesMessageHandler(PcFilesInbox inbox) : IAgentMessageHandler
{
    public IReadOnlyCollection<string> HandledTypes { get; } =
    [
        AgentMessageTypes.PcFilesRootsV1, AgentMessageTypes.PcFilesListV1, AgentMessageTypes.PcFilesPutReadyV1, AgentMessageTypes.PcFilesGetReadyV1,
        AgentMessageTypes.PcFilesAccessV1,
    ];

    public Task HandleAsync(InboundMessage message, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(message);

        // Sem o pedido de origem não há a quem entregar: descartada.
        if (message.CorrelationId is { } requestId)
        {
            inbox.Set(message.AgentId, requestId, message.Type, message.Body);
        }

        return Task.CompletedTask;
    }
}
