using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Domain;

namespace UniOver.Modules.Tv.Features.Tvs;

internal sealed partial class ManageTvsHandler
{
    /// <summary>As últimas limpezas desta TV, da mais nova para a mais antiga; <c>null</c> se a TV não existe.</summary>
    public async Task<TvCleanupReportsResponse?> CleanupReportsAsync(Guid id, CancellationToken cancellationToken)
    {
        if (!await db.Tvs.AnyAsync(t => t.Id == id, cancellationToken))
        {
            return null;
        }

        var rows = await db.CleanupReports.AsNoTracking().Where(r => r.TvId == id)
            .OrderByDescending(r => r.StartedAt).Take(_cleanupReportsShown).ToListAsync(cancellationToken);
        return new TvCleanupReportsResponse([.. rows.Select(r => new TvCleanupReportItem(
            r.Kind, r.Trigger, r.StartedAt, r.DurationMs, r.MemoryBeforeMb, r.MemoryAfterMb, r.ClosedApps,
            PackagesOf(r.AppsClosed), r.BackgroundProcesses, r.SessionOpenMs, r.Result, r.Reason))]);
    }

    public async Task<TvFocusCatalogResponse?> FocusCatalogAsync(Guid id, CancellationToken cancellationToken)
    {
        var tv = await db.Tvs.AsNoTracking().SingleOrDefaultAsync(t => t.Id == id, cancellationToken);
        return tv is null ? null : new TvFocusCatalogResponse(tv.FocusCatalog(), ConfiguredTv.DefaultFocusPackages, tv.FocusPackages is not null);
    }

    public async Task<TvAppsResponse?> AppsAsync(Guid id, CancellationToken cancellationToken)
    {
        if (!await db.Tvs.AnyAsync(t => t.Id == id, cancellationToken)) return null;
        var apps = await db.Shortcuts.AsNoTracking().Where(s => s.TvId == id && s.Installed)
            .OrderBy(s => s.CustomLabel ?? s.TvLabel ?? s.Package)
            .Select(s => new TvAppOption(s.Package, s.CustomLabel ?? s.TvLabel ?? s.Package)).ToListAsync(cancellationToken);
        // A lista de bloqueio é a mesma que SetLightSettings aplica: o que não pode ser restringido nem é oferecido.
        return new TvAppsResponse([.. apps.Where(a => ConfiguredTv.CanRestrictInBackground(a.Package))]);
    }

    private const int _cleanupReportsShown = 10;

    private static string[] PackagesOf(string json)
    {
        try
        {
            return System.Text.Json.JsonSerializer.Deserialize<string[]>(json) ?? [];
        }
        catch (System.Text.Json.JsonException)
        {
            return [];
        }
    }
}
