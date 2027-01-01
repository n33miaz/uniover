using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Messaging;
using UniOver.BuildingBlocks.Persistence;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Adapters;
using UniOver.Modules.Identity.Audit;
using UniOver.Modules.Identity.Bootstrap;
using UniOver.Modules.Identity.Features.AcceptGuestInvite;
using UniOver.Modules.Identity.Features.BeginPasskeyRegistration;
using UniOver.Modules.Identity.Features.Capacity;
using UniOver.Modules.Identity.Features.CompletePasskeyRegistration;
using UniOver.Modules.Identity.Features.ConfirmStepUp;
using UniOver.Modules.Identity.Features.ConfirmStepUpWithPassword;
using UniOver.Modules.Identity.Features.ChangePassword;
using UniOver.Modules.Identity.Features.CreateGuestInvite;
using UniOver.Modules.Identity.Features.GetMe;
using UniOver.Modules.Identity.Features.GetModuleInfo;
using UniOver.Modules.Identity.Features.ListAudit;
using UniOver.Modules.Identity.Features.ListGuestInvites;
using UniOver.Modules.Identity.Features.ListGuests;
using UniOver.Modules.Identity.Features.Households;
using UniOver.Modules.Identity.Features.PeopleManager;
using UniOver.Modules.Identity.Features.PeopleUsage;
using UniOver.Modules.Identity.Features.PasswordRecovery;
using UniOver.Modules.Identity.Features.InstallHint;
using UniOver.Modules.Identity.Features.Preferences;
using UniOver.Modules.Identity.Features.PreviewGuestInvite;
using UniOver.Modules.Identity.Features.ListPasskeys;
using UniOver.Modules.Identity.Features.Login;
using UniOver.Modules.Identity.Features.Logout;
using UniOver.Modules.Identity.Features.QrLogin;
using UniOver.Modules.Identity.Features.Refresh;
using UniOver.Modules.Identity.Features.RemovePasskey;
using UniOver.Modules.Identity.Features.PauseGuest;
using UniOver.Modules.Identity.Features.RevokeGuest;
using UniOver.Modules.Identity.Features.RevokeGuestInvite;
using UniOver.Modules.Identity.Features.SessionEnds;
using UniOver.Modules.Identity.Features.Sessions;
using UniOver.Modules.Identity.Features.RenamePasskey;
using UniOver.Modules.Identity.Features.RequestStepUp;
using UniOver.Modules.Identity.Features.SetGuestPermissions;
using UniOver.Modules.Identity.Features.StreamTicket;
using UniOver.Modules.Identity.Features.SystemSettings;
using UniOver.Modules.Identity.Features.UpdateProfile;
using UniOver.Modules.Identity.Features.UsageTime;
using UniOver.Modules.Identity.Features.Totp;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;
using UniOver.Modules.Tv.Contracts;
using UniOver.SharedKernel.Audit;

namespace UniOver.Modules.Identity;

public static class IdentityModule
{
    public const string Name = "identity";

