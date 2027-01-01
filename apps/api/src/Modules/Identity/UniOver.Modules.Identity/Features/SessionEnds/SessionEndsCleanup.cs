using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Persistence;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.Modules.Identity.Features.SessionEnds;

/// <summary>Removes the daily counts past the retention, in the daily wake-up of the retention service (no new clock).</summary>
internal static class SessionEndsCleanup
{
    public const string JobName = "identity.session_ends";

    public static async Task<long> RunAsync(
        IdentityDbContext db, SessionEndsOptions options, TimeProvider time, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(options);
        ArgumentNullException.ThrowIfNull(time);

        var cutoff = DateOnly.FromDateTime(time.GetUtcNow().UtcDateTime).AddDays(-options.RetentionDays);
        return await db.SessionEnds.Where(e => e.Day < cutoff).ExecuteDeleteAsync(cancellationToken);
    }
}

internal static class SessionEndsRegistration
{
    public static IServiceCollection AddSessionEnds(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        services.AddSingleton<SessionEndCounter>();
        services.AddSingleton<IHostedService, SessionEndCountWorker>();
        services.AddScoped<SessionEndsHandler>();
        services.AddSingleton(new AuditPurgeJob(
            SessionEndsCleanup.JobName,
            (provider, cancellationToken) => SessionEndsCleanup.RunAsync(
                provider.GetRequiredService<IdentityDbContext>(),
                provider.GetRequiredService<IOptions<IdentityModuleOptions>>().Value.SessionEnds,
                provider.GetRequiredService<TimeProvider>(),
                cancellationToken)));
        return services;
    }
}
