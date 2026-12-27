using System.Reflection;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.HttpResults;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Tests;

public sealed class IdentityProblemsTests
{
    private const string TypeBase = "https://uniover.app/problems/";
    private const string ValidationType = TypeBase + "validation-failed";
    private const string ValidationTitle = "Um ou mais campos são inválidos.";

    private static readonly Dictionary<string, Func<IResult>> Factories = new(StringComparer.Ordinal)
    {
        [nameof(IdentityProblems.MissingClientHeader)] = IdentityProblems.MissingClientHeader,
        [nameof(IdentityProblems.InvalidDeviceKey)] = IdentityProblems.InvalidDeviceKey,
        [nameof(IdentityProblems.InvalidCredentials)] = IdentityProblems.InvalidCredentials,
        [nameof(IdentityProblems.Unauthenticated)] = IdentityProblems.Unauthenticated,
        [nameof(IdentityProblems.GuestPausedUnauthenticated)] = IdentityProblems.GuestPausedUnauthenticated,
        [nameof(IdentityProblems.Locked)] = () => IdentityProblems.Locked(new DefaultHttpContext().Response, TimeSpan.FromMinutes(1)),
        [nameof(IdentityProblems.StepUpFailed)] = IdentityProblems.StepUpFailed,
        [nameof(IdentityProblems.InvalidPassword)] = IdentityProblems.InvalidPassword,
        [nameof(IdentityProblems.NoPasskey)] = IdentityProblems.NoPasskey,
        [nameof(IdentityProblems.LastPasskey)] = IdentityProblems.LastPasskey,
        [nameof(IdentityProblems.QrSessionAlreadyOpen)] = IdentityProblems.QrSessionAlreadyOpen,
        [nameof(IdentityProblems.PasskeyRegistrationFailed)] = IdentityProblems.PasskeyRegistrationFailed,
        [nameof(IdentityProblems.InviteInvalid)] = IdentityProblems.InviteInvalid,
        [nameof(IdentityProblems.EmailUnavailable)] = IdentityProblems.EmailUnavailable,
        [nameof(IdentityProblems.TooManyInvites)] = IdentityProblems.TooManyInvites,
        [nameof(IdentityProblems.InviteTvsNeedModule)] = IdentityProblems.InviteTvsNeedModule,
        [nameof(IdentityProblems.InviteTvUnavailable)] = IdentityProblems.InviteTvUnavailable,
        [nameof(IdentityProblems.TooManyInviteTvs)] = IdentityProblems.TooManyInviteTvs,
        [nameof(IdentityProblems.InviteNotPending)] = IdentityProblems.InviteNotPending,
        [nameof(IdentityProblems.PersonProtected)] = IdentityProblems.PersonProtected,
        [nameof(IdentityProblems.PersonBlocked)] = IdentityProblems.PersonBlocked,
        [nameof(IdentityProblems.PermissionNotHeld)] = IdentityProblems.PermissionNotHeld,
        [nameof(IdentityProblems.UsageNoMinutes)] = IdentityProblems.UsageNoMinutes,
        [nameof(IdentityProblems.GuestRevoked)] = IdentityProblems.GuestRevoked,
        [nameof(IdentityProblems.PermissionsConflict)] = IdentityProblems.PermissionsConflict,
        [nameof(IdentityProblems.InvalidPermissions)] = () => IdentityProblems.InvalidPermissions([PermissionRules.ErrorRequired]),
        [nameof(IdentityProblems.InvalidDisplayName)] = () => IdentityProblems.InvalidDisplayName(DisplayNameError.Empty),
        [nameof(IdentityProblems.QrInvalid)] = IdentityProblems.QrInvalid,
        [nameof(IdentityProblems.QrReauthRequired)] = IdentityProblems.QrReauthRequired,
        [nameof(IdentityProblems.StepUpRequired)] = () => IdentityProblems.StepUpRequired("any-action"),
        [nameof(IdentityProblems.Conflict)] = IdentityProblems.Conflict,
    };