    public static IServiceCollection AddIdentityModule(this IServiceCollection services, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(configuration);

        var version = configuration.GetSection(IdentityModuleOptions.SectionName)["Version"] ?? "0.0.0";

        services.AddOptions<IdentityModuleOptions>()
            .Bind(configuration.GetSection(IdentityModuleOptions.SectionName))
            .Validate(IdentityModuleOptions.IsValid, "Modules:Identity tem valor fora do permitido (tempos e limites devem ser positivos).")
            .ValidateOnStart();

        services.AddOptions<PasswordRecoveryEmailOptions>()
            .Bind(configuration.GetSection(IdentityModuleOptions.SectionName + ":RecoveryEmail"))
            .Validate(o => o.IsValid(), "RecoveryEmail exige provedor, credenciais, remetente e URL HTTPS quando habilitado.")
            .ValidateOnStart();

        // The senders write their own line, with a code only: the loggers of the factory would write the message of a network failure.
        services.AddHttpClient<ResendRecoveryEmailSender>(client => client.Timeout = TimeSpan.FromSeconds(8)).RemoveAllLoggers();
        services.AddHttpClient<GmailRecoveryEmailSender>(client => client.Timeout = TimeSpan.FromSeconds(12)).RemoveAllLoggers();
        services.AddSingleton<GmailAccessTokenCache>();
        services.AddTransient<IRecoveryEmailSender>(sp =>
            sp.GetRequiredService<IOptions<PasswordRecoveryEmailOptions>>().Value.UsesGmail
                ? sp.GetRequiredService<GmailRecoveryEmailSender>()
                : sp.GetRequiredService<ResendRecoveryEmailSender>());
        services.AddSingleton<RecoveryEmailQueue>();
        services.AddSingleton<IHostedService, RecoveryEmailWorker>();
        services.AddHostedService<RecoveryEmailStartupNotice>();

        services.TryAddSingleton(TimeProvider.System);
        services.AddModuleDbContext<IdentityDbContext>(
            configuration, IdentityDbContext.SchemaName, typeof(IdentityDbContext).Assembly);

        // Efeitos em outros módulos (a conta ganhou um módulo) saem pela outbox do schema identity; quem reage registra o
        // próprio assinante.
        services.AddModuleOutbox<IdentityDbContext>(Name, IdentityDbContext.SchemaName);
        services.AddIntegrationEvent<UniOver.Modules.Identity.Contracts.GuestModulesGranted>(
            UniOver.Modules.Identity.Contracts.GuestModulesGranted.EventType);
        services.AddIntegrationEvent<UniOver.Modules.Identity.Contracts.GuestInviteTvsShared>(
            UniOver.Modules.Identity.Contracts.GuestInviteTvsShared.EventType);
        services.AddIntegrationEvent<UniOver.Modules.Identity.Contracts.HouseholdMemberRemoved>(
            UniOver.Modules.Identity.Contracts.HouseholdMemberRemoved.EventType);
        services.AddIntegrationEvent<UniOver.Modules.Identity.Contracts.HouseholdDeleted>(
            UniOver.Modules.Identity.Contracts.HouseholdDeleted.EventType);

        // Cada escrita reenviável usa uma chave no schema identity; a ponte mantém o filtro HTTP sem referência ao EF.
        services.AddIdempotencyStore<IdentityDbContext>();
        services.AddScoped<IIdempotencyGateway<IdentityDbContext>, IdentityIdempotencyGateway>();

        services.AddSingleton<PasswordService>();
        services.AddSingleton<TotpKeyProvider>();
        services.AddSingleton<AccessTokenIssuer>();
        services.AddSingleton<AuthCookieWriter>();
        services.AddSingleton<SessionEndLog>();
        services.AddSessionEnds();
        services.AddScoped<LoginAuditWriter>();
        services.AddScoped<UserAccessNotifier>();

        // An access token stops working when its login session ends, not only when it expires (in-memory check, see SessionStatus).
        services.AddSingleton<SessionStatus>();
        services.AddScoped<UniOver.Modules.Identity.Contracts.IUserAccessListener, SessionStatusListener>();
        services.AddSingleton<IPostConfigureOptions<Microsoft.AspNetCore.Authentication.JwtBearer.JwtBearerOptions>, SessionCheck>();
        services.AddScoped<FailedLoginCounter>();
        services.AddScoped<SecondFactorVerifier>();
        services.AddSingleton<SystemSettingsService>();
        services.AddSingleton<UniOver.Modules.Identity.Contracts.ISystemSettings>(sp => sp.GetRequiredService<SystemSettingsService>());
        services.AddScoped<UniOver.Modules.Identity.Contracts.IAccountRoleDirectory, UniOver.Modules.Identity.Adapters.AccountRoleDirectory>();
        services.AddScoped<IAccountDirectory, UniOver.Modules.Identity.Adapters.AccountDirectory>();

        // As políticas do Clima e do Aspirador ficam aqui: as permissões deles não estão no catálogo compartilhado, que registra as outras.
        foreach (var (policyName, permission) in new[]
        {
            (UniOver.Modules.Identity.Contracts.ClimateAccess.Policy, UniOver.Modules.Identity.Contracts.ClimateAccess.Module),
            (UniOver.Modules.Identity.Contracts.VacuumAccess.Policy, UniOver.Modules.Identity.Contracts.VacuumAccess.Module),
        })
        {
            services.AddAuthorizationBuilder().AddPolicy(policyName, policy => policy
                .RequireAccountRole(AccountRoles.Owner, AccountRoles.Guest)
                .RequireActiveAccount()
                .AddRequirements(new PermissionRequirement(permission)));
        }

        services.AddSingleton<Microsoft.AspNetCore.Authorization.IAuthorizationHandler, ModuleAccessHandler>();
        services.AddScoped<UniOver.Modules.Identity.Contracts.ISessionFamilyDirectory, UniOver.Modules.Identity.Adapters.SessionFamilyDirectory>();

        // Auditoria: a trilha de login é uma fonte (cada módulo com tabela de auditoria registra a sua) e este módulo junta
        // todas para o administrador. A retenção roda no banco; a aplicação só chama a função, periodicamente.
        services.AddScoped<IAuditSource, IdentityAuditSource>();
        services.AddScoped<AuditReader>();
        services.AddAuditPurge<IdentityDbContext>(
            configuration, IdentityDbContext.SchemaName, "purge_audit", AuditRetentionPolicy.SecurityDays);

        // Limpeza das famílias de refresh mortas, no mesmo despertar diário da retenção da auditoria (sem relógio novo).
        services.AddRefreshFamilyCleanup();
        services.AddRecoveryRecordCleanup();

        // Amostra diária do tamanho do banco e avisos de capacidade, também no mesmo despertar.
        services.AddCapacitySampling();
        services.AddScoped<CapacityHandler>();

        services.AddScoped<LoginHandler>();
        services.AddScoped<ChangePasswordHandler>();
        services.AddScoped<RequestPasswordRecoveryHandler>();
        services.AddScoped<TestRecoveryEmailHandler>();
        services.AddScoped<CompletePasswordRecoveryHandler>();
        services.AddScoped<RecoverWithCodeHandler>();
        services.AddScoped<TotpEnrollmentHandler>();
        services.AddScoped<RefreshRecoveryService>();
        services.AddScoped<RefreshRotation>();
        services.AddScoped<RefreshHandler>();
        services.AddScoped<RefreshChallengeHandler>();
        services.AddScoped<DeviceRefreshHandler>();
        services.AddScoped<LogoutHandler>();
        services.AddScoped<StartQrLoginHandler>();
        services.AddScoped<PollQrLoginHandler>();
        services.AddScoped<QrLoginDecisionHandler>();
        services.AddScoped<QrApprovalCheckHandler>();
        services.AddScoped<StreamTicketHandler>();
        services.AddScoped<GetMeHandler>();
        services.AddScoped<CreateGuestInviteHandler>();
        services.AddScoped<ListGuestInvitesHandler>();
        services.AddScoped<RevokeGuestInviteHandler>();
        services.AddScoped<PreviewGuestInviteHandler>();
        services.AddScoped<AcceptGuestInviteHandler>();
        services.AddScoped<ListGuestsHandler>();
        services.AddScoped<PeopleUsageHandler>();
        services.AddScoped<HouseholdService>();
        services.AddScoped<HouseholdShareStore>();
        services.AddScoped<HouseholdThings>();
        services.AddScoped<MemberUsageReader>();
        services.AddScoped<AcceptNewHandler>();
        services.AddScoped<UniOver.Modules.Identity.Contracts.IHouseholdDirectory, HouseholdDirectory>();
        services.AddScoped<RevokeGuestHandler>();
        services.AddScoped<PauseGuestHandler>();
        services.AddScoped<SetGuestPermissionsHandler>();
        services.AddScoped<PeopleManagerChangeHandler>();
        services.AddScoped<Microsoft.AspNetCore.Authorization.IAuthorizationHandler, PeopleManagerHandler>();

        // The time of use: the gate answers wherever a permission is checked, and the worker ends what is open when a module closes.
        services.AddSingleton<UniOver.SharedKernel.Usage.IAccessLifetime, AccessLifetime>();
        services.AddScoped<UsageTimeReader>();
        services.AddScoped<UsageLimitsHandler>();
        services.AddScoped<MyUsageHandler>();
        services.AddSingleton<UsageGate>();
        services.AddHostedService<UsageLimitWorker>();
        services.AddScoped<UpdateProfileHandler>();
        services.AddScoped<SessionHandler>();
        services.AddScoped<PreferencesHandler>();
        services.AddScoped<InstallHintHandler>();

        // Revogação imediata na TV: o status do convidado (cache curto) é uma porta usada pelas políticas dos módulos.
        services.AddSingleton<GuestAccountStatus>();
        services.AddSingleton<IAccountStatus>(sp => sp.GetRequiredService<GuestAccountStatus>());

        // O que cada conta pode fazer, e o que recebe de uma família: lido do banco (nunca do JWT), com cache de 30 s e invalidação ao mudar ou revogar.
        services.AddSingleton<AccessGrantsService>();
        services.AddSingleton<IAccessGrants>(sp => sp.GetRequiredService<AccessGrantsService>());
        services.AddSingleton<UniOver.Modules.Identity.Contracts.IFamilyAccess>(sp => sp.GetRequiredService<AccessGrantsService>());
        services.AddScoped(sp => new GetModuleInfoHandler(version, sp.GetRequiredService<ITvModule>()));

        // Sair, "quem sou" e o bilhete de stream valem para o dono e para o convidado; o resto do módulo é só do dono.
        // Escrever no próprio perfil e cuidar das próprias passkeys também é dos dois, mas só de convidado ativo (revogado não escreve mais nada).
        services.AddAuthorizationBuilder()
            .AddPolicy(
                IdentityAuth.AccountSessionPolicy,
                policy => policy.RequireAccountRole(AccountRoles.Owner, AccountRoles.Guest))
            .AddPolicy(
                IdentityAuth.ActiveAccountSessionPolicy,
                policy => policy.RequireAccountRole(AccountRoles.Owner, AccountRoles.Guest).RequireActiveAccount())
            .AddPolicy(IdentityAuth.PeopleManagerPolicy, policy => policy.RequirePeopleManager());

        // Singleton pelo tipo concreto também, para os testes esperarem o fim do seed sem adivinhar o tempo.
        services.AddSingleton<OwnerBootstrapService>();
        services.AddSingleton<IHostedService>(sp => sp.GetRequiredService<OwnerBootstrapService>());
        return services;
    }

