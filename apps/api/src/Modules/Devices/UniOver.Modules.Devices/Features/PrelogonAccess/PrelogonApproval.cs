using System.Buffers.Text;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Features.UnlockApproval;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Ports;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.PrelogonAccess;

/// <summary>Who asks, from which sign-in to the app, and for which PC.</summary>
internal sealed record PrelogonCaller(Guid UserId, Guid SignInId, ClaimsPrincipal User, Guid AgentId, ClientInfo Client);

/// <summary>The attempts of this mode, with the windows of the approval of the lock screen but counted apart from it.</summary>
internal sealed class PrelogonAttempts(TimeProvider time)
{
    public UnlockAttemptLimiter Limiter { get; } = new(time);
}

/// <summary>
/// Sets up and approves a connection to the Windows sign-in screen (ADR 0046), only for the account that paired the PC. The setup
/// opens nothing by itself: the PC waits for the proof, which leaves only after the passkey. The connection setup, codes, proofs and
/// tokens never go to the log nor to the database.
/// </summary>
internal sealed class PrelogonHandler(
    DevicesDbContext db,
    PrelogonConnections connections,
    PrelogonSigner signer,
    PrelogonAttempts attempts,
    OutboundEnvelopeFactory envelopes,
    IAuthorizationService authorization,
    IAccessGrants grants,
    PairingAuditWriter audit,
    TimeProvider time,
    IOptions<DevicesModuleOptions> options)
{
    /// <summary>The action of the passkey confirmation. The Identity treats it as single use.</summary>
    public const string StepUpAction = "devices.pc-prelogon";

    /// <summary>How long the PC has to prepare its side: a little more than the 12 s it gives itself.</summary>
    private static readonly TimeSpan SetupTimeout = TimeSpan.FromSeconds(15);

    /// <summary>The least the contract accepts as the life of a connection.</summary>
    private static readonly TimeSpan MinLifetime = TimeSpan.FromSeconds(30);

    /// <summary>Whether the PC accepts a connection now; null when it is not of this account.</summary>
    public async Task<bool?> AvailableAsync(Guid userId, Guid agentId, CancellationToken cancellationToken) =>
        await grants.HasOwnAsync(userId, AccessPermissions.PcModule, cancellationToken)
        && await OwnedAsync(userId, agentId).SingleOrDefaultAsync(cancellationToken) is { } slug
            ? connections.StateOf(slug) == PrelogonStates.Ready
            : null;

    /// <summary>Relays the setup: the offer of the app to the PC, and the answer of the PC to the app.</summary>
    public async Task<IResult> OpenAsync(PrelogonCaller caller, string sdp, CancellationToken cancellationToken)
    {
        var (slug, refusal) = await CheckAsync(caller, cancellationToken);
        if (slug is null)
        {
            return refusal!;
        }

        // The connection never outlives the sign-in to the app that asked for it.
        var left = PcRtcEndpoints.RemainingAccess(caller.User, time);
        if (left < MinLifetime)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        var (setup, reason) = connections.Begin(slug, caller.UserId, caller.SignInId);
        if (setup is null)
        {
            return await RefuseSetupAsync(caller, reason);
        }

        var ready = false;
        var token = Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(32));
        try
        {
            var sent = await SendAsync(setup, slug, AgentMessageTypes.PrelogonOfferV1, setup.OfferId, new JsonObject
            {
                ["sdp"] = sdp,
                ["token"] = token,
                ["tokenTtlSeconds"] = (int)PrelogonConnections.SetupLifetime.TotalSeconds,
                ["maxLifetimeSeconds"] = PcRtcHandler.MaxLifetimeSeconds(left, isScreen: false),
            });
            var outcome = sent ? await WaitAsync(setup.Offered, SetupTimeout, cancellationToken) : new PrelogonOutcome(false, PrelogonOutcome.Gone);
            if (outcome is not { Accepted: true })
            {
                return outcome is null
                    ? await RefuseAsync(caller, PairingEvents.PcPrelogonFailed, RemoteCareProblems.Timeout())
                    : await RefuseSetupAsync(caller, outcome.Reason);
            }

            // Before the touch: the PC would refuse whatever this API signs.
            if (!signer.Knows(setup.Challenge!.KeyIds))
            {
                return await RefuseAsync(caller, PairingEvents.PcPrelogonFailed, UnlockProblems.UnknownKey());
            }

            ready = true;
            return TypedResults.Ok(new PrelogonSessionResponse(setup.Id, setup.Sdp!, token));
        }
        finally
        {
            connections.Release(setup, keep: ready);
        }
    }

    /// <summary>With the passkey confirmed, signs the challenge of that connection, delivers the proof and answers with the result.</summary>
    public async Task<IResult> ApproveAsync(PrelogonCaller caller, Guid sessionId, CancellationToken cancellationToken)
    {
        var (slug, refusal) = await CheckAsync(caller, cancellationToken);
        if (slug is null)
        {
            return refusal!;
        }

        // Before the passkey: a connection that ended does not spend the touch.
        if (connections.Claim(slug, sessionId, caller.UserId, caller.SignInId) is not { } setup)
        {
            return await RefuseAsync(caller, PairingEvents.PcPrelogonFailed, PrelogonProblems.SessionGone());
        }

        var confirmed = false;
        try
        {
            // Only the confirmation of this connection. Checking spends it (single use). Only here: a policy on the route would spend it too.
            confirmed = (await authorization.AuthorizeAsync(
                caller.User, new StepUpTarget(setup.Id), StepUp.Policy(StepUpAction))).Succeeded;
            if (!confirmed)
            {
                return await RefuseAsync(caller, PairingEvents.PcPrelogonRefusedPasskey, PrelogonProblems.StepUpRequired(setup.Id));
            }

            // It may have ended while the passkey was being checked.
            if (!connections.IsLive(setup))
            {
                return await RefuseAsync(caller, PairingEvents.PcPrelogonFailed, PrelogonProblems.SessionGone());
            }

            // From here on the touch is spent: an app that leaves does not interrupt, so the line of the outcome is always there.
            return await ProveAsync(caller, slug, setup);
        }
        finally
        {
            connections.Release(setup, keep: !confirmed);
        }
    }

    private async Task<IResult> ProveAsync(PrelogonCaller caller, string slug, PrelogonSetup setup)
    {
        // The PC is the one of the registry, never what the component says.
        if (signer.Prove(slug, setup.Challenge!, options.Value.PrelogonAccess.ProofSeconds) is not { } proof)
        {
            return await RefuseAsync(caller, PairingEvents.PcPrelogonFailed, UnlockProblems.UnknownKey());
        }

        // The line of the approval is written before the proof leaves: if the database fails, nothing is delivered.
        await WriteAuditAsync(caller, PairingEvents.PcPrelogonApproved, caller.AgentId);

        // The last check before the proof leaves: writing the line takes time too.
        if (!connections.IsLive(setup))
        {
            return await RefuseAsync(caller, PairingEvents.PcPrelogonFailed, PrelogonProblems.SessionGone());
        }

        var sent = await SendAsync(
            setup, slug, AgentMessageTypes.PrelogonProofV1, setup.ProofId, new JsonObject { ["proof"] = Convert.ToHexStringLower(proof) });
        var outcome = sent ? await WaitAsync(setup.Proved, UnlockApprovalHandler.RequestTimeout, CancellationToken.None) : new PrelogonOutcome(false, PrelogonOutcome.Gone);
        if (outcome is { Accepted: true })
        {
            return TypedResults.Ok(new PrelogonApprovalResponse(true, null));
        }

        await WriteAuditAsync(caller, PairingEvents.PcPrelogonFailed, caller.AgentId);
        return outcome switch
        {
            null => RemoteCareProblems.Timeout(),
            { Reason: PrelogonOutcome.Gone } => RemoteCareProblems.Offline(),
            _ => TypedResults.Ok(new PrelogonApprovalResponse(false, outcome.Reason)),
        };
    }

    /// <summary>The limits, the permission and the owner, in the order and for the reasons of <see cref="UnlockApprovalHandler"/>.</summary>
    private async Task<(string? Slug, IResult? Refusal)> CheckAsync(PrelogonCaller caller, CancellationToken cancellationToken)
    {
        var settings = options.Value.PrelogonAccess;
        if (!attempts.Limiter.TryTakePerson(caller.UserId, settings.AttemptsPerMinutePerPerson))
        {
            return (null, await RefuseAsync(caller, PairingEvents.PcPrelogonRefusedLimit, UnlockProblems.TooMany(), agentId: null));
        }

        if (!await grants.HasOwnAsync(caller.UserId, AccessPermissions.PcModule, cancellationToken))
        {
            return (null, await RefuseAsync(caller, PairingEvents.PcPrelogonRefusedOwner, UnlockProblems.Forbidden(), agentId: null));
        }

        // Administrator or not, only who paired this PC. The 404 tells nobody that the PC of another person exists.
        if (await OwnedAsync(caller.UserId, caller.AgentId).SingleOrDefaultAsync(cancellationToken) is not { } slug)
        {
            // The line, which only the administrator reads, names the PC when there is one.
            Guid? known = await db.Agents.AnyAsync(a => a.Id == caller.AgentId, cancellationToken) ? caller.AgentId : null;
            return (null, await RefuseAsync(caller, PairingEvents.PcPrelogonRefusedOwner, TypedResults.NotFound(), known));
        }

        return attempts.Limiter.TryTakePc(caller.AgentId, settings.AttemptsPerMinutePerPc)
            ? (slug, null)
            : (null, await RefuseAsync(caller, PairingEvents.PcPrelogonRefusedLimit, UnlockProblems.TooMany()));
    }

    private IQueryable<string> OwnedAsync(Guid userId, Guid agentId) =>
        db.Agents.AsNoTracking().Where(a => a.Id == agentId && a.RevokedAt == null && a.PairedBy == userId).Select(a => a.Slug);

    /// <summary>Sends only to the channel that is setting up this connection; false when it already closed.</summary>
    private async Task<bool> SendAsync(PrelogonSetup setup, string slug, string type, Guid id, JsonObject body)
    {
        body["sessionId"] = setup.Id;
        var envelope = envelopes.Create(type, slug, null, JsonSerializer.SerializeToElement(body), id: id);
        return envelope.IsSuccess
            ? await setup.Session.SendAsync(envelope.Value.Json, CancellationToken.None)
            : throw new InvalidOperationException($"The message {type} does not follow the contract ({envelope.Error.Code}).");
    }

    /// <summary>The outcome of the step, or null when the PC did not answer in time.</summary>
    private async Task<PrelogonOutcome?> WaitAsync(
        TaskCompletionSource<PrelogonOutcome> step, TimeSpan limit, CancellationToken cancellationToken)
    {
        try
        {
            return await step.Task.WaitAsync(limit, time, cancellationToken);
        }
        catch (TimeoutException)
        {
            return null;
        }
    }

    private Task<IResult> RefuseSetupAsync(PrelogonCaller caller, string? reason) => reason switch
    {
        PrelogonOutcome.Gone => RefuseAsync(caller, PairingEvents.PcPrelogonRefusedOffline, RemoteCareProblems.Offline()),
        PrelogonOutcome.NotReady => RefuseAsync(caller, PairingEvents.PcPrelogonFailed, PrelogonProblems.NotReady()),
        PrelogonOutcome.Busy => RefuseAsync(caller, PairingEvents.PcPrelogonRefusedBusy, PrelogonProblems.Busy()),
        _ => RefuseAsync(caller, PairingEvents.PcPrelogonFailed, PrelogonProblems.SetupFailed()),
    };

    /// <summary>A refusal of a PC already known to be of this account.</summary>
    private Task<IResult> RefuseAsync(PrelogonCaller caller, string auditEvent, IResult problem) =>
        RefuseAsync(caller, auditEvent, problem, caller.AgentId);

    private async Task<IResult> RefuseAsync(PrelogonCaller caller, string auditEvent, IResult problem, Guid? agentId)
    {
        await WriteAuditAsync(caller, auditEvent, agentId);
        return problem;
    }

    private async Task WriteAuditAsync(PrelogonCaller caller, string auditEvent, Guid? agentId)
    {
        audit.Add(auditEvent, caller.Client, agentId: agentId, userId: caller.UserId);
        await db.SaveChangesAsync(CancellationToken.None);
    }
}

