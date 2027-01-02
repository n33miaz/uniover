using UniOver.BuildingBlocks.Web;

namespace UniOver.Modules.Identity.Domain;

/// <summary>Resultado de conferir uma lista de permissões pedida (convite ou edição): a lista normalizada ou os códigos de erro.</summary>
public sealed record PermissionValidation(IReadOnlyList<string> Permissions, IReadOnlyList<string> Errors)
{
    public bool IsValid => Errors.Count == 0;
}

/// <summary>
/// Regras de uma lista de permissões concedidas: só as do catálogo (<see cref="PermissionCatalog"/>), com ao menos um
/// módulo, e toda permissão de ação precisa do módulo dela. Funções puras: a mesma conferência
/// vale para criar convite, aceitar convite e editar depois.
/// </summary>
public static class PermissionRules
{
    /// <summary>Teto de itens aceitos num pedido: o catálogo tem poucas permissões, listas enormes são abuso.</summary>
    public const int MaxRequestedItems = 32;

    public const string ErrorRequired = "permissions-required";
    public const string ErrorTooMany = "permissions-too-many";
    public const string ErrorUnknown = "permissions-unknown";
    public const string ErrorNoModule = "permissions-no-module";
    public const string ErrorMissingTvModule = "permissions-missing-tv-module";
    public const string ErrorMissingPcModule = "permissions-missing-pc-module";

    /// <summary>
    /// Ações que uma página de Pessoas anterior a elas devolve como estão, sem saber nomear: ao desligar o módulo, essa página
    /// tira o módulo e mantém a ação. Na edição, a ação já gravada que chega sem o módulo é revogada junto (ver
    /// <see cref="ValidateEdit"/>). Ação nova que a página publicada ainda não conheça entra aqui.
    /// </summary>
    private static readonly string[] KeptByOlderPages = [AccessPermissions.PcScreen, AccessPermissions.PcFiles];

    /// <summary>
    /// Modelo "só controle da TV": EXATAMENTE o que a convidada que já existe tem hoje (a TV inteira, desligar inclusive,
    /// mas sem editar atalhos, que só o dono fazia). É o padrão do convite sem lista e o que a migration concede aos
    /// convidados que já existiam; a migration tem a lista escrita à mão (uma migration aplicada não muda) e um teste
    /// compara as duas.
    /// </summary>
    public static IReadOnlyList<string> TvControlOnly { get; } =
    [
        AccessPermissions.TvModule,
        AccessPermissions.TvControl,
        AccessPermissions.TvPower,
        AccessPermissions.TvLaunch,
        AccessPermissions.TvHistory,
    ];

    /// <summary>What an account needs to use a PC and a TV of its own: the PC with its screen and the TV with what is done with it.</summary>
    public static IReadOnlyList<string> OwnDevices { get; } =
    [
        AccessPermissions.TvModule,
        AccessPermissions.TvControl,
        AccessPermissions.TvPower,
        AccessPermissions.TvLaunch,
        AccessPermissions.PcModule,
        AccessPermissions.PcScreen,
    ];

