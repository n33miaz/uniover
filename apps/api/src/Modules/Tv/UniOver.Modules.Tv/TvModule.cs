using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using UniOver.BuildingBlocks.Messaging;
using UniOver.BuildingBlocks.Persistence;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Contracts.PcControl;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Audit;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Features.Access;
using UniOver.Modules.Tv.Features.Agents;
using UniOver.Modules.Tv.Features.Cleanup;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Config;
using UniOver.Modules.Tv.Features.Events;
using UniOver.Modules.Tv.Features.GetModuleInfo;
using UniOver.Modules.Tv.Features.GetState;
using UniOver.Modules.Tv.Features.Inputs;
using UniOver.Modules.Tv.Features.LaunchShortcut;
using UniOver.Modules.Tv.Features.ListShortcuts;
using UniOver.Modules.Tv.Features.Layout;
using UniOver.Modules.Tv.Features.Nearby;
using UniOver.Modules.Tv.Features.AdbRebind;
using UniOver.Modules.Tv.Features.OpenSettings;
using UniOver.Modules.Tv.Features.Pair;
using UniOver.Modules.Tv.Features.Permission;
using UniOver.Modules.Tv.Features.PhoneAccess;
using UniOver.Modules.Tv.Features.PowerOff;
using UniOver.Modules.Tv.Features.PowerOn;
using UniOver.Modules.Tv.Features.PowerSchedule;
using UniOver.Modules.Tv.Features.RecentCommands;
using UniOver.Modules.Tv.Features.RefreshShortcuts;
using UniOver.Modules.Tv.Features.Retention;
using UniOver.Modules.Tv.Features.ReorderShortcuts;
using UniOver.Modules.Tv.Features.SendKey;
using UniOver.Modules.Tv.Features.Siri;
using UniOver.Modules.Tv.Features.SendText;
using UniOver.Modules.Tv.Features.Sharing;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Features.TvLivre;
using UniOver.Modules.Tv.Features.UpdateShortcut;
using UniOver.Modules.Tv.Features.Tvs;
using UniOver.Modules.Tv.Features.Presence;
using UniOver.Modules.Tv.Features.Wake;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;
using UniOver.SharedKernel.Audit;
using UniOver.SharedKernel.Usage;

namespace UniOver.Modules.Tv;

public static class TvModule
{
    public const string Name = "tv";

