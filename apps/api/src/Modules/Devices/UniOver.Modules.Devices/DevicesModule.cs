using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Messaging;
using UniOver.BuildingBlocks.Persistence;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Adapters;
using UniOver.Modules.Devices.Audit;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Contracts.Pairing;
using UniOver.Modules.Devices.Contracts.PcControl;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.ApprovePairing;
using UniOver.Modules.Devices.Features.Beacons;
using UniOver.Modules.Devices.Features.ClientEvents;
using UniOver.Modules.Devices.Features.ConnectByCode;
using UniOver.Modules.Devices.Features.ConnectSessions;
using UniOver.Modules.Devices.Features.DenyPairing;
using UniOver.Modules.Devices.Features.Diagnostics;
using UniOver.Modules.Devices.Features.GetModuleInfo;
using UniOver.Modules.Devices.Features.ListAgents;
using UniOver.Modules.Devices.Features.Outages;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Features.PcSharing;
using UniOver.Modules.Devices.Features.PcUsageTime;
using UniOver.Modules.Devices.Features.PollPairing;
using UniOver.Modules.Devices.Features.PrelogonAccess;
using UniOver.Modules.Devices.Features.PresenceService;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Features.RemoteIce;
using UniOver.Modules.Devices.Features.RenameAgent;
using UniOver.Modules.Devices.Features.RevokeAgent;
using UniOver.Modules.Devices.Features.StartPairing;
using UniOver.Modules.Devices.Features.Tokens;
using UniOver.Modules.Devices.Features.UnlockApproval;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;
using UniOver.SharedKernel.Audit;
using UniOver.SharedKernel.Usage;

namespace UniOver.Modules.Devices;

public static class DevicesModule
{
    public const string Name = "devices";

