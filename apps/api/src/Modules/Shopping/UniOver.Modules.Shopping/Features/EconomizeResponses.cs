using UniOver.Modules.Shopping.Infrastructure;

namespace UniOver.Modules.Shopping.Features;

/// <summary>Quanto está livre até o salário, em centavos, como o Economize calcula. <c>FreeCents</c> nulo: não sabe.</summary>
internal sealed record EconomizeFreeResponse(
    bool SalaryKnown,
    DateOnly? SalaryDate,
    int? DaysUntilSalary,
    long? ExpectedSalaryCents,
    long? CommittedBeforeSalaryCents,
    long? CommittedAfterSalaryCents,
    long? FreeCents);

/// <summary>
/// O conselho do Economize para a ida ao mercado. Sem <c>Available</c>, <c>Reason</c> diz por quê. <c>GeneratedAt</c> é
/// quando o Economize o calculou (a resposta pode ter até dez minutos).
/// </summary>
internal sealed record EconomizeAdviceResponse(
    bool Available,
    string? Reason,
    DateTimeOffset? GeneratedAt,
    string? Status,
    DateOnly? BestDay,
    string? BestDayWeekday,
    EconomizeFreeResponse? Free)
{
    public static EconomizeAdviceResponse Missing(string reason) => new(false, reason, null, null, null, null, null);

    public static EconomizeAdviceResponse From(EconomizeAdvice advice) =>
        new(
            true,
            null,
            advice.GeneratedAt,
            advice.Status,
            advice.BestDay,
            advice.BestDayWeekday,
            advice.Free is { } free
                ? new EconomizeFreeResponse(
                    free.SalaryKnown,
                    free.SalaryDate,
                    free.DaysUntilSalary,
                    free.ExpectedSalaryCents,
                    free.CommittedBeforeSalaryCents,
                    free.CommittedAfterSalaryCents,
                    free.FreeCents)
                : null);
}

/// <summary>
/// A importação das compras do Economize no grupo de quem chama. <c>Imported</c>: compras novas; <c>Existing</c>: já
/// trazidas antes; <c>Ignored</c>: abertas, de outra pessoa da casa ou ilegíveis. <c>Error</c> só quando parou antes do fim.
/// </summary>
internal sealed record EconomizeImportStatusResponse(bool Running, bool Finished, int Imported, int Existing, int Ignored, string? Error)
{
    public static readonly EconomizeImportStatusResponse Idle = new(false, false, 0, 0, 0, null);
}
