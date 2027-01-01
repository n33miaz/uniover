using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Persistence;
using UniOver.Modules.Climate.Features;
using UniOver.Modules.Climate.Infrastructure;
using UniOver.Modules.Climate.Persistence;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.Modules.Climate;

/// <summary>
/// Clima: os aparelhos de ar-condicionado da própria pessoa e os que ela recebe da família, pela nuvem oficial do fabricante e com o
/// token de quem os conectou. Sem serviço de fundo nem consulta periódica: uma chamada só sai quando alguém abre a tela ou manda um
/// comando. Ligado no <c>appsettings.json</c> do Host.
/// </summary>
public static class ClimateModule
{
    public const string Name = "climate";

    public static IServiceCollection AddClimateModule(this IServiceCollection services, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(configuration);

        services.TryAddSingleton(TimeProvider.System);
        services.AddModuleDbContext<ClimateDbContext>(configuration, ClimateDbContext.SchemaName, typeof(ClimateDbContext).Assembly);
        services.AddOptions<ClimateModuleOptions>()
            .Bind(configuration.GetSection(ClimateModuleOptions.SectionName))
            .Validate<IHostEnvironment>(
                ClimateModuleOptions.IsValid,
                "Modules:Climate tem valor fora do permitido (TokenKey são 32 bytes em base64 e o provedor simulado só vale em Development e Testing).")
            .ValidateOnStart();

        services.AddHttpClient<ThinqClimateProvider>(ThinqClimateProvider.Name, ThinqClimateProvider.Configure)
            // O endereço é fixo no código: um redirecionamento não leva o token para outro lugar.
            .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { AllowAutoRedirect = false })
            // O caminho da chamada tem o id do aparelho no fabricante: além dos cabeçalhos, ele também fica fora do log.
            .RedactLoggedHeaders(_ => true)
            .RemoveAllLoggers();
        services.AddSingleton<SimulatedClimateProvider>();
        services.AddScoped<IClimateProvider>(sp =>
            sp.GetRequiredService<IOptions<ClimateModuleOptions>>().Value.Provider == ClimateProviderKind.Simulated
                ? sp.GetRequiredService<SimulatedClimateProvider>()
                : sp.GetRequiredService<ThinqClimateProvider>());
        services.AddSingleton<ClimateKeyMemory>();
        services.AddScoped<ClimateTokenKeys>();
        services.AddSingleton<ClimateAccounts>();
        services.AddScoped<ClimateFamily>();
        services.AddScoped<ClimateService>();
        services.AddScoped<IClimateEnergyProvider>(sp =>
            sp.GetRequiredService<IOptions<ClimateModuleOptions>>().Value.Provider == ClimateProviderKind.Simulated
                ? new SimulatedClimateEnergy()
                : sp.GetRequiredService<ThinqClimateProvider>());
        services.AddScoped<ClimateEnergy>();
        services.AddScoped<IUserAccessListener, ClimateAccountListener>();
        if (configuration.GetSection(ClimateModuleOptions.SectionName).GetValue<bool>(nameof(ClimateModuleOptions.Enabled)))
        {
            // With the module off there is nothing to give. Without this line nobody receives a unit.
            services.AddScoped<IShareableThings, ClimateThings>();
        }

        return services;
    }

    public static IEndpointRouteBuilder MapClimateEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        var prefix = $"/api/v1/{Name}";
        if (endpoints.ServiceProvider.GetRequiredService<IOptions<ClimateModuleOptions>>().Value.Enabled)
        {
            endpoints.MapGroup(prefix).MapClimate();
        }
        else
        {
            // Sem isto um PUT ou POST cairia no 405 da rota de reserva, que só aceita leitura.
            endpoints.Map(prefix + "/{**path}", () => Results.NotFound()).AllowAnonymous().ExcludeFromDescription();
        }

        return endpoints;
    }
}