    /// <summary>
    /// Confere e normaliza: sem repetidas, na ordem do catálogo. Lista ausente ou vazia, item desconhecido (caixa e
    /// espaços contam), item nulo, lista sem nenhum módulo e ação sem o módulo dela são recusados. Nenhum erro repete o
    /// valor recebido.
    /// </summary>
    public static PermissionValidation Validate(IReadOnlyCollection<string?>? requested)
    {
        if (requested is null)
        {
            return new PermissionValidation([], [ErrorRequired]);
        }

        if (requested.Count > MaxRequestedItems)
        {
            return new PermissionValidation([], [ErrorTooMany]);
        }

        var errors = new List<string>();
        var chosen = new HashSet<string>(StringComparer.Ordinal);
        var unknown = false;
        foreach (var item in requested)
        {
            if (PermissionCatalog.IsKnown(item))
            {
                chosen.Add(item!);
            }
            else
            {
                unknown = true;
            }
        }

        if (unknown)
        {
            errors.Add(ErrorUnknown);
        }

        // Lista vazia cai aqui também: sem módulo não há acesso a nada, e retirar todo o acesso é revogar a pessoa.
        if (!chosen.Any(PermissionCatalog.IsModule))
        {
            errors.Add(ErrorNoModule);
        }

        // Um erro por módulo que falta, para a mensagem dizer qual (a tela e os arquivos do PC não são "uma permissão da TV").
        var missingModules = chosen
            .Select(AccessPermissions.RequiredModule)
            .OfType<string>()
            .Where(module => !chosen.Contains(module))
            .Distinct(StringComparer.Ordinal);
        foreach (var module in missingModules)
        {
            errors.Add(module == AccessPermissions.PcModule ? ErrorMissingPcModule : ErrorMissingTvModule);
        }

        return errors.Count > 0
            ? new PermissionValidation([], errors)
            : new PermissionValidation(InCatalogOrder(chosen), []);
    }

    /// <summary>
    /// A conferência da edição, com o que já está gravado para a pessoa: uma ação de <see cref="KeptByOlderPages"/> que chega
    /// sem o módulo dela e JÁ está gravada é a página antiga revogando o módulo, então sai da lista (e da conta) em vez de
    /// recusar tudo. Nada é concedido a mais: só se tira item do pedido. Conceder essa ação sem o módulo, ou qualquer outra
    /// ação sem o módulo, segue recusado por <see cref="Validate"/>.
    /// </summary>
    public static PermissionValidation ValidateEdit(IReadOnlyCollection<string?>? requested, IReadOnlyCollection<string> stored)
    {
        ArgumentNullException.ThrowIfNull(stored);

        if (requested is null || requested.Count > MaxRequestedItems)
        {
            return Validate(requested);
        }

        var revokedByOlderPage = requested
            .Where(p => p is not null
                && KeptByOlderPages.Contains(p, StringComparer.Ordinal)
                && stored.Contains(p, StringComparer.Ordinal)
                && !requested.Contains(AccessPermissions.RequiredModule(p), StringComparer.Ordinal))
            .ToHashSet(StringComparer.Ordinal);
        return Validate([.. requested.Where(p => p is null || !revokedByOlderPage.Contains(p))]);
    }

    /// <summary>
    /// Se a lista recusada por <see cref="Validate"/> ainda pode ser aceita por <see cref="ValidateEdit"/>: só quando o
    /// único erro é a falta do módulo de uma ação de <see cref="KeptByOlderPages"/> (se já faltou qualquer módulo, tirar
    /// a ação órfã continua sem módulo). A edição então decide depois de ler o que está gravado; qualquer outro erro já é
    /// a resposta.
    /// </summary>
    public static bool MayBeRevocationFromOlderPage(PermissionValidation result)
    {
        ArgumentNullException.ThrowIfNull(result);
        return result.Errors is [ErrorMissingPcModule];
    }

    /// <summary>
    /// As permissões que valem de fato a partir do que está gravado: só as do catálogo e só as de ação cujo módulo
    /// também está gravado. É a segunda trava (a primeira é a conferência ao gravar): uma linha editada à mão no banco
    /// não concede uma ação sem o módulo dela.
    /// </summary>
    public static IReadOnlyList<string> Effective(IEnumerable<string> stored)
    {
        ArgumentNullException.ThrowIfNull(stored);

        var known = stored.Where(PermissionCatalog.IsKnown).ToHashSet(StringComparer.Ordinal);
        known.RemoveWhere(p => AccessPermissions.RequiredModule(p) is { } module && !known.Contains(module));
        return InCatalogOrder(known);
    }

    private static string[] InCatalogOrder(HashSet<string> set) => [.. PermissionCatalog.All.Where(set.Contains)];
}