    public static IEndpointRouteBuilder MapIdentityEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        // Sem AllowAnonymous no grupo: a política padrão é "autenticado" e cada rota pública se declara.
        var group = endpoints.MapGroup($"/api/v1/{Name}");
        group.MapGetModuleInfo();
        group.MapLogin();
        group.MapChangePassword();
        group.MapRequestPasswordRecovery();
        group.MapTestRecoveryEmail();
        group.MapCompletePasswordRecovery();
        group.MapRecoverWithCode();
        group.MapTotpEnrollment();
        group.MapRefresh();
        group.MapRefreshChallenge();
        group.MapDeviceRefresh();
        group.MapLogout();
        group.MapStartQrLogin();
        group.MapPollQrLogin();
        group.MapQrLoginDecisions();
        group.MapQrApprovalCheck();
        group.MapStreamTicket();
        group.MapGetMe();
        group.MapUpdateProfile();
        group.MapPreferences();
        group.MapInstallHint();
        group.MapListAudit();
        group.MapCreateGuestInvite();
        group.MapListGuestInvites();
        group.MapRevokeGuestInvite();
        group.MapPreviewGuestInvite();
        group.MapAcceptGuestInvite();
        group.MapHouseholds();
        group.MapListGuests();
        group.MapPeopleUsage();
        group.MapRevokeGuest();
        group.MapPauseGuest();
        group.MapSetGuestPermissions();
        group.MapPeopleManager();
        group.MapUsageLimits();
        group.MapMyUsage();
        group.MapSystemSettings();
        group.MapCapacity();
        group.MapSessionEnds();
        group.MapSessions();
        group.MapBeginPasskeyRegistration();
        group.MapCompletePasskeyRegistration();
        group.MapListPasskeys();
        group.MapRenamePasskey();
        group.MapRemovePasskey();
        group.MapRequestStepUp();
        group.MapConfirmStepUp();
        group.MapConfirmStepUpWithPassword();
        return endpoints;
    }
}