    public static IServiceCollection AddDevicesModule(this IServiceCollection services, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(configuration);

        var version = configuration.GetSection(DevicesModuleOptions.SectionName)["Version"] ?? "0.0.0";

        services.AddOptions<DevicesModuleOptions>()
            .Bind(configuration.GetSection(DevicesModuleOptions.SectionName))
            .Validate(DevicesModuleOptions.IsValid, "Modules:Devices tem valor fora do permitido (tempos e limites devem ser positivos).")
            .ValidateOnStart();

        services.TryAddSingleton(TimeProvider.System);
        services.AddModuleDbContext<DevicesDbContext>(
            configuration, DevicesDbContext.SchemaName, typeof(DevicesDbContext).Assembly);

        // Aprovações e revogações podem ser reenviadas pela fila offline; as chaves ficam no schema devices.
        services.AddIdempotencyStore<DevicesDbContext>();
        services.AddScoped<IIdempotencyGateway<DevicesDbContext>, DevicesIdempotencyGateway>();

        // Eventos pela outbox do schema devices. Os dois tipos precisam estar registrados para o despachante
        // reconhecê-los; só a revogação tem assinante (o cache de tokens).
        services.AddModuleOutbox<DevicesDbContext>(Name);
        services.AddIntegrationEvent<AgentPaired>(AgentPaired.EventType);
        services.AddIntegrationEvent<AgentRevoked>(AgentRevoked.EventType);
        services.AddIntegrationEvent<AgentReplaced>(AgentReplaced.EventType);
        services.AddScoped<IIntegrationEventHandler<AgentRevoked>, AgentRevokedCacheInvalidator>();

        // O uso do canal direto com o escopo da TV: quem assina é o módulo TV (a trilha dele). A cópia na outbox sai pela retenção diária.
        services.AddIntegrationEvent<TvDirectUsed>(TvDirectUsed.EventType);
        services.AddTvDirectUsedRetention();

        // Leitura dos agentes pareados para quem precisa escolher ou conferir um (hoje, a TV), pelo Contracts.
        services.AddScoped<IAgentDirectory, EfAgentDirectory>();

        services.AddSingleton<IDeviceTokenCache, InMemoryDeviceTokenCache>();
        services.AddSingleton<IDeviceTokenAttemptGuard, InMemoryDeviceTokenAttemptGuard>();
        services.AddScoped<IDeviceTokenValidator, DeviceTokenValidator>();
        services.AddScoped<IPresenceTokenValidator, PresenceTokenValidator>();
        services.AddScoped<PresenceTokenHandler>();
        services.AddScoped<PairingAuditWriter>();

        // Auditoria: o pareamento é uma fonte da trilha do administrador. A retenção roda no banco; a aplicação só chama a função.
        services.AddScoped<IAuditSource, DevicesAuditSource>();
        services.AddAuditPurge<DevicesDbContext>(
            configuration, DevicesDbContext.SchemaName, "purge_audit", AuditRetentionPolicy.SecurityDays);

        // A API pode retirar a capacidade da descoberta de uma vez, sem publicar código novo. O
        // agente então não declara `agent.handover.v1` e o supervisor usa a troca de reserva.
        // A chave é lida na criação dos singletons: para desligá-la ou religá-la é preciso
        // reiniciar a API; recarregar a configuração não altera sessões nem serviços já criados.
        var handoverEnabled = configuration.GetValue("Agent:Handover:Enabled", true);
        services.AddSingleton(sp => new GetModuleInfoHandler(
            version, handoverEnabled, sp.GetRequiredService<UnlockSigningKeys>().Available,
            sp.GetRequiredService<IOptions<DevicesModuleOptions>>().Value.PcFiles,
            sp.GetRequiredService<IOptions<DevicesModuleOptions>>().Value.TvPhoneAccess));
        services.AddSingleton<PairingSignals>();
        services.AddScoped<ConnectSessionStore>();
        services.AddScoped<StartPairingHandler>();
        services.AddScoped<PollPairingHandler>();
        services.AddScoped<ApprovePairingHandler>();
        services.AddScoped<DenyPairingHandler>();
        services.AddScoped<ListAgentsHandler>();
        services.AddScoped<RenameAgentHandler>();
        services.AddScoped<RevokeAgentHandler>();
        services.AddScoped<AgentOutageMonitor>();
        services.AddScoped<IOutageCheck>(sp => sp.GetRequiredService<AgentOutageMonitor>());
        services.AddScoped<AgentAlertsHandler>();
        services.AddSingleton<AgentBeaconGate>();
        services.AddScoped<AgentBeaconStore>();
        services.AddScoped<AgentDiagnosticsStore>();
        services.AddScoped<AgentDiagnosticsHandler>();
        services.AddScoped<ClientEventStore>();
        // As quedas são decididas em memória: o laço escuta a presença e só consulta o banco no instante que vale uma queda.
        services.AddSingleton<AgentOutageWake>();
        services.AddSingleton<IAgentPresenceListener>(sp => sp.GetRequiredService<AgentOutageWake>());
        services.AddScoped<IIntegrationEventHandler<AgentRevoked>, AgentOutageRevokedHandler>();
        services.AddHostedService<AgentOutageWorker>();
        // O rastro vencido (diagnósticos dos agentes e telemetria do app) entra no serviço de retenção diário, sem laço próprio.
        services.AddDiagnosticsRetention();
        services.AddSingleton(sp => new PublishedBuild(
            sp.GetRequiredService<IConfiguration>()["RENDER_GIT_COMMIT"]?.Trim().ToLowerInvariant(),
            sp.GetRequiredService<TimeProvider>().GetUtcNow()));
        services.AddScoped<RemoteCareResolver>();
        services.AddScoped<AgentLogsHandler>();
        services.AddScoped<AgentMaintenanceHandler>();
        services.AddScoped<AgentWakeHandler>();

        // Aprovação para agir na tela de bloqueio (ADR 0041), desligada por padrão.
        services.AddSingleton<UnlockSigningKeys>();
        services.AddSingleton<UnlockExchanges>();
        services.AddSingleton<UnlockAttemptLimiter>();
        services.AddScoped<IAgentMessageHandler, UnlockMessageHandler>();
        services.AddScoped<UnlockApprovalHandler>();

        // Access before the first sign-in (ADR 0046), off by default. Its channel is registered with the transport.
        services.AddSingleton<PrelogonSigner>();
        services.AddSingleton<PrelogonAttempts>();
        services.AddScoped<PrelogonCredentialValidator>();
        services.AddScoped<PrelogonHandler>();
        services.AddScoped<PrelogonAccessEnder>();
        services.AddScoped<UniOver.Modules.Identity.Contracts.IUserAccessListener, PrelogonAccountListener>();

        // Controle do PC: os favoritos que cada agente anunciou ficam em memória (o agente os manda a cada conexão).
        services.AddSingleton<PcAppsStore>();
        services.AddSingleton<PcVolumeStore>();
        services.AddSingleton<IAgentPresenceListener>(sp => sp.GetRequiredService<PcVolumeStore>());
        services.AddSingleton<PcMediaStates>();
        services.AddSingleton<IAgentPresenceListener>(sp => sp.GetRequiredService<PcMediaStates>());
        services.AddSingleton<PcClipboardInbox>();
        services.AddSingleton<IAgentPresenceListener>(sp => sp.GetRequiredService<PcClipboardInbox>());
        services.AddSingleton<PcScreenFlag>();
        services.AddSingleton<PcDeviceStates>();
        services.AddSingleton<IAgentPresenceListener>(sp => sp.GetRequiredService<PcDeviceStates>());
        services.AddScoped<IAgentMessageHandler, PcAgentMessageHandler>();
        services.AddSingleton<PcPowerCountdowns>();
        services.AddSingleton<PcPowerNotices>();
        services.AddScoped<PcPowerOutcomeRecorder>();
        // Os recibos de desfecho de energia vencidos saem no mesmo serviço de retenção diário.
        services.AddPcPowerOutcomeRetention();
        services.AddSingleton<PcTargetCache>();
        services.AddSingleton<PcKeyBudget>();
        services.AddScoped<IIntegrationEventHandler<AgentRevoked>, PcAgentRevokedInvalidator>();
        services.AddPcSharing();

        // Without the offer the Identity gives nothing of this module by a family, not even the permission.
        services.AddScoped<PcFamily>();
        if (configuration.GetSection(DevicesModuleOptions.SectionName).GetValue(nameof(DevicesModuleOptions.Family), true))
        {
            services.AddScoped<UniOver.Modules.Identity.Contracts.IShareableThings, PcShareableThings>();
        }

        // The time of use of the PC (ADR 0051): kept in memory, written from time to time and read by the limits of each person.
        services.AddSingleton<PcUsageLedger>();
        services.AddHostedService<PcUsageWriter>();
        services.AddScoped<IUsageTimeSource, PcUsageTimeSource>();
        services.AddScoped<PcAgentResolver>();
        services.AddScoped<PcNearbyFinder>();
        services.AddScoped<PcOriginReader>();
        services.AddScoped<PcControlHandler>();
        services.AddSingleton<PcLidInbox>();
        services.AddScoped<IAgentMessageHandler, PcLidMessageHandler>();
        services.AddScoped<PcLidHandler>();

        // Arquivos do PC, desligados por padrão: a API só leva os pedidos de controle; os bytes vão pelo canal direto.
        services.AddSingleton<PcFilesSessions>();
        services.AddSingleton<PcFilesInbox>();
        services.AddScoped<IAgentMessageHandler, PcFilesMessageHandler>();
        services.AddScoped<PcFilesHandler>();
        services.AddScoped<UniOver.Modules.Identity.Contracts.IUserAccessListener, PcFilesAccessListener>();

        // Canal direto (WebRTC): sessões e esperas em memória da instância; a API só faz a sinalização autenticada.
        services.AddRemoteIce();
        services.AddSingleton<PcRtcSessions>();
        services.AddSingleton<Microsoft.AspNetCore.Authorization.IAuthorizationHandler, PcRtcUsageAuthorizer>();
        services.AddSingleton<PcRtcAnswers>();
        services.AddScoped<PcRtcClosures>();
        services.AddScoped<PcRtcHandler>();
        services.AddScoped<PcRtcRevoker>();
        services.AddScoped<IPcRtcCloser>(sp => sp.GetRequiredService<PcRtcRevoker>());
        services.AddScoped<IPcRtcReconcileAuthority, PcRtcReconcileAuthority>();
        services.AddSingleton<PcRtcTickets>();
        services.AddScoped<PcRtcReconciler>();
        services.AddScoped<UniOver.Modules.Identity.Contracts.IUserAccessListener, PcRtcAccessListener>();
        services.AddScoped<IIntegrationEventHandler<UniOver.Modules.Tv.Contracts.TvDirectAccessRemoved>, TvDirectAccessRemovedHandler>();
        services.AddAuthorizationBuilder()
            .AddPolicy(UnlockApprovalEndpoint.Policy, UnlockApprovalEndpoint.ConfigurePolicy)
            .AddPolicy(PrelogonCredentialEndpoint.Policy, PrelogonCredentialEndpoint.ConfigurePolicy)
            .AddPolicy(PcRtcEndpoints.Policy, PcRtcEndpoints.ConfigurePolicy)
            .AddPolicy(PcRtcEndpoints.UsagePolicy, PcRtcEndpoints.ConfigureUsagePolicy)
            .AddPolicy(PairingPolicies.ApproveOwn, PairingPolicies.Configure)
            .AddPolicy(PairingPolicies.ApproveOwnPermissionOnly, PairingPolicies.ConfigurePermissionOnly)
            .AddPolicy(ClientEventPolicies.Report, ClientEventPolicies.ConfigureReport);
        return services;
    }

