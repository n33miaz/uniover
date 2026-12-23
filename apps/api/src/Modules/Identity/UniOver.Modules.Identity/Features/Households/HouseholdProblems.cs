using Microsoft.AspNetCore.Http;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.Households;

internal static class HouseholdProblems
{
    public static IResult InvalidName() =>
        ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]>
        {
            ["name"] = [$"Informe um nome de até {Household.NameMaxLength} caracteres, sem caracteres invisíveis."],
        });

    public static IResult For(HouseholdStatus status) => status switch
    {
        HouseholdStatus.NotFound => TypedResults.NotFound(),
        HouseholdStatus.NotAllowed => Problem(
            StatusCodes.Status403Forbidden, "household-not-allowed", "Esta conta não pode participar de uma família."),
        HouseholdStatus.NotOwner => Problem(
            StatusCodes.Status403Forbidden, "household-owner-only", "Só o dono da família pode fazer isso."),
        HouseholdStatus.AlreadyInHousehold => Problem(
            StatusCodes.Status409Conflict, "household-already-in", "Esta conta já está em uma família."),
        HouseholdStatus.Full => Problem(StatusCodes.Status409Conflict, "household-full", "Esta família já está completa."),
        HouseholdStatus.TooManyInvites => IdentityProblems.TooManyInvites(),
        HouseholdStatus.OwnerMustStay => Problem(
            StatusCodes.Status409Conflict, "household-owner-must-stay", "Passe a família para outra pessoa ou apague a família antes de sair."),
        HouseholdStatus.InviteInvalid => Problem(
            StatusCodes.Status410Gone, "household-invite-invalid", "Este convite não vale mais. Peça outro a quem te convidou."),
        _ => throw new ArgumentOutOfRangeException(nameof(status), status, "Not a refusal."),
    };

    private static IResult Problem(int statusCode, string type, string title) =>
        Results.Problem(statusCode: statusCode, title: title, type: ProblemDetailsExtensions.TypeBase + type);
}
