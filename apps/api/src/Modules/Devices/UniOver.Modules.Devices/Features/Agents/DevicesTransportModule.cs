using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.BuildingBlocks.Messaging;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Adapters;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Contracts.Pairing;
using UniOver.Modules.Devices.Features.Events;
using UniOver.Modules.Devices.Features.Presence;
using UniOver.Modules.Devices.Features.PrelogonAccess;
using UniOver.Modules.Devices.Features.PresenceService;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Ports;
using UniOver.SharedKernel;

namespace UniOver.Modules.Devices.Features.Agents;

/// <summary>
/// Registro do núcleo do transporte do agente (as extensões do <c>DevicesModule</c> pertencem ao pareamento; estas são
/// do transporte). O adaptador do WebSocket tem as suas próprias extensões no projeto dele: o núcleo não o conhece.
/// </summary>
public static class DevicesTransportModule
{
    public static IServiceCollection AddDevicesTransport(this IServiceCollection services, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(configuration);

        services.AddOptions<DevicesTransportOptions>()
            .Bind(configuration.GetSection(DevicesTransportOptions.SectionName))
            .Validate(DevicesTransportOptions.IsValid, "Modules:Devices:Transport tem valor fora do permitido (tempos e limites devem ser positivos).")
            .Validate<IOptions<HostOptions>>(
                (transport, host) => transport.StopLimit <= host.Value.ShutdownTimeout,
                "Modules:Devices:Transport: a soma das esperas do desligamento passa do prazo do host (HostOptions.ShutdownTimeout).")
            .ValidateOnStart();

        // O mesmo relógio para o envelope de saída e para os prazos: nos testes o tempo falso vale para os dois.
        services.TryAddSingleton(TimeProvider.System);
        services.TryAddSingleton<IClock, TimeProviderClock>();
        services.TryAddSingleton<AgentEnvelopeValidator>();
        services.TryAddSingleton<OutboundEnvelopeFactory>();

        // A conexão viva fica em memória; o último contato e os detalhes chegam ao banco por um gravador separado.
        services.AddSingleton<InMemoryPresenceStore>();
        services.AddSingleton<IPresenceStore>(sp => sp.GetRequiredService<InMemoryPresenceStore>());
        services.AddSingleton<IAgentPresenceReader>(sp => sp.GetRequiredService<InMemoryPresenceStore>());
        services.AddSingleton<AgentPresencePersistence>();
        services.AddSingleton<INewerConnections>(sp => sp.GetRequiredService<AgentPresencePersistence>());
        services.AddSingleton(sp => new SseBroadcaster<PresenceUpdate>(
            sp.GetRequiredService<IOptions<DevicesTransportOptions>>().Value.Sse));

        services.AddSingleton<AgentConnections>();
        // A saúde de cada agente (pronto, lento, sem resposta), só em memória: a API roda numa instância só.
        services.AddSingleton<AgentHealth>();
        // Os números da paridade com o Unified Remote (Ajustes > Sistema), só em memória: o banco segue dormindo.
        services.AddSingleton<AgentParity>();
        services.AddSingleton<AgentPresenceSeeder>();
        services.AddHostedService(sp => sp.GetRequiredService<AgentPresenceSeeder>());
        services.AddSingleton<IAgentSessionCloser>(sp => sp.GetRequiredService<AgentConnections>());
        services.AddSingleton<IAgentNetwork>(sp => sp.GetRequiredService<AgentConnections>());
        services.AddSingleton<IReplyCorrelator, ReplyCorrelator>();
        services.AddSingleton<IAgentLogReports, InMemoryAgentLogReports>();
        // A chave também vale no hub, não só na descoberta. É lida quando os singletons são
        // criados; mudar Agent:Handover:Enabled exige reiniciar a API para alcançar conexões novas.
        var handoverEnabled = configuration.GetValue("Agent:Handover:Enabled", true);
        services.AddSingleton(sp => ActivatorUtilities.CreateInstance<AgentHub>(
            sp, handoverEnabled, sp.GetRequiredService<AgentHealth>(), sp.GetRequiredService<AgentParity>()));
        services.AddSingleton<AgentGateway>();
        services.AddSingleton<IAgentGateway>(sp => sp.GetRequiredService<AgentGateway>());
        services.AddHostedService<AgentTransportListener>();

        // Revogar fecha a conexão viva (o evento já existe desde o pareamento; este é outro assinante).
        services.AddScoped<IIntegrationEventHandler<AgentRevoked>, AgentRevokedSessionCloser>();

        // Serviço de presença (ADR 0025): conexões próprias, fora do hub, só em memória; revogar o agente fecha a dele também.
        services.AddSingleton<PresenceServiceStates>();
        services.AddSingleton<IPresenceSessionHandler, PresenceServiceChannel>();
        services.AddSingleton<RevokedAgentCloser>();
        services.AddScoped<IIntegrationEventHandler<AgentRevoked>, PresenceRevokedCloser>();

        // Network component of the sign-in screen (ADR 0046): channels of its own, also closed by the revocation.
        services.AddSingleton<PrelogonConnections>();
        services.AddSingleton<PrelogonChannel>();
        services.AddScoped<IIntegrationEventHandler<AgentRevoked>, PrelogonRevokedCloser>();

        // Autenticação do agente: esquema do token de dispositivo e a política que a rota de conexão declara.
        services.AddHttpContextAccessor();
        services.AddAuthentication()
            .AddScheme<AuthenticationSchemeOptions, DeviceTokenAuthentication>(DeviceAuth.Scheme, _ => { })
            .AddScheme<AuthenticationSchemeOptions, PresenceTokenAuthentication>(DeviceAuth.PresenceScheme, _ => { })
            .AddScheme<AuthenticationSchemeOptions, PrelogonCredentialAuthentication>(DeviceAuth.PrelogonScheme, _ => { });
        services.AddSingleton<IAuthorizationHandler, AgentRouteAuthorizer>();
        services.AddAuthorizationBuilder()
            .AddPolicy(DeviceAuth.AgentPolicy, policy => policy
                .AddAuthenticationSchemes(DeviceAuth.Scheme)
                .RequireAuthenticatedUser()
                .AddRequirements(new AgentRouteRequirement()))
            // Cada política conhece um esquema só: o token de presença nunca abre o canal do agente, e o contrário também.
            .AddPolicy(DeviceAuth.PresencePolicy, policy => policy
                .AddAuthenticationSchemes(DeviceAuth.PresenceScheme)
                .RequireAuthenticatedUser()
                .AddRequirements(new AgentRouteRequirement()))
            .AddPolicy(DeviceAuth.PrelogonPolicy, policy => policy
                .AddAuthenticationSchemes(DeviceAuth.PrelogonScheme)
                .RequireAuthenticatedUser()
                .AddRequirements(new AgentRouteRequirement()));
        return services;
    }

    /// <summary>Rotas do núcleo do transporte (o fluxo SSE). A rota do WebSocket vem do adaptador.</summary>
    public static IEndpointRouteBuilder MapDevicesTransport(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        var group = endpoints.MapGroup($"/api/v1/{DevicesModule.Name}");
        group.MapStreamEvents();
        return endpoints;
    }
}
