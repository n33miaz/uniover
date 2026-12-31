using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Authorization.Policy;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.Modules.Identity.Security;

/// <summary>
/// Monta, para nomes com o prefixo de confirmação, a política "papel + confirmação da ação". Qualquer outro
/// nome (inclusive a política padrão e a de fallback) vai para o provedor original: sem isso a regra de
/// "autenticado por padrão" sumiria.
/// </summary>
internal sealed class StepUpPolicyProvider(IOptions<AuthorizationOptions> options) : DefaultAuthorizationPolicyProvider(options)
{
    public override Task<AuthorizationPolicy?> GetPolicyAsync(string policyName)
    {
        if (StepUp.TryGetAction(policyName, out var action))
        {
            // Só o dono, salvo a lista fechada do que o convidado ativo confirma na própria conta.
            var policy = new AuthorizationPolicyBuilder();
            if (GuestPasskeyActions.IsAllowed(action) || StepUpActions.IsForHolder(action))
            {
                policy.RequireAccountRole(AccountRoles.Owner, AccountRoles.Guest).RequireActiveAccount();
            }
            else if (StepUpActions.IsForPeopleManager(action))
            {
                policy.RequirePeopleManager();
            }
            else
            {
                policy.RequireAccountRole(AccountRoles.Owner);
            }

            return Task.FromResult<AuthorizationPolicy?>(policy.AddRequirements(new StepUpRequirement(action)).Build());
        }

        return base.GetPolicyAsync(policyName);
    }
}

/// <summary>
/// Decide o requisito de confirmação consultando o banco do próprio módulo: precisa existir uma confirmação da
/// mesma ação, na mesma sessão, ainda dentro da validade, e a sessão não pode ter sido encerrada. Nas ações de uso único
/// (<see cref="StepUpActions.IsSingleUse"/>) conferir também gasta a confirmação.
/// </summary>
internal sealed class StepUpRequirementHandler(IdentityDbContext db, ICurrentUser current, TimeProvider time)
    : AuthorizationHandler<StepUpRequirement>
{
    protected override async Task HandleRequirementAsync(AuthorizationHandlerContext context, StepUpRequirement requirement)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(requirement);

        if (current.UserId is not { } userId || current.SessionId is not { } sessionId)
        {
            return;
        }

        var now = time.GetUtcNow();
        var action = requirement.Action;

        // An action with a target is never decided without one, and the confirmation of another target is not worth.
        var target = (context.Resource as StepUpTarget)?.Id;
        if (StepUpActions.NeedsTarget(action) != target.HasValue)
        {
            return;
        }

        var confirmations = db.StepUpConfirmations.Where(
            c => c.UserId == userId && c.SessionFamilyId == sessionId && c.Action == action && c.Target == target && c.ExpiresAt > now);
        if (!await confirmations.AnyAsync())
        {
            return;
        }

        // O JWT de acesso sobrevive ao logout por alguns minutos; a confirmação não pode sobreviver junto.
        var sessionAlive = await db.RefreshTokens.AnyAsync(
            t => t.FamilyId == sessionId && t.UserId == userId && t.RevokedAt == null);
        if (!sessionAlive)
        {
            return;
        }

        // Apagar é o que decide, e não a leitura lá de cima: dois pedidos ao mesmo tempo, com um toque só, não passam os dois.
        if (StepUpActions.IsSingleUse(action) && await confirmations.ExecuteDeleteAsync() == 0)
        {
            return;
        }

        context.Succeed(requirement);
    }
}

/// <summary>
/// Troca o 403 vazio por um ProblemDetails <c>step-up-required</c> com a ação, para o app abrir o fluxo de
/// confirmação e repetir o pedido. Só quando a confirmação é a única coisa que falta: se o papel, a permissão ou a conta
/// também recusam, confirmar não abriria a rota. A limit of use that refused the module has an answer of its own too
/// (<c>usage-time</c>), with when it opens again. Todo o resto (inclusive o 401) segue o tratamento padrão.
/// </summary>
internal sealed class StepUpAuthorizationResponder(IProblemDetailsService problems) : IAuthorizationMiddlewareResultHandler
{
    private readonly AuthorizationMiddlewareResultHandler _default = new();

    public async Task HandleAsync(
        RequestDelegate next, HttpContext context, AuthorizationPolicy policy, PolicyAuthorizationResult authorizeResult)
    {
        ArgumentNullException.ThrowIfNull(next);
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(authorizeResult);

        var failed = authorizeResult.Forbidden ? authorizeResult.AuthorizationFailure?.FailedRequirements.ToList() : null;
        var missing = failed is not null && failed.All(r => r is StepUpRequirement)
            ? failed.OfType<StepUpRequirement>().FirstOrDefault()
            : null;
        if (missing is null)
        {
            if (failed is not null && await ClosedByLimitAsync(context, failed) is { } closed)
            {
                await WriteUsageTimeAsync(context, closed.Module, closed.Verdict);
                return;
            }

            await _default.HandleAsync(next, context, policy, authorizeResult);
            return;
        }

        context.Response.StatusCode = StatusCodes.Status403Forbidden;
        await problems.TryWriteAsync(new ProblemDetailsContext
        {
            HttpContext = context,
            ProblemDetails = new ProblemDetails
            {
                Status = StatusCodes.Status403Forbidden,
                Title = "Esta ação precisa da confirmação com a passkey.",
                Type = ProblemDetailsExtensions.TypeBase + StepUp.RequiredProblemType,
                Extensions =
                {
                    ["code"] = StepUp.RequiredCode,
                    ["action"] = missing.Action,
                },
            },
        });
    }

    /// <summary>
    /// The limit of use that refused the request, only when it is the whole reason: every requirement that failed is a permission, and
    /// the account has one that would do.
    /// </summary>
    private static async Task<(string Module, UsageVerdict Verdict)?> ClosedByLimitAsync(
        HttpContext context, List<IAuthorizationRequirement> failed)
    {
        if (failed.Count == 0
            || !failed.All(r => r is PermissionRequirement)
            || !Guid.TryParse(context.User.FindFirst(UniOverAuth.SubjectClaim)?.Value, out var userId))
        {
            return null;
        }

        var grants = context.RequestServices.GetRequiredService<AccessGrantsService>();
        (string Module, UsageVerdict Verdict)? reason = null;
        foreach (var requirement in failed.Cast<PermissionRequirement>())
        {
            (string Module, UsageVerdict Verdict)? closed = null;
            foreach (var permission in requirement.Alternatives.Prepend(requirement.Permission))
            {
                closed ??= await grants.ClosedByLimitAsync(userId, permission, context.RequestAborted);
            }

            if (closed is null)
            {
                return null;
            }

            reason ??= closed;
        }

        return reason;
    }

    private ValueTask<bool> WriteUsageTimeAsync(HttpContext context, string module, UsageVerdict verdict)
    {
        context.Response.StatusCode = StatusCodes.Status403Forbidden;
        var ended = verdict.Reason == UsageClosed.Minutes;
        return problems.TryWriteAsync(new ProblemDetailsContext
        {
            HttpContext = context,
            ProblemDetails = new ProblemDetails
            {
                Status = StatusCodes.Status403Forbidden,
                Title = ended ? "O tempo de hoje acabou." : "Fora do horário permitido.",
                Type = ProblemDetailsExtensions.TypeBase + IdentityProblems.UsageTimeType,
                Extensions =
                {
                    ["code"] = ended ? "usage_minutes_ended" : "usage_outside_hours",
                    ["module"] = module,
                    ["opensAt"] = verdict.OpensAt,
                },
            },
        });
    }
}
