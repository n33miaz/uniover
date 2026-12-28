using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Persistence;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Vacuum.Audit;
using UniOver.Modules.Vacuum.Features;
using UniOver.Modules.Vacuum.Persistence;
using UniOver.SharedKernel.Audit;

namespace UniOver.Modules.Vacuum;

/// <summary>
/// The robot vacuums of each account: a name and the hash that the app calculates. The key of a robot and its id at the maker never come
/// here (ADR 0059). Off by default.
/// </summary>
public static class VacuumModule
{
    public const string Name = "vacuum";

    public static IServiceCollection AddVacuumModule(this IServiceCollection services, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(configuration);

        services.TryAddSingleton(TimeProvider.System);
        services.AddModuleDbContext<VacuumDbContext>(configuration, VacuumDbContext.SchemaName, typeof(VacuumDbContext).Assembly);
        services.AddOptions<VacuumModuleOptions>().Bind(configuration.GetSection(VacuumModuleOptions.SectionName));
        services.AddScoped<VacuumRobots>();

        // Also with the module off: what was kept while it was on still leaves with the account and at the end of its time.
        services.AddScoped<IUserAccessListener, VacuumAccountListener>();
        services.AddAuditPurge<VacuumDbContext>(configuration, VacuumDbContext.SchemaName, "purge_audit", AuditRetentionPolicy.SecurityDays);
        if (configuration.GetSection(VacuumModuleOptions.SectionName).GetValue<bool>(nameof(VacuumModuleOptions.Enabled)))
        {
            // With the module off the page of activities does not name it.
            services.AddScoped<IAuditSource, VacuumAuditSource>();
        }

        return services;
    }

    public static IEndpointRouteBuilder MapVacuumEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        var prefix = $"/api/v1/{Name}";
        if (endpoints.ServiceProvider.GetRequiredService<IOptions<VacuumModuleOptions>>().Value.Enabled)
        {
            endpoints.MapGroup(prefix).MapVacuum();
        }
        else
        {
            // Without this a POST would fall in the 405 of the fallback route, which only takes reads.
            endpoints.Map(prefix + "/{**path}", () => Results.NotFound()).AllowAnonymous().ExcludeFromDescription();
        }

        return endpoints;
    }
}
