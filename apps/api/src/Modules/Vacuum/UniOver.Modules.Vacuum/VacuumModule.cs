using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Messaging;
using UniOver.BuildingBlocks.Persistence;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Contracts.Pairing;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Vacuum.Adapters;
using UniOver.Modules.Vacuum.Audit;
using UniOver.Modules.Vacuum.Features;
using UniOver.Modules.Vacuum.Persistence;
using UniOver.SharedKernel.Audit;

namespace UniOver.Modules.Vacuum;

/// <summary>
/// The robot vacuums of each account and the ones it receives from the family: a name and the hash that the app calculates, and the PCs of
/// the holder that keep their keys and command them. The
/// key of a robot only passes sealed, and its id at the maker never comes here (ADR 0059). The <c>appsettings.json</c> of the Host turns it on.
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
        services.AddIdempotencyStore<VacuumDbContext>();
        services.AddScoped<IIdempotencyGateway<VacuumDbContext>, VacuumIdempotencyGateway>();
        services.AddScoped<VacuumFamily>();
        services.AddScoped<VacuumRobots>();
        services.AddScoped<VacuumCarriers>();
        services.AddScoped<VacuumPcs>();
        services.AddSingleton<VacuumPcTurns>();
        services.AddSingleton<VacuumReplies>();
        services.AddSingleton<IAgentMessageHandler>(sp => sp.GetRequiredService<VacuumReplies>());
        services.AddSingleton<VacuumKeeper>();
        services.AddSingleton<IAgentPresenceListener>(sp => sp.GetRequiredService<VacuumKeeper>());

        // Also with the module off: what was kept while it was on still leaves with the account and at the end of its time.
        services.AddScoped<IUserAccessListener, VacuumAccountListener>();
        services.AddScoped<IIntegrationEventHandler<AgentRevoked>, VacuumAgentRevokedHandler>();
        services.AddAuditPurge<VacuumDbContext>(configuration, VacuumDbContext.SchemaName, "purge_audit", AuditRetentionPolicy.SecurityDays);
        var options = configuration.GetSection(VacuumModuleOptions.SectionName).Get<VacuumModuleOptions>() ?? new VacuumModuleOptions();
        if (options.Enabled)
        {
            // With the module off the page of activities does not name it.
            services.AddScoped<IAuditSource, VacuumAuditSource>();
        }

        if (options is { Enabled: true, Family: true })
        {
            // Without this line there is nothing to give and nobody receives a robot.
            services.AddScoped<IShareableThings, VacuumThings>();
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
