using AwesomeAssertions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using System.Security.Claims;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.PrelogonAccess;
using UniOver.IntegrationTests.Guards;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Training;
using UniOver.IntegrationTests.Tv;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Identity.Guests;

/// <summary>
/// O convidado alcança só a TV, o Treino e a própria sessão, e em cada módulo só o que as permissões dele cobrem. A
/// varredura vem das rotas do Host real (vale para módulo futuro sem editar o teste): por papel o convidado entra em toda
/// rota da TV e do Treino (menos a importação do catálogo, que é só do administrador), e é a permissão nomeada de cada
/// rota (tabelas em <see cref="TvPermissionMap"/> e <see cref="TrainingPermissionMap"/>) que decide; as chamadas HTTP
/// provam o 403 de fato e o que o convidado de hoje (a TV inteira, sem editar atalhos) consegue fazer.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class GuestAccessTests(PostgresFixture postgres)
{
    /// <summary>
    /// As únicas rotas autenticadas (fora da TV e do Treino) que o convidado alcança: a própria sessão, inclusive as três
    /// do login por QR (o celular já conectado vê, confirma ou recusa o pedido do computador), que exigem sessão de conta ativa,
    /// a confirmação e troca da própria senha (o convidado a refaz antes de aprovar o próprio computador) e a lista das próprias
    /// sessões, com o encerramento de uma delas ou de todas as outras (sempre só da própria conta). Entram também a troca da
    /// senha com um código de recuperação e o cadastro do próprio autenticador (consulta, início e confirmação): as três
    /// rotas do autenticador e a de recuperação usam a política de conta ativa e agem só sobre <c>current.UserId</c> (o início
    /// do autenticador ainda exige a senha da conta); nelas a passkey de reconfirmação é exigida só do dono. Por fim, as próprias
    /// passkeys e a confirmação com elas, que para o convidado só vale na lista fechada (<see cref="GuestPasskeyActions"/>).
    /// </summary>
    private static readonly string[] GuestSessionRoutes =
    [
        "/api/v1/identity/me",
        "/api/v1/identity/me/password",
        "/api/v1/identity/me/password/recover-with-code",
        "/api/v1/identity/me/totp",
        "/api/v1/identity/me/totp/start",
        "/api/v1/identity/me/totp/confirm",
        "/api/v1/identity/me/totp/disable",
        "/api/v1/identity/me/totp/recovery-codes",
        "/api/v1/identity/me/preferences",
        "/api/v1/identity/me/usage",
        "/api/v1/identity/me/install-hint",
        "/api/v1/identity/auth/logout",
        "/api/v1/identity/auth/stream-ticket",
        "/api/v1/identity/auth/qr/info",
        "/api/v1/identity/auth/qr/approve",
        "/api/v1/identity/auth/qr/deny",
        "/api/v1/identity/step-up/password",
        "/api/v1/identity/step-up/options",
        "/api/v1/identity/step-up/complete",
        "/api/v1/identity/passkeys",
        "/api/v1/identity/passkeys/{id:guid}",
        "/api/v1/identity/passkeys/registration/options",
        "/api/v1/identity/passkeys/registration/complete",
        "/api/v1/identity/sessions",
        "/api/v1/identity/sessions/{id:guid}/revoke",
        "/api/v1/identity/sessions/others/revoke",
    ];

    /// <summary>
    /// A telemetria de erros do app: por desenho <c>POST /api/v1/devices/client-events</c> aceita qualquer conta ativa, dona ou
    /// convidada (o app do convidado também falha; a política é <c>devices:client-events-report</c>: papel dono ou convidado mais
    /// conta ativa, sem permissão nomeada porque não dá acesso a nada além de gravar o próprio relato). O <c>GET</c> da mesma rota
    /// é só do dono, e por isso a exceção é por método e caminho.
    /// </summary>
    private const string ClientEventsRoute = "/api/v1/devices/client-events";

    /// <summary>
    /// As rotas do controle do PC: por papel o convidado entra, e o que o barra é a permissão <c>module:pc</c> de cada rota (o dono
    /// tem por padrão, o convidado só se concedida), que a varredura confere abaixo; a tabela vive aqui porque o controle do PC
    /// tem um conjunto fixo de rotas, todas com a mesma permissão. As dos arquivos pedem <c>pc:files</c> no lugar dela.
    /// </summary>
    private static readonly string[] GuestPcRoutes =
    [
        "/api/v1/pc/status",
        "/api/v1/pc/pointer",
        "/api/v1/pc/click",
        "/api/v1/pc/key",
        "/api/v1/pc/key/release",
        "/api/v1/pc/text",
        "/api/v1/pc/media",
        "/api/v1/pc/zoom",
        "/api/v1/pc/volume",
        "/api/v1/pc/power",
        "/api/v1/pc/power/lid",
        "/api/v1/pc/apps/{appId}/launch",
        "/api/v1/pc/now-playing",
        "/api/v1/pc/clipboard/read",
        "/api/v1/pc/clipboard/write",
        "/api/v1/pc/files/roots",
        "/api/v1/pc/files/list",
        "/api/v1/pc/files/change",
        "/api/v1/pc/files/put",
        "/api/v1/pc/files/get",
        "/api/v1/pc/files/cancel",
        "/api/v1/pc/files/access",
        "/api/v1/pc/files/access/off",
        "/api/v1/pc/rtc/ice",
        "/api/v1/pc/rtc/offer",
        "/api/v1/pc/rtc/{sessionId:guid}/candidates",
        "/api/v1/pc/rtc/{sessionId:guid}/close",
        "/api/v1/pc/rtc/{sessionId:guid}/extend",
        PcRtcUsageRoute,
        // The PC shared by link: the permission opens the route, and the ones of the owner only answer about a PC the account paired.
        "/api/v1/pc/pcs/{id:guid}/share-links",
        "/api/v1/pc/pcs/{id:guid}/share-links/{linkId:guid}",
        "/api/v1/pc/pcs/{id:guid}/members",
        "/api/v1/pc/pcs/{id:guid}/members/{userId:guid}",
        "/api/v1/pc/pcs/{id:guid}/history",
        "/api/v1/pc/pcs/{id:guid}/membership",
        "/api/v1/pc/share-links/accept",
    ];

    /// <summary>
    /// O uso do canal direto (só a contagem de segundos): por papel o convidado entra, mas quem autoriza é a sessão do canal em
    /// memória, que a oferta (com <c>module:pc</c> e conta ativa) abriu para a mesma conta. Sem permissão nomeada nem conferência
    /// de conta ativa por desenho: as duas leriam o banco com o cache frio, e o app manda o uso a cada minuto.
    /// </summary>
    private const string PcRtcUsageRoute = "/api/v1/pc/rtc/{sessionId:guid}/usage";

    /// <summary>Rotas autenticadas pelo dispositivo ou pelo serviço de presença, com o esquema exclusivo de cada uma.</summary>
    private static readonly Dictionary<string, string> DeviceRouteSchemes = new(StringComparer.Ordinal)
    {
        ["GET /api/v1/devices/agents/{agentId}/ws"] = DeviceAuth.Scheme,
        ["GET /api/v1/devices/agents/{agentId}/ws/handover"] = DeviceAuth.Scheme,
        ["GET /api/v1/devices/agents/{agentId}/presence"] = DeviceAuth.PresenceScheme,
        ["POST /api/v1/devices/agents/{agentId}/presence-token"] = DeviceAuth.Scheme,
        ["DELETE /api/v1/devices/agents/{agentId}/presence-token"] = DeviceAuth.Scheme,
        ["GET /api/v1/devices/agents/{agentId}/token"] = DeviceAuth.Scheme,
        ["POST /api/v1/devices/agents/prelogon-credential"] = DeviceAuth.Scheme,
    };

    /// <summary>
    /// Por papel o convidado entra em toda rota da TV (inclusive renomear e reordenar atalhos) e do Treino: o que o barra é
    /// a permissão da rota, que as tabelas de <see cref="TvPermissionMap"/> e <see cref="TrainingPermissionMap"/> conferem e
    /// as chamadas HTTP provam. As rotas de configuração da TV (<see cref="TvPermissionMap.AdminRoutes"/>) e a importação do
    /// catálogo do Treino (<see cref="TrainingPermissionMap.AdminRoutes"/>) são só do administrador, e o convidado nunca as
    /// alcança. A rota de administrador é identificada por método e caminho: <c>GET /tv/tvs</c> (listar as TVs de que o
    /// convidado é membro, com <c>module:tv</c>) divide o caminho com <c>POST /tv/tvs</c> (criar, só do administrador).
    /// </summary>
    /// <summary>
    /// Compras: o convidado entra por papel em todas as rotas, e cada uma só abre com <c>module:shopping</c>; menos as do
    /// Economize (<see cref="ShoppingOwnerRoutes"/>), que são só do administrador, porque a chave de lá é a dele.
    /// </summary>
    private const string ShoppingPrefix = "/api/v1/shopping/";

    /// <summary>Clima: o convidado entra por papel em todas as rotas, e cada uma só abre com <c>module:climate</c>.</summary>
    private const string ClimatePrefix = "/api/v1/climate/";

    /// <summary>Aspirador: como o Clima, com <c>module:vacuum</c>.</summary>
    private const string VacuumPrefix = "/api/v1/vacuum/";

    private static readonly string[] ShoppingOwnerRoutes =
    [
        "/api/v1/shopping/advice",
        "/api/v1/shopping/import/economize",
        "/api/v1/shopping/import/economize/file",
    ];

    /// <summary>Os PCs da própria conta em Aparelhos: o convidado entra sem permissão nenhuma; cada rota só alcança o que a conta pareou.</summary>
    private static readonly string[] OwnAgentRoutes = ["/api/v1/devices/agents/own", "/api/v1/devices/agents/{id:guid}/revoke-own", "/api/v1/devices/agents/{id:guid}/rename-own"];

    /// <summary>
    /// Access before sign-in (ADR 0046): like the unlock approval, any active account reaches the handler, which checks
    /// <c>module:pc</c> and who paired the PC, so that those refusals stay in the audit.
    /// </summary>
    private static readonly string[] PrelogonApprovalRoutes =
    [
        "/api/v1/devices/agents/{id:guid}/prelogon/sessions",
        "/api/v1/devices/agents/{id:guid}/prelogon/sessions/{sessionId:guid}/approval",
    ];

    /// <summary>Whether the PC is available before sign-in: same rule as <see cref="PrelogonApprovalRoutes"/>, only read.</summary>
    private const string PrelogonAvailabilityCall = "GET /api/v1/devices/agents/{id:guid}/prelogon";

    /// <summary>Recusar um código: quem o tem já poderia aprová-lo, então recusar não dá poder novo nem pede senha.</summary>
    private const string DenyPairingRoute = "/api/v1/devices/pairing/deny";

    /// <summary>
    /// The household calls: no named permission, only an active account, because each account holds a family of its own. Each one checks
    /// in the database who holds it and who is in it, and the ones that give something also ask for the confirmation.
    /// </summary>
    private static readonly (string Method, string Pattern)[] GuestHouseholdRoutes =
    [
        ("GET", "/api/v1/identity/household/"),
        ("POST", "/api/v1/identity/household/"),
        ("PUT", "/api/v1/identity/household/"),
        ("DELETE", "/api/v1/identity/household/"),
        ("GET", "/api/v1/identity/household/things"),
        ("PUT", "/api/v1/identity/household/shares"),
        ("GET", "/api/v1/identity/household/invites"),
        ("POST", "/api/v1/identity/household/invites"),
        ("POST", "/api/v1/identity/household/invites/{id:guid}/revoke"),
        ("POST", "/api/v1/identity/household/invites/preview"),
        ("POST", "/api/v1/identity/household/invites/accept"),
        ("PUT", "/api/v1/identity/household/members/{userId:guid}"),
        ("GET", "/api/v1/identity/household/members/{userId:guid}/usage"),
        ("GET", "/api/v1/identity/household/members/{userId:guid}/activity"),
        ("POST", "/api/v1/identity/household/members/{userId:guid}/extend"),
        ("POST", "/api/v1/identity/household/members/{userId:guid}/pause"),
        ("POST", "/api/v1/identity/household/members/{userId:guid}/resume"),
        ("POST", "/api/v1/identity/household/members/{userId:guid}/remove"),
        ("POST", "/api/v1/identity/household/{id:guid}/leave"),
    ];

    /// <summary>
    /// What an administrator of people reaches (ADR 0051): by role a guest gets in, and what stops everyone else is the
    /// <see cref="PeopleManagerRequirement"/>, read from the database, which the scan requires below. The sessions of a person and
    /// making another administrator stay with the owner.
    /// </summary>
    private static readonly (string Method, string Pattern)[] PeopleManagerRoutes =
    [
        ("GET", "/api/v1/identity/guests"),
        ("GET", "/api/v1/identity/people-usage"),
        ("GET", "/api/v1/identity/guest-invites"),
        ("POST", "/api/v1/identity/guest-invites"),
        ("POST", "/api/v1/identity/guest-invites/{id:guid}/revoke"),
        ("POST", "/api/v1/identity/guests/{id:guid}/pause"),
        ("POST", "/api/v1/identity/guests/{id:guid}/resume"),
        ("POST", "/api/v1/identity/guests/{id:guid}/revoke"),
        ("PUT", "/api/v1/identity/guests/{id:guid}/permissions"),
        ("GET", "/api/v1/identity/guests/{id:guid}/usage"),
        ("PUT", "/api/v1/identity/guests/{id:guid}/limits"),
        ("POST", "/api/v1/identity/guests/{id:guid}/extra-minutes"),
        ("GET", "/api/v1/identity/audit"),
        ("GET", "/api/v1/identity/audit/sources"),
        ("GET", "/api/v1/identity/audit/export"),
    ];

    private static bool IsPeopleManagerRoute(string method, string pattern) =>
        PeopleManagerRoutes.Any(r => IsRoute(r.Method, r.Pattern, method, pattern));

    private static bool IsGuestHouseholdRoute(string method, string pattern) =>
        GuestHouseholdRoutes.Any(r => IsRoute(r.Method, r.Pattern, method, pattern));

    private static bool IsGuestRoute(string method, string pattern) =>
        (pattern.StartsWith("/api/v1/tv/", StringComparison.Ordinal) && !TvPermissionMap.AdminRoutes.Any(r => IsRoute(r.Method, r.Pattern, method, pattern)))
        || (pattern.StartsWith("/api/v1/training/", StringComparison.Ordinal) && !TrainingPermissionMap.AdminRoutes.Any(r => IsRoute(r.Method, r.Pattern, method, pattern)))
        || GuestPcRoutes.Contains(pattern)
        || OwnAgentRoutes.Contains(pattern)
        || PrelogonApprovalRoutes.Contains(pattern)
        || (pattern.StartsWith(ShoppingPrefix, StringComparison.Ordinal) && !ShoppingOwnerRoutes.Contains(pattern))
        || pattern.StartsWith(ClimatePrefix, StringComparison.Ordinal)
        || pattern.StartsWith(VacuumPrefix, StringComparison.Ordinal)
        || GuestSessionRoutes.Contains(pattern)
        || IsGuestHouseholdRoute(method, pattern)
        || IsPeopleManagerRoute(method, pattern)
        || IsRoute("POST", ClientEventsRoute, method, pattern)
        || pattern == TvPermissionMap.OwnPairingRoute
        || pattern == DenyPairingRoute
        || TvPermissionMap.ConnectRoutes.Contains(pattern);

    private static bool IsRoute(string ruleMethod, string rulePattern, string method, string pattern) =>
        rulePattern == pattern && string.Equals(ruleMethod, method, StringComparison.OrdinalIgnoreCase);

    private static IEnumerable<string> MethodsOf(RouteEndpoint endpoint) =>
        RouteInspector.Methods(endpoint) is { Count: > 0 } methods ? methods : [string.Empty];

    private static ClaimsPrincipal Principal(string? role)
    {
        var claims = new List<Claim> { new(UniOverAuth.SubjectClaim, Guid.NewGuid().ToString()) };
        if (role is not null)
        {
            claims.Add(new Claim(UniOverAuth.RoleClaim, role));
        }

        return new ClaimsPrincipal(new ClaimsIdentity(claims, "teste", UniOverAuth.SubjectClaim, UniOverAuth.RoleClaim));
    }

    [Fact]
    public async Task EveryRouteOfTheHost_ObeysTheRolePolicy_GuestOnlyOnTheTvTheTrainingAndTheOwnSession()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var endpoints = app.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>()
            .Where(e => RouteInspector.Classify(e) != RouteKind.Public)
            .ToList();
        var policies = app.Services.GetRequiredService<IAuthorizationPolicyProvider>();
        using var scope = app.Services.CreateScope();
        var authorization = scope.ServiceProvider.GetRequiredService<IAuthorizationService>();
        var inventory = TestContext.Current.TestOutputHelper;

        var failures = new List<string>();
        foreach (var endpoint in endpoints)
        {
            var pattern = RouteInspector.Pattern(endpoint);
            var label = RouteInspector.Describe(endpoint);
            var policy = (await AuthorizationPolicy.CombineAsync(policies, endpoint.Metadata.GetOrderedMetadata<IAuthorizeData>()))!;
            var roleRequirements = policy.Requirements.OfType<AccountRoleRequirement>().ToList();

            if (DeviceRouteSchemes.TryGetValue(label, out var scheme))
            {
                if (roleRequirements.Count != 0 || policy.AuthenticationSchemes is not [var actual] || actual != scheme)
                {
                    failures.Add($"{label}: a rota precisa exigir exclusivamente {scheme}, sem papel de conta");
                }

                continue;
            }

            if (roleRequirements.Count == 0)
            {
                failures.Add($"{label}: sem requisito de papel (rota nova precisa de política por papel)");
                continue;
            }

            var owner = roleRequirements.All(r => r.Roles.Contains(AccountRoles.Owner));
            var unknown = roleRequirements.Any(r => r.Roles.Contains("admin") || r.Roles.Contains(string.Empty));
            inventory?.WriteLine($"  {label,-62} dono={owner}");

            // Checado de verdade pelo serviço de autorização, com principais de cada papel (e um papel inventado).
            var asOwner = (await authorization.AuthorizeAsync(Principal(AccountRoles.Owner), null, roleRequirements)).Succeeded;
            var asGuest = (await authorization.AuthorizeAsync(Principal(AccountRoles.Guest), null, roleRequirements)).Succeeded;
            var asLegacy = (await authorization.AuthorizeAsync(Principal(null), null, roleRequirements)).Succeeded;
            var asInvented = (await authorization.AuthorizeAsync(Principal("admin"), null, roleRequirements)).Succeeded;

            if (!asOwner)
            {
                failures.Add($"{label}: o dono não alcança");
            }

            if (asLegacy)
            {
                failures.Add($"{label}: token sem a claim de papel não vale como ninguém (nem como dono)");
            }

            if (asInvented || unknown)
            {
                failures.Add($"{label}: aceita um papel que não existe");
            }

            var guestExpected = MethodsOf(endpoint).All(method => IsGuestRoute(method, pattern));
            if (asGuest != guestExpected)
            {
                failures.Add($"{label}: convidado {(asGuest ? "alcança" : "não alcança")} e deveria {(guestExpected ? "alcançar" : "ser barrado")}");
            }

            var peopleManager = MethodsOf(endpoint).All(method => IsPeopleManagerRoute(method, pattern));
            if (peopleManager != policy.Requirements.OfType<PeopleManagerRequirement>().Any())
            {
                failures.Add($"{label}: a administração de pessoas {(peopleManager ? "precisa" : "não pode")} abrir esta rota");
            }

            // O convidado que entra por papel numa rota da TV só passa se a rota também exige uma permissão nomeada (a telemetria
            // de erros, as rotas da própria sessão, o pareamento do próprio aparelho e a lista e a remoção dos PCs próprios são a exceção, sem permissão: só gravam ou
            // leem o que é da própria conta).
            var telemetry = MethodsOf(endpoint).All(method => IsRoute("POST", ClientEventsRoute, method, pattern));
            var ownPairing = pattern is TvPermissionMap.OwnPairingRoute or DenyPairingRoute || TvPermissionMap.ConnectRoutes.Contains(pattern);
            if (asGuest && !GuestSessionRoutes.Contains(pattern) && !telemetry && !ownPairing && !OwnAgentRoutes.Contains(pattern)
                && !PrelogonApprovalRoutes.Contains(pattern)
                && pattern != PcRtcUsageRoute
                && !peopleManager
                && !MethodsOf(endpoint).All(method => IsGuestHouseholdRoute(method, pattern))
                && !policy.Requirements.OfType<PermissionRequirement>().Any())
            {
                failures.Add($"{label}: o convidado alcança por papel sem exigir uma permissão nomeada");
            }

            // Toda rota que o convidado alcança (fora as da própria sessão) confere também que a conta não foi revogada.
            if (asGuest && !GuestSessionRoutes.Contains(pattern) && pattern != PcRtcUsageRoute
                && !policy.Requirements.OfType<ActiveAccountRequirement>().Any())
            {
                failures.Add($"{label}: o convidado alcança sem a conferência de conta ativa");
            }
        }

        endpoints.Count.Should().BeGreaterThan(20, "a varredura precisa ter visto as rotas dos quatro módulos");
        failures.Should().BeEmpty();
    }

    [Fact]
    public async Task GuestRoutesSeenByTheScan_AreExactlyTheTvTheTrainingAndTheOwnSession()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var policies = app.Services.GetRequiredService<IAuthorizationPolicyProvider>();
        using var scope = app.Services.CreateScope();
        var authorization = scope.ServiceProvider.GetRequiredService<IAuthorizationService>();

        var allowed = new List<string>();
        var allowedCalls = new List<string>();
        foreach (var endpoint in app.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>()
            .Where(e => RouteInspector.Classify(e) != RouteKind.Public))
        {
            var policy = (await AuthorizationPolicy.CombineAsync(policies, endpoint.Metadata.GetOrderedMetadata<IAuthorizeData>()))!;
            var roles = policy.Requirements.OfType<AccountRoleRequirement>().ToList();
            if (roles.Count > 0 && (await authorization.AuthorizeAsync(Principal(AccountRoles.Guest), null, roles)).Succeeded)
            {
                allowed.Add(RouteInspector.Pattern(endpoint));
                allowedCalls.Add(RouteInspector.Describe(endpoint));
            }
        }

        // Em Aparelhos o convidado alcança só a aprovação, a lista e a remoção do próprio computador e o relato de erros do app (o POST: o GET da mesma
        // rota é do dono); nada do que é do administrador.
        // Access before sign-in is off here, so its routes are public and out of this scan.
        allowed.Where(p => p.Contains("/devices/", StringComparison.Ordinal)).Distinct()
            .Should().BeEquivalentTo([TvPermissionMap.OwnPairingRoute, DenyPairingRoute, .. TvPermissionMap.ConnectRoutes, .. OwnAgentRoutes, ClientEventsRoute]);
        allowedCalls.Should().Contain($"POST {ClientEventsRoute}");
        allowedCalls.Should().NotContain($"GET {ClientEventsRoute}");
        allowed.Where(p => !p.StartsWith("/api/v1/tv/", StringComparison.Ordinal) && !p.StartsWith("/api/v1/training/", StringComparison.Ordinal)
                && !p.StartsWith("/api/v1/pc/", StringComparison.Ordinal) && !p.StartsWith(ShoppingPrefix, StringComparison.Ordinal)
                && !p.StartsWith(ClimatePrefix, StringComparison.Ordinal) && !p.StartsWith(VacuumPrefix, StringComparison.Ordinal)
                && !p.Contains("/devices/", StringComparison.Ordinal))
            .Distinct().Should().BeEquivalentTo(GuestSessionRoutes.Concat(GuestHouseholdRoutes.Concat(PeopleManagerRoutes).Select(r => r.Pattern).Distinct()));

        // Em Compras o convidado entra por papel em todas as rotas, menos as do Economize (só do administrador), e cada uma
        // só abre com a permissão module:shopping.
        var shoppingRoutes = app.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>()
            .Where(e => RouteInspector.Pattern(e).StartsWith(ShoppingPrefix, StringComparison.Ordinal))
            .ToList();
        shoppingRoutes.Should().NotBeEmpty();
        shoppingRoutes.Select(RouteInspector.Pattern).Should().Contain(ShoppingOwnerRoutes);
        allowed.Where(p => p.StartsWith(ShoppingPrefix, StringComparison.Ordinal)).Distinct()
            .Should().BeEquivalentTo(shoppingRoutes.Select(RouteInspector.Pattern).Except(ShoppingOwnerRoutes).Distinct());
        foreach (var endpoint in shoppingRoutes)
        {
            var shoppingPolicy = (await AuthorizationPolicy.CombineAsync(policies, endpoint.Metadata.GetOrderedMetadata<IAuthorizeData>()))!;
            shoppingPolicy.Requirements.OfType<PermissionRequirement>().Select(r => r.Permission)
                .Should().Equal([AccessPermissions.ShoppingModule], RouteInspector.Describe(endpoint));
        }

        // No controle do PC o convidado entra por papel em todas as rotas, e cada uma só abre com a permissão module:pc, ou
        // pc:files nas dos arquivos (e com nenhuma outra, como o resto do módulo).
        allowed.Where(p => p.StartsWith("/api/v1/pc/", StringComparison.Ordinal)).Distinct()
            .Should().BeEquivalentTo(GuestPcRoutes);
        foreach (var endpoint in app.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>()
            .Where(e => RouteInspector.Pattern(e).StartsWith("/api/v1/pc/", StringComparison.Ordinal) && RouteInspector.Pattern(e) != PcRtcUsageRoute))
        {
            var pcPolicy = (await AuthorizationPolicy.CombineAsync(policies, endpoint.Metadata.GetOrderedMetadata<IAuthorizeData>()))!;
            var permission = RouteInspector.Pattern(endpoint).StartsWith("/api/v1/pc/files/", StringComparison.Ordinal)
                ? AccessPermissions.PcFiles
                : AccessPermissions.PcModule;
            pcPolicy.Requirements.OfType<PermissionRequirement>().Select(r => r.Permission)
                .Should().Equal([permission], RouteInspector.Describe(endpoint));
        }
        allowed.Count(p => p.StartsWith("/api/v1/tv/", StringComparison.Ordinal)).Should().BeGreaterThanOrEqualTo(10);

        // No Treino o convidado entra por papel em todas as rotas de dado da conta e em nenhuma de dado global: a importação
        // do catálogo do wger (e qualquer rota fora da tabela) não está entre as que ele alcança.
        allowed.Where(p => p.StartsWith("/api/v1/training/", StringComparison.Ordinal)).Distinct()
            .Should().BeEquivalentTo(TrainingPermissionMap.Routes.Select(r => r.Pattern).Distinct());
        allowedCalls.Should().NotContain(TrainingPermissionMap.AdminRoutes.Select(r => $"{r.Method} {r.Pattern}"));

        // Na TV o convidado nunca alcança a configuração nem a gestão das TVs (criar, renomear, apagar, filiar), mas lista as
        // TVs de que é membro: o mesmo caminho /tv/tvs é dele para ler e só do administrador para escrever.
        allowedCalls.Should().NotContain(TvPermissionMap.AdminRoutes.Select(r => $"{r.Method} {r.Pattern}"));
        allowedCalls.Should().Contain("GET /api/v1/tv/tvs");

        // Renomear e reordenar atalhos entram por papel como o resto da TV: a barreira é a permissão tv:edit-shortcuts, e a
        // tabela abaixo prova que cada rota da TV (e só a TV) exige exatamente a permissão da sua linha.
        allowed.Should().Contain(["/api/v1/tv/shortcuts/{id:guid}", "/api/v1/tv/shortcuts/order"]);
        var routes = app.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>().ToList();
        (await TvPermissionMap.ViolationsAsync(routes, policies)).Should().BeEmpty();
        (await TrainingPermissionMap.ViolationsAsync(routes, policies)).Should().BeEmpty();
    }

    [Fact]
    public async Task WithPrelogonOn_NoRouteOfTheModeIsAnonymous_AndAGuestReachesOnlyItsAccountRoutes()
    {
        var settings = new Dictionary<string, string?>
        {
            ["Modules:Devices:UnlockApproval:Enabled"] = "true",
            ["Modules:Devices:UnlockApproval:SigningKey"] = PrelogonApp.NewSeed(),
            ["Modules:Devices:PrelogonAccess:Enabled"] = "true",
        };
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { Settings = settings });
        var policies = app.Services.GetRequiredService<IAuthorizationPolicyProvider>();
        using var scope = app.Services.CreateScope();
        var authorization = scope.ServiceProvider.GetRequiredService<IAuthorizationService>();

        // Read from the metadata: RouteInspector.Classify goes by the public list, which names these patterns for the mode off.
        var routes = app.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>()
            .Where(e => RouteInspector.Pattern(e).Contains("/prelogon", StringComparison.Ordinal))
            .ToList();

        routes.Should().HaveCount(5, "the credential, the channel, the availability, the session and the approval");
        var allowed = new List<string>();
        foreach (var endpoint in routes)
        {
            var label = RouteInspector.Describe(endpoint);
            endpoint.Metadata.GetMetadata<IAllowAnonymous>().Should().BeNull(label);
            var data = endpoint.Metadata.GetOrderedMetadata<IAuthorizeData>();
            data.Should().NotBeEmpty(label);

            var policy = (await AuthorizationPolicy.CombineAsync(policies, data))!;
            var roles = policy.Requirements.OfType<AccountRoleRequirement>().ToList();
            if (roles.Count > 0 && (await authorization.AuthorizeAsync(Principal(AccountRoles.Guest), null, roles)).Succeeded)
            {
                allowed.Add(label);
            }
        }

        // The credential and the channel belong to the PC and take no account role.
        allowed.Should().BeEquivalentTo(
            [PrelogonAvailabilityCall, .. PrelogonApprovalRoutes.Select(pattern => $"POST {pattern}")]);
    }
}