    public static IServiceCollection AddTvModule(this IServiceCollection services, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(configuration);

        // O handler recebe só o valor da seção "Modules:Tv": módulo nenhum lê a configuração de outro.
        var version = configuration.GetSection(TvModuleOptions.SectionName)["Version"] ?? "0.0.0";

        // Sem nenhuma TV salva a API sobe normalmente e os comandos respondem 503.
        services.AddOptions<TvModuleOptions>()
            .Bind(configuration.GetSection(TvModuleOptions.SectionName))
            .Validate(TvModuleOptions.IsValid, "Modules:Tv tem valor fora do permitido (tempos positivos; reabertura não menor que o comando; desligar não menor que a reabertura; inbox guardado de 31 a 3650 dias; link de compartilhar de 1 a 720 horas; sobreposição de canais de 1 a 60 segundos; conferência da permissão do celular de 10 a 1440 minutos; TV em uso de 10 a 3600 segundos; PC fora do alcance da TV de 30 a 3600 segundos, com 1 a 1440 minutos entre as procuras por outro PC; app que saiu da TV depois de 1 a 10 listas, com 0 a 1440 minutos entre elas; limites de ícones por conta positivos).")
            .ValidateOnStart();

        // Cada rota da TV cita a política da sua permissão (catálogo do BuildingBlocks, lida do banco com cache curto); só o
        // fluxo ao vivo tem política própria, por causa do cookie de bilhete. A política por permissão já inclui o papel
        // conhecido e a conta ativa. As demais rotas da API ficam na política padrão, que é só do administrador.
        services.AddAuthorizationBuilder()
            .AddPolicy(TvAuth.PermissionLease, policy => policy
                .RequireAnyPermission(AccessPermissions.TvControl, AccessPermissions.TvLaunch))
            .AddPolicy(TvAuth.StreamPolicy, policy => policy
                .AddAuthenticationSchemes(UniOverAuth.StreamScheme)
                .RequirePermission(AccessPermissions.TvModule)
                .RequireGetOnly());

        services.TryAddSingleton(TimeProvider.System);
        services.AddModuleDbContext<TvDbContext>(configuration, TvDbContext.SchemaName, typeof(TvDbContext).Assembly);

        // Eventos pela outbox do schema tv: quem consome registra o seu assinante.
        services.AddModuleOutbox<TvDbContext>(Name);
        services.AddIntegrationEvent<TvStateChanged>(TvStateChanged.EventType);
        services.AddIntegrationEvent<TvWatchdogRecorded>(TvWatchdogRecorded.EventType);
        services.AddIntegrationEvent<TvDirectAccessRemoved>(TvDirectAccessRemoved.EventType);

        // Em memória e atrás de portas, sempre como instância do contêiner (nada estático).
        services.AddSingleton<ITvStateStore, InMemoryTvStateStore>();

        // Qual agente controla a TV: a linha salva no app, ou nenhum.
        services.AddSingleton<ISavedTvReader, EfSavedTvReader>();
        services.AddSingleton<ITvAgentResolver, TvAgentResolver>();
        services.AddHostedService<LegacyAgentImport>();
        // After the import, which can create the default TV, and before anything that reads who sees which TV.
        services.AddSingleton<ImplicitAccessGate>();
        services.AddHostedService<ImplicitAccessConversion>();
        services.AddSingleton<ITvAgentPresence, DevicesAgentPresence>();
        services.AddSingleton<TvLinkWatcher>();
        services.AddHostedService(sp => sp.GetRequiredService<TvLinkWatcher>());
        services.AddSingleton<IAgentPresenceListener, TvPresenceListener>();
        services.AddSingleton<ITvCommandSender, DevicesGatewayCommandSender>();
        services.AddSingleton<ITvCleanupSettingsPublisher, CleanupSettingsPublisher>();
        services.AddSingleton<ITvCleanupReports, InMemoryTvCleanupReports>();
        services.AddSingleton<ITvDiscoveryReports, InMemoryTvDiscoveryReports>();
        services.AddSingleton<ITvInputReports, InMemoryTvInputReports>();
        services.AddSingleton<TvAccessOffers>();
        services.AddSingleton<ITvLivreRequests, TvLivreRequests>();
        services.AddSingleton<TvStatePersister>();
        services.AddScoped<TvStateProvider>();
        services.AddSingleton<TvStreamPublisher>();
        services.AddSingleton<ITvStreamPublisher>(sp => sp.GetRequiredService<TvStreamPublisher>());

        services.AddScoped<ITvCommandAudit, EfCommandAudit>();
        services.AddScoped<ITvCurrentSelection, TvCurrentSelection>();
        services.AddScoped<TvSelectionService>();

        services.AddScoped<ITvDirectChannels, TvDirectChannels>();

        // O uso do canal direto chega pela outbox do Devices (o tipo é registrado lá) e vai direto à trilha, uma vez por evento.
        services.AddScoped<IIntegrationEventHandler<TvDirectUsed>, TvDirectUsedHandler>();

        // A reinstalação no mesmo PC (ADR 0030) chega pela outbox do Devices: a TV do agente antigo passa ao novo.
        services.AddScoped<IIntegrationEventHandler<UniOver.Modules.Devices.Contracts.Pairing.AgentReplaced>, AgentReplacedHandler>();

        // The TVs chosen in an invite arrive through the Identity outbox once the account exists (ADR 0043, step c).
        services.AddScoped<ITvOwnership, TvOwnership>();

        // Without it the Identity neither offers the TVs nor reads what was shared of them.
        if (configuration.GetValue($"{TvModuleOptions.SectionName}:{nameof(TvModuleOptions.Family)}", defaultValue: true))
        {
            services.AddScoped<IShareableThings, TvShareableThings>();
        }

        services.AddScoped<IIntegrationEventHandler<GuestInviteTvsShared>, GuestInviteTvsSharedHandler>();

        // Auditoria: os comandos da TV são uma fonte da trilha do administrador. A retenção (30 dias) roda no banco; a aplicação só chama a função.
        services.AddScoped<IAuditSource, TvAuditSource>();
        services.AddScoped<IPersonUsageSource, TvUsageSource>();
        services.AddScoped<IUsageTimeSource, TvUsageTimeSource>();
        services.AddAuditPurge<TvDbContext>(configuration, TvDbContext.SchemaName, "purge_audit", AuditRetentionPolicy.CommandDays);
        // A remoção de uma TV fica para sempre, mas o IP e o aparelho dela seguem o prazo das trilhas de segurança.
        services.AddAuditPurge<TvDbContext>(configuration, TvDbContext.SchemaName, "scrub_removal_audit", AuditRetentionPolicy.SecurityDays,
            checkAppendOnly: false);
        services.AddTvInboxRetention();
        services.AddJoinedTvRetention();
        services.AddTvShareLinks();
        services.AddScoped<ChooseDefaultTvHandler>();
        services.AddScoped<ITvShortcutReader, EfShortcutReader>();
        services.AddScoped<TvAppIcons>();
        services.AddScoped<IUserAccessListener>(sp => sp.GetRequiredService<TvAppIcons>());
        // A trilha dos comandos entra numa fila e é gravada depois (o comando não espera o banco). A troca do computador e a
        // edição de atalhos seguem no ITvCommandAudit síncrono acima: gravam os próprios dados no mesmo SaveChanges.
        services.AddSingleton<TvAuditQueue>();
        services.AddSingleton<QueuedCommandAudit>();
        services.AddSingleton<TvAuditWriter>();
        services.AddSingleton<IHostedService>(sp => sp.GetRequiredService<TvAuditWriter>());
        services.AddScoped(sp => ActivatorUtilities.CreateInstance<TvCommandRunner>(sp, sp.GetRequiredService<QueuedCommandAudit>()));
        services.AddScoped<IAgentMessageHandler, TvAgentMessageHandler>();

        services.AddSingleton(new GetModuleInfoHandler(version));
        services.AddScoped<ITvModule, TvModuleApi>();
        services.AddScoped<GetStateHandler>();
        services.AddScoped<SendKeyHandler>();
        services.AddScoped<SendTextHandler>();
        services.AddScoped<PowerOffHandler>();
        services.AddScoped<PowerScheduleHandler>();
        services.AddScoped<ScheduledPowerOffDispatcher>();
        services.AddScoped<IPowerOffQueue>(sp => sp.GetRequiredService<ScheduledPowerOffDispatcher>());
        services.AddSingleton<PowerScheduleSignal>();
        services.AddHostedService<ScheduledPowerOffWorker>();
        services.AddScoped<LaunchShortcutHandler>();
        services.AddScoped<ListShortcutsHandler>();
        services.AddScoped<UpdateShortcutHandler>();
        services.AddScoped<ReorderShortcutsHandler>();
        services.AddScoped<RefreshShortcutsHandler>();
        services.AddScoped<WakeHandler>();
        services.AddScoped<PowerOnHandler>();
        services.AddScoped<OpenSettingsHandler>();
        services.AddScoped<TvInputsHandler>();
        services.AddScoped<AdbRebindHandler>();
        services.AddSingleton<PresenceThrottle>();
        services.AddSingleton<TvPageTouches>();
        services.AddScoped<PresenceHandler>();
        services.AddScoped<SiriTokensHandler>();
        services.AddScoped<SiriCommandHandler>();
        services.AddScoped<CleanupHandler>();
        services.AddScoped<TvLivreStore>();
        services.AddScoped<TvLivreHandler>();
        services.AddScoped<RecentCommandsHandler>();
        services.AddScoped<TvAccessHandler>();
        services.AddScoped<StreamEventsHandler>();
        services.AddScoped<TvLinkedAgents>();
        services.AddSingleton<SharedPcHolds>();
        services.AddScoped<TvSharedPcs>();
        services.AddScoped<TvConfigView>();
        services.AddScoped<GetConfigHandler>();
        services.AddScoped<BindAgentHandler>();
        services.AddScoped<ManageTvsHandler>();
        services.AddScoped<TvsWithoutPcHandler>();
        services.AddScoped<OpenTvHandler>();
        services.AddSingleton<TvPcSwitchWorker>();
        services.AddScoped<TvPcSwitch>();
        services.AddScoped<PermissionHandler>();
        services.AddScoped<PairHandler>();
        services.AddSingleton<PairThrottle>();
        services.AddSingleton<NearbyTvChoices>();
        services.AddScoped<NearbyTvIds>();
        services.AddScoped<NearbyTvsHandler>();
        services.AddScoped<SelectNearbyTvHandler>();
        services.AddScoped<NearbyTvReplacement>();
        services.AddScoped<PhoneAccessPcs>();
        services.AddScoped<BeginPhoneAccessHandler>();
        services.AddScoped<PutPhoneAccessHandler>();
        services.AddScoped<DropPhoneAccessHandler>();
        services.AddSingleton<PhoneAccessGate>();
        services.AddSingleton<PhoneAccessRetries>();
        services.AddScoped<PhoneAccessDrops>();
        services.AddScoped<PhoneAccessReconciler>();
        services.AddSingleton<PhoneAccessWorker>();
        services.AddHostedService(sp => sp.GetRequiredService<PhoneAccessWorker>());
        services.AddSingleton<IAgentPresenceListener>(sp => sp.GetRequiredService<PhoneAccessWorker>());
        services.AddSingleton<IUserAccessListener>(sp => sp.GetRequiredService<PhoneAccessWorker>());
        services.AddScoped<NearbyPcResolver>();
        services.AddScoped<IPairedTvRegistrar, PairedTvRegistrar>();
        return services;
    }

