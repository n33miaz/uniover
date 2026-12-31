using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.RequestStepUp;

internal sealed record RequestStepUpRequest(string? Action, Guid? Target = null);

internal sealed record RequestStepUpResponse(Guid ChallengeId, JsonElement Options);

internal enum RequestStepUpStatus
{
    Issued,
    Unauthenticated,

    /// <summary>A conta não é de administrador e a ação está fora de <see cref="GuestPasskeyActions"/>.</summary>
    ActionNotAllowed,
    NoPasskey,
}

internal sealed record RequestStepUpResult(RequestStepUpStatus Status, RequestStepUpResponse? Response = null);

internal sealed class RequestStepUpHandler(IdentityDbContext db, WebAuthn webAuthn, ChallengeStore challenges)
{
    public async Task<RequestStepUpResult> HandleAsync(
        Guid userId, string action, Guid? target = null, CancellationToken cancellationToken = default)
    {
        var user = await db.Users.AsNoTracking().SingleOrDefaultAsync(u => u.Id == userId, cancellationToken);
        if (user is null || user.IsBlocked)
        {
            return new RequestStepUpResult(RequestStepUpStatus.Unauthenticated);
        }

        if (!StepUpActions.CanConfirmWithPasskey(user.Role, action, user.IsPeopleManager))
        {
            return new RequestStepUpResult(RequestStepUpStatus.ActionNotAllowed);
        }

        var passkeys = await db.Passkeys.AsNoTracking().Where(p => p.UserId == userId).ToListAsync(cancellationToken);
        if (passkeys.Count == 0)
        {
            return new RequestStepUpResult(RequestStepUpStatus.NoPasskey);
        }

        var options = webAuthn.CreateAssertionOptions(passkeys);

        // O desafio nasce preso à ação: a confirmação gravada depois sai daqui, não do que o cliente disser.
        var challenge = await challenges.IssueAsync(userId, ChallengePurposes.StepUp, action, options.ToJson(), cancellationToken, target);
        return new RequestStepUpResult(
            RequestStepUpStatus.Issued,
            new RequestStepUpResponse(challenge.Id, OptionsJson.Parse(challenge.OptionsJson)));
    }
}
