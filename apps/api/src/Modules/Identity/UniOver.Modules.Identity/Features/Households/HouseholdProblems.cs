using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.HttpResults;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.Households;

internal static class HouseholdProblems
{
    public static IResult InvalidName() =>
        Invalid("name", $"Informe um nome de até {Household.NameMaxLength} caracteres, sem caracteres invisíveis.");

    public static IResult For(HouseholdStatus status) => status switch
    {
        HouseholdStatus.NotFound => TypedResults.NotFound(),
        HouseholdStatus.NotAllowed => Problem(
            StatusCodes.Status403Forbidden, "household-not-allowed", "Esta conta não pode participar de uma família."),
        HouseholdStatus.AlreadyInHousehold => Problem(
            StatusCodes.Status409Conflict, "household-already-in", "Esta conta já está nesta família."),
        HouseholdStatus.TooManyHouseholds => Problem(
            StatusCodes.Status409Conflict, "household-too-many", "Esta conta já está em famílias demais. Saia de uma antes."),
        HouseholdStatus.Full => Problem(StatusCodes.Status409Conflict, "household-full", "Esta família já está completa."),
        HouseholdStatus.TooManyInvites => IdentityProblems.TooManyInvites(),
        HouseholdStatus.OwnerMustStay => Problem(
            StatusCodes.Status409Conflict, "household-owner-must-stay", "Esta família é sua. Para sair, apague a família."),
        HouseholdStatus.TooManyShares => Problem(
            StatusCodes.Status409Conflict, "household-too-many-shares", "Há coisas demais nesta família. Tire alguma antes."),
        HouseholdStatus.ExtendLimit => Problem(
            StatusCodes.Status409Conflict, "household-extend-limit", "O prazo já está no máximo. Escolha outro prazo."),
        HouseholdStatus.TooManyNewAccounts => Problem(
            StatusCodes.Status409Conflict, "household-new-accounts-limit", "Este convite não cria contas novas. Entre com uma conta que já existe."),
        HouseholdStatus.EmailUnavailable => IdentityProblems.EmailUnavailable(),
        HouseholdStatus.ConfirmationRequired => IdentityProblems.StepUpRequired(StepUpActions.HouseholdManage),
        HouseholdStatus.InvalidKind => Invalid("kind", "Escolha entre família e convidado."),
        HouseholdStatus.InvalidLength => Invalid("length", "Escolha um prazo da lista."),
        HouseholdStatus.InvalidShares => Invalid("shares", "Escolha só o que é seu."),
        HouseholdStatus.InviteInvalid => Problem(
            StatusCodes.Status410Gone, "household-invite-invalid", "Este convite não vale mais. Peça outro a quem te convidou."),
        _ => throw new ArgumentOutOfRangeException(nameof(status), status, "Not a refusal."),
    };

    private static ProblemHttpResult Invalid(string field, string message) =>
        ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]> { [field] = [message] });

    private static IResult Problem(int statusCode, string type, string title) =>
        Results.Problem(statusCode: statusCode, title: title, type: ProblemDetailsExtensions.TypeBase + type);
}
