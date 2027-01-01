using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Messaging;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Pairing;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.Tokens;
using UniOver.Modules.Devices.Ports;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.Modules.Devices.Features.PrelogonAccess;

/// <summary>
/// Conducts the channel of the network component (ADR 0046). Each frame passes through the contract before any effect and must be one
/// of the four messages of that component, from the PC of the credential; anything else closes the channel.
/// </summary>
internal sealed partial class PrelogonChannel(
    AgentEnvelopeValidator validator,
    PrelogonConnections connections,
    IServiceScopeFactory scopes,
    IOptions<DevicesModuleOptions> options,
    TimeProvider time,
    ILogger<PrelogonChannel> logger)
{
    /// <summary>The longest one check of the access waits for the database.</summary>
    private static readonly TimeSpan CheckTimeout = TimeSpan.FromSeconds(10);

    /// <summary>One opening at a time for each PC: the check of the credential and the place of the PC are one step.</summary>
    private readonly PcGates _openings = new();

    /// <summary>Conducts the channel until it ends. The opening also ends with the request (<paramref name="aborted"/>).</summary>
    public async Task RunAsync(IAgentSession session, PresenceAdmission admission, CancellationToken aborted, CancellationToken stopping)
    {
        ArgumentNullException.ThrowIfNull(session);
        ArgumentNullException.ThrowIfNull(admission);

        bool attached;
        IAgentSession? replaced;
        using (var opening = CancellationTokenSource.CreateLinkedTokenSource(aborted, stopping))
        {
            try
            {
                (attached, replaced) = await AttachAsync(session, admission, opening.Token);
            }
            catch (OperationCanceledException) when (opening.IsCancellationRequested)
            {
                await session.CloseAsync(AgentCloseReason.Shutdown, CancellationToken.None);
                return;
            }
        }

        if (!attached)
        {
            await session.CloseAsync(AgentCloseReason.Revoked, CancellationToken.None);
            return;
        }

        LogConnected(session.AgentId);
        using var messages = new FixedWindowRateLimiter(new FixedWindowRateLimiterOptions
        {
            PermitLimit = options.Value.PrelogonAccess.MessagesPerMinute,
            Window = TimeSpan.FromMinutes(1),
        });
        using var over = new CancellationTokenSource();
        PrelogonSetup? watched = null;
        var watches = Task.CompletedTask;
        try
        {
            if (replaced is not null)
            {
                await replaced.CloseAsync(AgentCloseReason.Replaced, CancellationToken.None);
            }

            while (await session.ReceiveAsync(stopping) is { } frame)
            {
                // The limit comes first: a message over it is not even read.
                using var permit = messages.AttemptAcquire();
                if ((permit.IsAcquired ? await AcceptAsync(session, frame) : "rate_limited") is { } refusal)
                {
                    LogRefused(session.AgentId, refusal);
                    await session.CloseAsync(AgentCloseReason.PolicyViolation, CancellationToken.None);
                    return;
                }

                // The acceptance of the proof arrives here, so this is where a connection starts being in use.
                if (connections.InUse(session) is { } setup && (!ReferenceEquals(setup, watched) || watches.IsCompleted))
                {
                    watched = setup;
                    watches = Task.WhenAll(watches, WatchAsync(setup, over.Token));
                }
            }
        }
        catch (OperationCanceledException) when (stopping.IsCancellationRequested)
        {
            // The API is stopping: the session already told the component, which comes back by itself.
        }
        finally
        {
            connections.Detach(session);
            LogDisconnected(session.AgentId);
            await over.CancelAsync();
            await watches;
        }
    }

    /// <summary>
    /// Confirms in the database, from time to time, the access behind an approved connection, and closes the channel when it ended. The
    /// notice of the end only reaches the instance that received it, and two serve during a deploy.
    /// </summary>
    private async Task WatchAsync(PrelogonSetup setup, CancellationToken over)
    {
        try
        {
            do
            {
                await Task.Delay(options.Value.PrelogonAccess.SessionCheckInterval, time, over);
                if (!ReferenceEquals(connections.InUse(setup.Session), setup))
                {
                    return;
                }
            }
            while (await HoldsAsync(setup, over));

            over.ThrowIfCancellationRequested();
            LogAccessEnded(setup.Session.AgentId);
            await connections.CloseAsync(setup);
        }
        catch (OperationCanceledException) when (over.IsCancellationRequested)
        {
            // The channel ended first.
        }
    }

    /// <summary>Whether the sign-in and the permission still hold. What cannot be read does not.</summary>
    private async Task<bool> HoldsAsync(PrelogonSetup setup, CancellationToken over)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(over);
        limit.CancelAfter(CheckTimeout);
        try
        {
            await using var scope = scopes.CreateAsyncScope();
            var services = scope.ServiceProvider;

            // Neither of the two keeps the answer in memory.
            return await services.GetRequiredService<ISessionFamilyDirectory>().IsActiveAsync(setup.UserId, setup.SignInId, limit.Token)
                && await services.GetRequiredService<IAccountRoleDirectory>()
                    .KeepsModuleAsync(setup.UserId, AccessPermissions.PcModule, limit.Token);
        }
#pragma warning disable CA1031 // Whatever the failure, an access that cannot be confirmed ends.
        catch (Exception ex)
#pragma warning restore CA1031
        {
            if (!over.IsCancellationRequested)
            {
                LogCheckFailed(setup.Session.AgentId, ex.GetType().Name);
            }

            return false;
        }
    }

    /// <summary>
    /// Takes the place of the PC only with the credential in use now, or with the pending one, which starts being used here. The
    /// database decides it, and no other opening of the same PC happens in between. Cancelled, it does not take the place later.
    /// </summary>
    private async Task<(bool Attached, IAgentSession? Replaced)> AttachAsync(
        IAgentSession session, PresenceAdmission admission, CancellationToken cancellationToken)
    {
        using var turn = await _openings.EnterAsync(session.AgentId, cancellationToken);
        await using var scope = scopes.CreateAsyncScope();
        var credentials = scope.ServiceProvider.GetRequiredService<PrelogonCredentialValidator>();
        if (admission.CredentialHash is not { } hash || !await credentials.TakeUseAsync(session.AgentId, hash, cancellationToken))
        {
            return (false, null);
        }

        cancellationToken.ThrowIfCancellationRequested();
        return (connections.TryAttach(session, admission, out var replaced), replaced);
    }

    /// <summary>Null when the frame was accepted; otherwise a fixed code, with nothing of the content.</summary>
    private async Task<string?> AcceptAsync(IAgentSession session, byte[] frame)
    {
        var validation = validator.Validate(frame);
        if (validation.IsFailure)
        {
            return validation.Error.Code;
        }

        var envelope = validation.Value;
        if (!AgentMessageDirections.FromPrelogonService.Contains(envelope.Type))
        {
            return "wrong_type";
        }

        // The PC comes from the credential, never from what the component writes.
        if (!string.Equals(envelope.Source, $"agent:{session.AgentId}", StringComparison.Ordinal))
        {
            return "source_mismatch";
        }

        if (!string.Equals(envelope.Target, OutboundEnvelopeFactory.ApiEndpoint, StringComparison.Ordinal))
        {
            return "target_mismatch";
        }

        // A late answer, of a connection that already ended, is only dropped.
        if (!await DeliverAsync(session, envelope))
        {
            LogDropped(session.AgentId, envelope.Type);
        }

        return null;
    }

    private async Task<bool> DeliverAsync(IAgentSession session, ValidatedEnvelope envelope)
    {
        var body = envelope.Body;
        if (envelope.Type == AgentMessageTypes.PrelogonStateV1)
        {
            var state = body.GetProperty("state").GetString()!;
            if (connections.RecordState(session, state) && state == PrelogonStates.Closed
                && body.GetProperty("reason").GetString() == PrelogonStates.LockInvalid)
            {
                await using var scope = scopes.CreateAsyncScope();
                await scope.ServiceProvider.GetRequiredService<PrelogonAccessEnder>().EndAsync(session.AgentId, CancellationToken.None);
            }

            return true;
        }

        var setup = body.GetProperty("sessionId").GetGuid();
        return envelope.Type switch
        {
            AgentMessageTypes.PrelogonAnswerV1 =>
                connections.Answer(session, setup, envelope.CorrelationId, body.GetProperty("sdp").GetString()!),
            AgentMessageTypes.PrelogonChallengeV1 => connections.Challenge(session, setup, envelope.CorrelationId, new PrelogonChallenge(
                body.GetProperty("windowsSession").GetUInt32(),
                [.. body.GetProperty("keyIds").EnumerateArray().Select(k => k.GetString()!)],
                Convert.FromHexString(body.GetProperty("code").GetString()!))),
            _ => connections.Result(session, setup, envelope.CorrelationId, new PrelogonOutcome(
                body.GetProperty("accepted").GetBoolean(),
                body.TryGetProperty("reason", out var reason) ? reason.GetString() : null)),
        };
    }

    [LoggerMessage(Level = LogLevel.Information, Message = "Sign-in screen component of the agent {AgentId} connected.")]
    private partial void LogConnected(string agentId);

    [LoggerMessage(Level = LogLevel.Information, Message = "Sign-in screen component of the agent {AgentId} disconnected.")]
    private partial void LogDisconnected(string agentId);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Sign-in screen component of the agent {AgentId} sent a refused frame ({Reason}); the channel was closed.")]
    private partial void LogRefused(string agentId, string reason);

    [LoggerMessage(Level = LogLevel.Information, Message = "The access behind the connection to the sign-in screen of the agent {AgentId} ended; its channel was closed.")]
    private partial void LogAccessEnded(string agentId);

    [LoggerMessage(Level = LogLevel.Warning, Message = "The access behind the connection to the sign-in screen of the agent {AgentId} could not be confirmed ({Error}).")]
    private partial void LogCheckFailed(string agentId, string error);

    [LoggerMessage(Level = LogLevel.Debug, Message = "Sign-in screen component of the agent {AgentId} answered a connection that ended ({Type}).")]
    private partial void LogDropped(string agentId, string type);
}