internal static class PrelogonProblems
{
    public static IResult NotReady() =>
        Problem(StatusCodes.Status409Conflict, "prelogon-not-ready", "Este computador não está na tela de entrada sem ninguém conectado.");

    public static IResult Busy() =>
        Problem(StatusCodes.Status409Conflict, "prelogon-busy", "Já há uma conexão em andamento com a tela de entrada deste computador.");

    public static IResult SessionGone() =>
        Problem(StatusCodes.Status409Conflict, "prelogon-session-gone", "Esta conexão terminou ou venceu. Comece de novo.");

    public static IResult SetupFailed() =>
        Problem(StatusCodes.Status502BadGateway, "prelogon-setup-failed", "O computador não conseguiu montar a conexão.");

    public static IResult StepUpRequired(Guid target) => Results.Problem(
        statusCode: StatusCodes.Status403Forbidden,
        title: "Esta ação precisa da confirmação com a passkey.",
        type: ProblemDetailsExtensions.TypeBase + StepUp.RequiredProblemType,
        extensions: new Dictionary<string, object?>
        {
            ["code"] = StepUp.RequiredCode,
            ["action"] = PrelogonHandler.StepUpAction,
            ["target"] = target,
        });

    private static IResult Problem(int status, string type, string title) =>
        Results.Problem(statusCode: status, title: title, type: ProblemDetailsExtensions.TypeBase + type);
}