    public static IEndpointRouteBuilder MapTvEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        // Sem AllowAnonymous no grupo: ele venceria a política de cada rota. A padrão é "autenticado" e a
        // única rota pública (/info) se declara sozinha.
        var group = endpoints.MapGroup($"/api/v1/{Name}").AddEndpointFilter(TvSelectionEndpointFilter.InvokeAsync);
        group.MapGetModuleInfo();
        group.MapGetState();
        group.MapSendKey();
        group.MapSendText();
        group.MapPowerOff();
        group.MapOpenSettings();
        group.MapTvInputs();
        group.MapAdbRebind();
        group.MapPowerSchedule();
        group.MapLaunchShortcut();
        group.MapListShortcuts();
        group.MapTvLayout();
        group.MapUpdateShortcut();
        group.MapReorderShortcuts();
        group.MapRefreshShortcuts();
        group.MapWake();
        group.MapPowerOn();
        group.MapPresence();
        group.MapCleanup();
        group.MapTvLivre();
        group.MapRecentCommands();
        group.MapTvAccess();
        group.MapStreamEvents();
        group.MapGetConfig();
        group.MapBindAgent();
        group.MapTvs();
        group.MapOpenTv();
        group.MapChooseDefaultTv();
        group.MapTvShareLinks();
        group.MapPermission();
        group.MapPair();
        group.MapNearbyTvs();
        group.MapSelectNearbyTv();
        group.MapPhoneAccess();
        group.MapSiriTokens();

        // A ordem dos Atalhos do iPhone fica fora do grupo da TV: o filtro dele exige uma sessão, e aqui a credencial é a chave.
        endpoints.MapSiriCommand();
        return endpoints;
    }
}