/// <summary>Also closes the channel by the event of the revocation, which is delivered at least once.</summary>
internal sealed class PrelogonRevokedCloser(PrelogonConnections connections) : IIntegrationEventHandler<AgentRevoked>
{
    public Task HandleAsync(AgentRevoked integrationEvent, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(integrationEvent);
        return connections.CloseRevokedAsync(integrationEvent.Slug, cancellationToken);
    }
}

internal static class PrelogonChannelEndpoint
{
    private const string PresenceRoute = "/api/v1/devices/agents/{agentId}/presence";

    /// <summary>
    /// The route of the channel, with a policy of its own. Only the transport adapter knows sockets, so the upgrade is the one it
    /// already does for the other service of the PC, with this channel as who conducts the session.
    /// </summary>
    public static void MapPrelogonChannel(this RouteGroupBuilder group, IEndpointRouteBuilder endpoints) =>
        group.MapMethods("/agents/{agentId}/prelogon", ["GET"], context =>
            {
                var upgrade = endpoints.DataSources.SelectMany(source => source.Endpoints).OfType<RouteEndpoint>()
                    .Single(endpoint => endpoint.RoutePattern.RawText == PresenceRoute).RequestDelegate!;
                context.RequestServices = new ChannelServices(context.RequestServices, context.RequestAborted);
                return upgrade(context);
            })
            .RequireAuthorization(DeviceAuth.PrelogonPolicy)
            .RequireRateLimiting(RateLimitPolicies.Pairing)
            .ExcludeFromDescription();

    /// <summary>The services of the request, with this channel in the place of the presence one.</summary>
    private sealed class ChannelServices(IServiceProvider inner, CancellationToken aborted) : IServiceProvider, IPresenceSessionHandler
    {
        public object? GetService(Type serviceType) =>
            serviceType == typeof(IPresenceSessionHandler) ? this : inner.GetService(serviceType);

        public Task RunAsync(IAgentSession session, PresenceAdmission admission, CancellationToken stopping) =>
            inner.GetRequiredService<PrelogonChannel>().RunAsync(session, admission, aborted, stopping);
    }
}