    public static IEndpointRouteBuilder MapDevicesEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        // Sem AllowAnonymous no grupo: a política padrão é "autenticado" e cada rota pública se declara.
        var group = endpoints.MapGroup($"/api/v1/{Name}");
        group.MapGetModuleInfo();
        group.MapStartPairing();
        group.MapPollPairing();
        group.MapApprovePairing();
        group.MapApproveOwnPairing();
        group.MapConnectSessions();
        group.MapConnectByCode();
        group.MapDenyPairing();
        group.MapListAgents();
        group.MapListOwnAgents();
        group.MapRevokeAgent();
        group.MapRevokeOwnAgent();
        group.MapRenameOwnAgent();
        group.MapPresenceToken();
        group.MapAgentTokenCheck();
        group.MapAgentAlerts();
        group.MapAgentDiagnostics();
        group.MapAgentParity();
        group.MapAgentBeacons();
        group.MapAgentBeacon();
        group.MapClientEventsReport();
        group.MapClientEventsList();
        group.MapAgentLogs();
        group.MapAgentMaintenance();
        group.MapAgentWake();
        group.MapAgentWakeAddress();
        var unlockKeys = endpoints.ServiceProvider.GetRequiredService<UnlockSigningKeys>();
        group.MapUnlockApproval(unlockKeys);
        group.MapUnlockTrust(unlockKeys);
        group.MapPrelogonAccess(endpoints, endpoints.ServiceProvider.GetRequiredService<PrelogonSigner>());
        endpoints.MapPcControl();
        endpoints.MapPcLid();
        endpoints.MapPcFiles();
        endpoints.MapPcRtc();
        endpoints.MapRemoteIce();
        endpoints.MapPcSharing();
        return endpoints;
    }
}
