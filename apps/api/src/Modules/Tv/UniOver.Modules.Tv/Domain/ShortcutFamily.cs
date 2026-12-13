namespace UniOver.Modules.Tv.Domain;

/// <summary>Reconhece restos de uma TV de outra família sem remover aplicativos ainda instalados.</summary>
internal static class ShortcutFamily
{
    /// <summary>Tipos de TV que o agente declara por <c>tv.kind.*</c>, na ordem de preferência.</summary>
    public static readonly string[] Kinds = ["android", "samsung", "roku"];

    /// <summary>O tipo declarado pelo agente (<c>tv.kind.android</c>, <c>samsung</c> ou <c>roku</c>); sem nenhum, <c>null</c>.</summary>
    public static string? KindOf(IEnumerable<string>? capabilities)
    {
        var declared = capabilities?.ToHashSet(StringComparer.Ordinal) ?? [];
        return Kinds.FirstOrDefault(kind => declared.Contains($"tv.kind.{kind}"));
    }

    /// <summary>A família pela forma do pacote: <c>samsung.app.*</c> e <c>roku.app.*</c> são apelidos do agente.</summary>
    public static string KindOfPackage(string package) =>
        package.StartsWith("samsung.app.", StringComparison.Ordinal) ? "samsung"
        : package.StartsWith("roku.app.", StringComparison.Ordinal) ? "roku"
        : "android";

    public static bool IsForeignUninstalled(Shortcut shortcut, IReadOnlyCollection<string> capabilities)
    {
        if (shortcut.Installed) return false;
        // Sem um tipo só (nenhum ou mais de um), apagar um app pela forma do pacote seria arriscado.
        var declared = Kinds.Where(kind => capabilities.Contains($"tv.kind.{kind}")).ToList();
        return declared.Count == 1 && KindOfPackage(shortcut.Package) != declared[0];
    }
}