    [Theory]
    [InlineData(nameof(IdentityProblems.GuestPausedUnauthenticated), 401, "guest-paused", "Acesso pausado.")]
    [InlineData(nameof(IdentityProblems.Locked), 429, "login-locked", "Conta temporariamente bloqueada. Tente de novo mais tarde.")]
    [InlineData(nameof(IdentityProblems.StepUpFailed), 403, "step-up-failed", "Não foi possível confirmar a ação com a passkey.")]
    [InlineData(nameof(IdentityProblems.InvalidPassword), 403, "invalid-password", "Senha incorreta.")]
    [InlineData(nameof(IdentityProblems.NoPasskey), 404, "no-passkey", "Nenhuma passkey cadastrada.")]
    [InlineData(nameof(IdentityProblems.LastPasskey), 409, "last-passkey", "Esta é a última passkey: cadastre outra antes de remover.")]
    [InlineData(nameof(IdentityProblems.QrSessionAlreadyOpen), 409, "qr-session-open", "Este navegador já tem uma sessão aberta.")]
    [InlineData(nameof(IdentityProblems.PasskeyRegistrationFailed), 400, "passkey-registration-failed", "Não foi possível cadastrar a passkey.")]
    [InlineData(nameof(IdentityProblems.InviteInvalid), 410, "invite-invalid", "Este convite não vale mais. Peça um novo a quem o enviou.")]
    [InlineData(nameof(IdentityProblems.EmailUnavailable), 409, "email-unavailable", "Este e-mail não pode ser usado. Escolha outro.")]
    [InlineData(nameof(IdentityProblems.TooManyInvites), 409, "too-many-invites", "Há convites pendentes demais. Revogue algum antes de criar outro.")]
    [InlineData(nameof(IdentityProblems.InviteTvsNeedModule), 400, "invite-tvs-need-module", "Para compartilhar uma TV, o convite precisa dar acesso ao módulo da TV.")]
    [InlineData(nameof(IdentityProblems.InviteTvUnavailable), 400, "invite-tv-unavailable", "Uma das TVs escolhidas não pode ser compartilhada. Atualize a lista e escolha de novo.")]
    [InlineData(nameof(IdentityProblems.InviteNotPending), 409, "invite-not-pending", "Este convite já foi aceito: revogue a conta do convidado.")]
    [InlineData(nameof(IdentityProblems.PersonProtected), 403, "person-protected", "Só o dono pode mudar esta conta.")]
    [InlineData(nameof(IdentityProblems.PersonBlocked), 409, "person-blocked", "Esta conta está sem acesso.")]
    [InlineData(nameof(IdentityProblems.PermissionNotHeld), 403, "permission-not-held", "Você só pode dar as permissões que você tem.")]
    [InlineData(nameof(IdentityProblems.UsageNoMinutes), 409, "usage-no-minutes", "Esta pessoa não tem limite de minutos hoje.")]
    [InlineData(nameof(IdentityProblems.GuestRevoked), 409, "guest-revoked", "O acesso deste convidado foi revogado.")]
    [InlineData(nameof(IdentityProblems.PermissionsConflict), 409, "permissions-conflict", "As permissões acabaram de ser alteradas por outra requisição. Tente de novo.")]
    [InlineData(nameof(IdentityProblems.QrInvalid), 410, "qr-invalid", "Este QR não vale mais. Peça um novo na tela do computador.")]
    [InlineData(nameof(IdentityProblems.QrReauthRequired), 403, "qr-reauth-required", "Digite a sua senha para confirmar a entrada.")]
    [InlineData(nameof(IdentityProblems.StepUpRequired), 403, "step-up-required", "Esta ação precisa da confirmação com a passkey.")]
    [InlineData(nameof(IdentityProblems.Conflict), 409, "refresh-conflict", "A sessão não foi renovada agora. Tente de novo.")]
    public void TypedProblemHasStableStatusTypeAndTitle(string factory, int status, string type, string title)
    {
        var problem = Create(factory);

        Assert.Equal(status, problem.StatusCode);
        Assert.Equal(TypeBase + type, problem.ProblemDetails.Type);
        Assert.Equal(title, problem.ProblemDetails.Title);
    }

    // No module type here: the API's ProblemDetails customization assigns the generic one when the response is written.
    [Theory]
    [InlineData(nameof(IdentityProblems.InvalidCredentials), "E-mail ou senha inválidos.")]
    [InlineData(nameof(IdentityProblems.Unauthenticated), "Sessão inválida ou expirada.")]
    public void UnauthorizedProblemCarriesNoModuleType(string factory, string title)
    {
        var problem = Create(factory);

        Assert.Equal(StatusCodes.Status401Unauthorized, problem.StatusCode);
        Assert.False(problem.ProblemDetails.Type?.StartsWith(ProblemDetailsExtensions.TypeBase, StringComparison.Ordinal) ?? false);
        Assert.Equal(title, problem.ProblemDetails.Title);
    }

    [Theory]
    [InlineData(nameof(IdentityProblems.MissingClientHeader), "X-UniOver-Client")]
    [InlineData(nameof(IdentityProblems.InvalidDeviceKey), "X-UniOver-Device-Key")]
    [InlineData(nameof(IdentityProblems.TooManyInviteTvs), "tvIds")]
    [InlineData(nameof(IdentityProblems.InvalidPermissions), "permissions")]
    [InlineData(nameof(IdentityProblems.InvalidDisplayName), "displayName")]
    public void ValidationProblemNamesTheInvalidField(string factory, string field)
    {
        var problem = Create(factory);

        Assert.Equal(StatusCodes.Status400BadRequest, problem.StatusCode);
        Assert.Equal(ValidationType, problem.ProblemDetails.Type);
        Assert.Equal(ValidationTitle, problem.ProblemDetails.Title);
        var validation = Assert.IsType<HttpValidationProblemDetails>(problem.ProblemDetails);
        Assert.Equal(field, Assert.Single(validation.Errors).Key);
    }

    [Fact]
    public void EveryProblemFactoryIsCovered()
    {
        var declared = typeof(IdentityProblems)
            .GetMethods(BindingFlags.Public | BindingFlags.Static)
            .Where(method => method.ReturnType == typeof(IResult))
            .Select(method => method.Name);

        Assert.Equal(declared.Order(StringComparer.Ordinal), Factories.Keys.Order(StringComparer.Ordinal));
    }

    private static ProblemHttpResult Create(string factory) => Assert.IsType<ProblemHttpResult>(Factories[factory]());
}
