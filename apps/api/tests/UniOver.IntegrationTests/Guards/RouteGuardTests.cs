using System.Net;
using AwesomeAssertions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.Routing.Patterns;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Training;
using UniOver.IntegrationTests.Tv;

namespace UniOver.IntegrationTests.Guards;

/// <summary>
/// Varredura de todas as rotas da API. Vale para todo módulo futuro sem editar o teste: as rotas vêm do
/// <see cref="EndpointDataSource"/> do Host real; só as rotas públicas novas precisam entrar em
/// <see cref="PublicRoutes"/>.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class RouteGuardTests(PostgresFixture postgres)
{
    /// <summary>Rotas sensíveis e o limite que cada uma deve declarar. Acrescentar junto com a rota nova.</summary>
    private static readonly (string Method, string Pattern, string Policy)[] RateLimited =
    [
        ("POST", "/api/v1/identity/auth/login", RateLimitPolicies.Login),
        ("POST", "/api/v1/identity/auth/password/recovery", RateLimitPolicies.Login),
        ("POST", "/api/v1/identity/auth/password/recovery/availability", RateLimitPolicies.Login),
        ("POST", "/api/v1/identity/auth/password/reset", RateLimitPolicies.Login),
        ("POST", "/api/v1/identity/me/password/recover-with-code", RateLimitPolicies.Login),
        ("POST", "/api/v1/identity/auth/refresh", RateLimitPolicies.Refresh),
        ("POST", "/api/v1/identity/auth/refresh/challenge", RateLimitPolicies.Refresh),
        ("POST", "/api/v1/identity/passkeys/registration/options", RateLimitPolicies.Login),
        ("POST", "/api/v1/identity/passkeys/registration/complete", RateLimitPolicies.Login),
        ("POST", "/api/v1/identity/step-up/options", RateLimitPolicies.Login),
        ("POST", "/api/v1/identity/step-up/complete", RateLimitPolicies.Login),
        ("POST", "/api/v1/identity/step-up/password", RateLimitPolicies.Login),
        ("POST", "/api/v1/identity/guest-invites", RateLimitPolicies.Login),
        ("POST", "/api/v1/identity/guest-invites/preview", RateLimitPolicies.GuestInvite),
        ("POST", "/api/v1/identity/guest-invites/accept", RateLimitPolicies.GuestInvite),
        ("POST", "/api/v1/identity/household/invites/preview", RateLimitPolicies.HouseholdInvite),
        ("POST", "/api/v1/identity/household/invites/accept", RateLimitPolicies.HouseholdInvite),
        ("GET", "/api/v1/identity/household", RateLimitPolicies.Commands),
        ("POST", "/api/v1/identity/household", RateLimitPolicies.Commands),
        ("PUT", "/api/v1/identity/household", RateLimitPolicies.Commands),
        ("DELETE", "/api/v1/identity/household", RateLimitPolicies.Commands),
        ("GET", "/api/v1/identity/household/invites", RateLimitPolicies.Commands),
        ("POST", "/api/v1/identity/household/invites", RateLimitPolicies.Commands),
        ("POST", "/api/v1/identity/household/invites/{id:guid}/revoke", RateLimitPolicies.Commands),
        ("POST", "/api/v1/identity/household/members/{userId:guid}/remove", RateLimitPolicies.Commands),
        ("GET", "/api/v1/identity/household/members/{userId:guid}/usage", RateLimitPolicies.Commands),
        ("GET", "/api/v1/identity/household/members/{userId:guid}/activity", RateLimitPolicies.Commands),
        ("POST", "/api/v1/identity/household/leave", RateLimitPolicies.Commands),
        ("POST", "/api/v1/identity/household/owner", RateLimitPolicies.Commands),
        ("PUT", "/api/v1/identity/guests/{id:guid}/permissions", RateLimitPolicies.Login),
        ("PATCH", "/api/v1/identity/me", RateLimitPolicies.Profile),
        ("PUT", "/api/v1/identity/me/preferences", RateLimitPolicies.Profile),

        // Entrada pelo QR: abrir e consultar são anônimos (um balde por IP cada); ver, confirmar e recusar são por conta.
        ("POST", "/api/v1/devices/connect/sessions", RateLimitPolicies.Connect),
        ("POST", "/api/v1/devices/connect/sessions/{id:guid}/ticket", RateLimitPolicies.Connect),
        ("GET", "/api/v1/devices/connect/sessions/{id:guid}", RateLimitPolicies.Connect),
        ("POST", "/api/v1/devices/pairing/connect", RateLimitPolicies.Pairing),
        ("POST", "/api/v1/devices/connect/undo/{agentId:guid}", RateLimitPolicies.Connect),
        ("POST", "/api/v1/devices/pairing/claim", RateLimitPolicies.Pairing),
        ("POST", "/api/v1/identity/auth/qr/start", RateLimitPolicies.QrStart),
        ("POST", "/api/v1/identity/auth/qr/poll", RateLimitPolicies.QrPoll),
        ("POST", "/api/v1/identity/auth/qr/confirm", RateLimitPolicies.QrPoll),
        ("POST", "/api/v1/identity/auth/qr/info", RateLimitPolicies.QrDecide),
        ("POST", "/api/v1/identity/auth/qr/approve", RateLimitPolicies.QrDecide),
        ("POST", "/api/v1/identity/auth/qr/deny", RateLimitPolicies.QrDecide),

        // Pareamento de aparelhos: qualquer rota sob o prefixo (o '*' final significa "começa com").
        ("*", "/api/v1/devices/pairing/*", RateLimitPolicies.Pairing),

        // Baliza de partida do agente (anônima, grava uma linha): limite por IP próprio e mais largo que o do pareamento.
        ("POST", "/api/v1/devices/agents/{slug}/beacon", RateLimitPolicies.Beacon),

        // Telemetria de erros do app (autenticada, grava linhas): limite por conta e baixo.
        ("POST", "/api/v1/devices/client-events", RateLimitPolicies.ClientEvents),

        // Canal do agente: cada abertura valida o token de dispositivo, então o limite segura tentativas em massa.
        ("GET", "/api/v1/devices/agents/{agentId}/ws", RateLimitPolicies.Pairing),
        ("GET", "/api/v1/devices/agents/{agentId}/ws/handover", RateLimitPolicies.Pairing),

        // Conferência do token do agente já pareado: balde próprio, para não gastar a cota do pareamento (e nem o contrário).
        ("GET", "/api/v1/devices/agents/{agentId}/token", RateLimitPolicies.AgentToken),

        // Manutenção remota de um agente (ver o registro, atualizar, reiniciar): limite por conta, baixo.
        ("POST", "/api/v1/devices/agents/{id:guid}/logs", RateLimitPolicies.Maintenance),
        ("POST", "/api/v1/devices/agents/{id:guid}/maintenance", RateLimitPolicies.Maintenance),
        ("POST", "/api/v1/devices/agents/{id:guid}/wake", RateLimitPolicies.PcWake),

        // Comandos da TV: segurar uma tecla repete várias vezes por segundo, então o limite é por usuário e alto.
        ("POST", "/api/v1/tv/keys", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/text", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/power/off", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/wake", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/power/on", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/pair", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/presence", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/permission/lease", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/settings/open", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/inputs/refresh", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/inputs/select", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/shortcuts/refresh", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/adb/rebind", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/cleanup", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/shortcuts/{id:guid}/launch", RateLimitPolicies.Commands),
        ("PUT", "/api/v1/tv/shortcuts/order", RateLimitPolicies.Commands),
        ("PATCH", "/api/v1/tv/shortcuts/{id:guid}", RateLimitPolicies.Commands),

        // Ordem de um atalho do iPhone: rota anônima, a chave do atalho é a credencial; o limite é por IP.
        ("POST", "/api/v1/shortcuts/tv", RateLimitPolicies.Siri),
        // Controle do PC: o movimento do mouse tem balde próprio e largo (dezenas por segundo); cliques, teclas, texto e mídia, um de 600 por minuto (o volume segurado passa dos 300 dos comandos); energia e favoritos, um baixo; o estado, o dos comandos.
        ("POST", "/api/v1/pc/pointer", RateLimitPolicies.PcPointer),
        ("POST", "/api/v1/pc/click", RateLimitPolicies.PcInput),
        ("POST", "/api/v1/pc/key", RateLimitPolicies.PcInput),
        ("POST", "/api/v1/pc/key/release", RateLimitPolicies.PcKeyRelease),
        ("POST", "/api/v1/pc/text", RateLimitPolicies.PcInput),
        ("POST", "/api/v1/pc/media", RateLimitPolicies.PcInput),
        ("POST", "/api/v1/pc/zoom", RateLimitPolicies.PcInput),
        ("POST", "/api/v1/pc/volume", RateLimitPolicies.PcInput),
        ("POST", "/api/v1/pc/power", RateLimitPolicies.PcPower),
        ("GET", "/api/v1/pc/power/lid", RateLimitPolicies.PcPower),
        ("POST", "/api/v1/pc/power/lid", RateLimitPolicies.PcPower),
        ("POST", "/api/v1/pc/apps/{appId}/launch", RateLimitPolicies.PcPower),
        // O que toca é lido a cada poucos segundos com a tela da mídia aberta: o balde da entrada. A área de transferência pode ter uma senha:
        // o balde baixo da energia.
        ("GET", "/api/v1/pc/now-playing", RateLimitPolicies.PcInput),
        ("POST", "/api/v1/pc/clipboard/read", RateLimitPolicies.PcPower),
        ("POST", "/api/v1/pc/clipboard/write", RateLimitPolicies.PcPower),
        ("GET", "/api/v1/pc/status", RateLimitPolicies.Commands),
        ("POST", "/api/v1/pc/rtc/ice", RateLimitPolicies.PcRtc),
        ("POST", "/api/v1/pc/rtc/offer", RateLimitPolicies.PcRtc),
        ("POST", "/api/v1/pc/rtc/{sessionId:guid}/candidates", RateLimitPolicies.PcRtc),
        ("POST", "/api/v1/pc/rtc/{sessionId:guid}/close", RateLimitPolicies.PcRtc),
        ("POST", "/api/v1/pc/rtc/{sessionId:guid}/extend", RateLimitPolicies.PcRtc),
        ("*", "/api/v1/pc/files/*", RateLimitPolicies.PcFiles),
        ("*", "/api/v1/pc/pcs/*", RateLimitPolicies.Commands),
        ("POST", "/api/v1/pc/share-links/accept", RateLimitPolicies.Commands),

        // TV Livre: cada rota que escreve ou fala com a TV leva o limite de comandos.
        ("POST", "/api/v1/tv/livre/refresh", RateLimitPolicies.Commands),
        ("PUT", "/api/v1/tv/livre/config", RateLimitPolicies.Commands),
        ("PUT", "/api/v1/tv/livre/photo", RateLimitPolicies.Commands),
        ("DELETE", "/api/v1/tv/livre/photo", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/livre/apply", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/livre/install", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/livre/set-home", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/livre/restore", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/livre/sleep", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/livre/apps/visibility", RateLimitPolicies.Commands),
        ("POST", "/api/v1/shopping/operations", RateLimitPolicies.Commands),

        // Bilhete do fluxo de eventos: pedido a cada reconexão de cada tela, então tem balde próprio, largo e por conta.
        ("POST", "/api/v1/identity/auth/stream-ticket", RateLimitPolicies.StreamTicket),

        // Escritas de toque único nas telas de ajustes: o balde dos comandos, por conta, que nenhuma delas alcança sozinha.
        ("PATCH", "/api/v1/identity/passkeys/{id:guid}", RateLimitPolicies.Commands),
        ("DELETE", "/api/v1/identity/passkeys/{id:guid}", RateLimitPolicies.Commands),
        ("POST", "/api/v1/identity/sessions/{id:guid}/revoke", RateLimitPolicies.Commands),
        ("POST", "/api/v1/identity/sessions/others/revoke", RateLimitPolicies.Commands),
        ("POST", "/api/v1/identity/guests/{guestId:guid}/sessions/{id:guid}/revoke", RateLimitPolicies.Commands),
        ("POST", "/api/v1/identity/guests/{id:guid}/pause", RateLimitPolicies.Commands),
        ("POST", "/api/v1/identity/guests/{id:guid}/resume", RateLimitPolicies.Commands),
        ("POST", "/api/v1/identity/guests/{id:guid}/revoke", RateLimitPolicies.Commands),
        ("POST", "/api/v1/identity/guest-invites/{id:guid}/revoke", RateLimitPolicies.Commands),
        ("POST", "/api/v1/identity/guests/{id:guid}/people-manager", RateLimitPolicies.Login),
        ("DELETE", "/api/v1/identity/guests/{id:guid}/people-manager", RateLimitPolicies.Login),
        ("PUT", "/api/v1/identity/guests/{id:guid}/limits", RateLimitPolicies.Commands),
        ("POST", "/api/v1/identity/guests/{id:guid}/extra-minutes", RateLimitPolicies.Commands),
        ("POST", "/api/v1/devices/agents/{id:guid}/revoke", RateLimitPolicies.Commands),
        ("POST", "/api/v1/devices/agent-alerts/seen", RateLimitPolicies.Commands),
        ("POST", "/api/v1/devices/agent-alerts/{id:guid}/seen", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/layout", RateLimitPolicies.Commands),
        ("PUT", "/api/v1/tv/layout", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/siri/tokens", RateLimitPolicies.Commands),
        ("DELETE", "/api/v1/tv/siri/tokens/{id:guid}", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/tvs", RateLimitPolicies.Commands),
        ("PATCH", "/api/v1/tv/tvs/{id:guid}", RateLimitPolicies.Commands),
        ("DELETE", "/api/v1/tv/tvs/{id:guid}", RateLimitPolicies.Commands),
        ("PUT", "/api/v1/tv/tvs/{id:guid}/default", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/tvs/{id:guid}/open", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/tvs/{id:guid}/phone-access", RateLimitPolicies.Commands),
        ("POST", "/api/v1/tv/tvs/{id:guid}/phone-access/put", RateLimitPolicies.Commands),
        ("DELETE", "/api/v1/tv/tvs/{id:guid}/phone-access/{agentSlug}", RateLimitPolicies.Commands),
        ("PUT", "/api/v1/tv/tvs/{id:guid}/members", RateLimitPolicies.Commands),

        // Trocar o computador que controla a TV: ação rara de administrador, com o mesmo limite baixo das outras que pedem passkey.
        ("PUT", "/api/v1/tv/config/agent", RateLimitPolicies.Login),
    ];

    /// <summary>Rotas que escrevem e ficam sem limite, cada uma com o motivo. Linha sem rota, ou de rota que já tem limite, falha.</summary>
    private static readonly (string Method, string Pattern, string Reason)[] UnlimitedWrites =
    [
        ("POST", "/api/v1/identity/auth/logout", "sair precisa sempre encerrar a sessão de quem pede; um 429 a deixaria aberta"),
        ("POST", "/api/v1/devices/agents/prelogon-credential", "modo desligado: 404 fixo, que não lê nem escreve nada"),
        ("POST", "/api/v1/devices/agents/{id:guid}/prelogon/sessions", "modo desligado: 404 fixo, que não lê nem escreve nada"),
        ("POST", "/api/v1/devices/agents/{id:guid}/prelogon/sessions/{sessionId:guid}/approval", "modo desligado: 404 fixo, que não lê nem escreve nada"),
    ];

    /// <summary>Production é o que vai para o ar; Development acrescenta o OpenAPI e também não pode vazar rota.</summary>
    public static TheoryData<string> Environments => ["Production", "Development"];

    private Task<EdgeFactory> StartAsync(string environment) => GuardHost.StartAsync(postgres, environment);

    private static List<RouteEndpoint> RoutesOf(EdgeFactory factory) =>
        [.. factory.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>()];

    private static void PrintInventory(IEnumerable<RouteEndpoint> routes, string environment)
    {
        var output = TestContext.Current.TestOutputHelper;
        output?.WriteLine($"Inventário de rotas ({environment}):");
        foreach (var route in routes.OrderBy(r => RouteInspector.Pattern(r), StringComparer.Ordinal))
        {
            var kind = RouteInspector.Classify(route) switch
            {
                RouteKind.Public => "pública",
                RouteKind.StepUp => "step-up",
                RouteKind.Stream => "stream",
                _ => "protegida",
            };
            var limit = RouteInspector.RateLimitPolicy(route) ?? "-";
            output?.WriteLine($"  {RouteInspector.Describe(route),-62} módulo={RouteInspector.Module(RouteInspector.Pattern(route)),-9} {kind,-10} limite={limit}");
        }
    }

    [Theory]
    [MemberData(nameof(Environments))]
    public async Task EveryRoute_HasExplicitPolicyOrIsListedPublic(string environment)
    {
        await using var factory = await StartAsync(environment);
        var routes = RoutesOf(factory);
        PrintInventory(routes, environment);

        routes.Should().NotBeEmpty("sem rotas a varredura não provaria nada");
        RouteInspector.Violations(routes).Should().BeEmpty("toda rota declara a sua política ou está na lista de públicas");
    }

    [Theory]
    [MemberData(nameof(Environments))]
    public async Task AnonymousRequest_ToEveryNonPublicRoute_Returns401(string environment)
    {
        await using var factory = await StartAsync(environment);
        using var client = factory.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri("https://localhost"),
            HandleCookies = false,
            AllowAutoRedirect = false,
        });

        var failures = new List<string>();
        var checkedRoutes = 0;
        foreach (var route in RoutesOf(factory).Where(r => RouteInspector.Classify(r) != RouteKind.Public))
        {
            var methods = RouteInspector.Methods(route);
            var method = methods.Count == 0 ? HttpMethod.Get : new HttpMethod(methods[0]);
            var url = RouteInspector.FillSample(RouteInspector.Pattern(route));

            using var request = new HttpRequestMessage(method, url);
            request.Headers.Add(IdentityApp.ClientHeader, "web");

            // Sem corpo e sem Content-Type de propósito: a rota real tem de responder 401 (e não cair no 404 do
            // fallback de /api), então a autenticação vem antes de qualquer leitura de corpo.
            using var response = await client.SendAsync(request, TestContext.Current.CancellationToken);
            checkedRoutes++;

            if (response.StatusCode != HttpStatusCode.Unauthorized)
            {
                failures.Add($"{RouteInspector.Describe(route)} respondeu {(int)response.StatusCode} sem credencial (esperado 401)");
            }
        }

        checkedRoutes.Should().BeGreaterThan(0, "o Host precisa ter ao menos uma rota protegida");
        failures.Should().BeEmpty();
    }

    [Theory]
    [MemberData(nameof(Environments))]
    public async Task SensitiveRoutes_DeclareTheirRateLimitPolicy(string environment)
    {
        await using var factory = await StartAsync(environment);
        var routes = RoutesOf(factory);

        var failures = new List<string>();
        foreach (var (method, pattern, policy) in RateLimited)
        {
            var matching = routes.Where(r =>
                (pattern.EndsWith('*')
                    ? RouteInspector.Pattern(r).StartsWith(pattern[..^1], StringComparison.Ordinal)
                    : RouteInspector.Pattern(r) == pattern)
                && (method == "*" || RouteInspector.Methods(r).Contains(method, StringComparer.OrdinalIgnoreCase)));

            // Rota que ainda não existe não falha: a tabela é acrescida junto com a rota.
            foreach (var route in matching)
            {
                var declared = RouteInspector.RateLimitPolicy(route);
                if (declared != policy)
                {
                    failures.Add($"{RouteInspector.Describe(route)} declara limite '{declared ?? "nenhum"}' (esperado '{policy}')");
                }
            }
        }

        failures.Should().BeEmpty();
    }

    [Theory]
    [MemberData(nameof(Environments))]
    public async Task EveryWriteRoute_DeclaresARateLimitOrIsListedWithTheReason(string environment)
    {
        await using var factory = await StartAsync(environment);
        var routes = RoutesOf(factory);

        routes.Should().Contain(r => RouteInspector.WriteMethods(r).Count > 0, "sem rotas que escrevem a varredura não provaria nada");

        // Juntas num texto só, para a falha mostrar todas as rotas de uma vez.
        string.Join('\n', RouteInspector.RateLimitViolations(routes, UnlimitedWrites)).Should().BeEmpty(
            "toda rota que escreve declara uma política de RateLimitPolicies ou está nas exceções, com o motivo");
    }

    // Prova de que a varredura morde: rotas montadas à mão, cada uma violando uma parte da regra.

    private static RouteEndpoint Endpoint(string pattern, params object[] metadata) =>
        new(_ => Task.CompletedTask, RoutePatternFactory.Parse(pattern), 0, new EndpointMetadataCollection(metadata), pattern);

    private sealed class Authorize : IAuthorizeData
    {
        public string? Policy { get; set; }

        public string? Roles { get; set; }

        public string? AuthenticationSchemes { get; set; }
    }

    private sealed class Anonymous : IAllowAnonymous;

    [Fact]
    public void Scan_RejectsRouteWithoutExplicitPolicy()
    {
        var route = Endpoint("/api/v1/novo/segredo", new HttpMethodMetadata(["GET"]));

        RouteInspector.Violations([route]).Should().ContainSingle()
            .Which.Should().Contain("rota GET /api/v1/novo/segredo (módulo novo) sem política explícita e fora da lista de públicas");
    }

    [Fact]
    public void Scan_RejectsAnonymousRouteOutsideTheList()
    {
        var route = Endpoint("/api/v1/novo/aberta", new HttpMethodMetadata(["GET"]), new Anonymous());

        RouteInspector.Violations([route]).Should().ContainSingle().Which.Should().Contain("anônima e está fora da lista");
    }

    [Fact]
    public void Scan_RejectsListedRouteThatDoesNotAllowAnonymous()
    {
        var route = Endpoint("/api/v1/identity/info", new HttpMethodMetadata(["GET"]), new Authorize());

        RouteInspector.Violations([route]).Should().ContainSingle().Which.Should().Contain("não declara AllowAnonymous");
    }

    [Fact]
    public void Scan_RejectsUnlistedMethodOnAListedPattern()
    {
        // O GET está na lista; um POST anônimo no mesmo caminho não está.
        var route = Endpoint("/api/v1/identity/info", new HttpMethodMetadata(["POST"]), new Anonymous());

        RouteInspector.Violations([route]).Should().ContainSingle().Which.Should().Contain("fora da lista de públicas");
    }

    [Fact]
    public void Scan_AcceptsExplicitPolicyAndListedPublicRoute()
    {
        var protectedRoute = Endpoint("/api/v1/novo/dado", new HttpMethodMetadata(["GET"]), new Authorize());
        var publicRoute = Endpoint("/api/v1/identity/info", new HttpMethodMetadata(["GET"]), new Anonymous());

        RouteInspector.Violations([protectedRoute, publicRoute]).Should().BeEmpty();
    }

    [Theory]
    [InlineData("POST")]
    [InlineData("PUT")]
    [InlineData("PATCH")]
    [InlineData("DELETE")]
    public void RateLimitScan_RejectsAWriteWithoutALimit(string method)
    {
        var route = Endpoint("/api/v1/novo/dado", new HttpMethodMetadata([method]));

        RouteInspector.RateLimitViolations([route], []).Should().ContainSingle()
            .Which.Should().Contain($"{method} /api/v1/novo/dado").And.Contain("sem limite de taxa");
    }

    [Fact]
    public void RateLimitScan_RejectsAPolicyThatDoesNotExist_AndADisabledLimit()
    {
        var unknown = Endpoint("/api/v1/novo/a", new HttpMethodMetadata(["POST"]), new EnableRateLimitingAttribute("inventada"));
        var disabled = Endpoint(
            "/api/v1/novo/b", new HttpMethodMetadata(["POST"]), new EnableRateLimitingAttribute(RateLimitPolicies.Commands), new DisableRateLimitingAttribute());

        RouteInspector.RateLimitViolations([unknown, disabled], []).Should().HaveCount(2)
            .And.Contain(v => v.Contains("'inventada'", StringComparison.Ordinal))
            .And.Contain(v => v.Contains("POST /api/v1/novo/b", StringComparison.Ordinal));
    }

    [Fact]
    public void RateLimitScan_RejectsAnExceptionWithoutRoute_WithoutReason_AndOfALimitedRoute()
    {
        var limited = Endpoint("/api/v1/novo/a", new HttpMethodMetadata(["POST"]), new EnableRateLimitingAttribute(RateLimitPolicies.Commands));
        var open = Endpoint("/api/v1/novo/b", new HttpMethodMetadata(["POST"]));

        var violations = RouteInspector.RateLimitViolations(
            [limited, open],
            [("POST", "/api/v1/novo/a", "motivo"), ("POST", "/api/v1/novo/b", " "), ("DELETE", "/api/v1/novo/b", "motivo")]);

        violations.Should().HaveCount(3)
            .And.Contain(v => v.Contains("POST /api/v1/novo/a", StringComparison.Ordinal) && v.Contains("já declara", StringComparison.Ordinal))
            .And.Contain(v => v.Contains("POST /api/v1/novo/b", StringComparison.Ordinal) && v.Contains("sem motivo", StringComparison.Ordinal))
            .And.Contain(v => v.Contains("DELETE /api/v1/novo/b", StringComparison.Ordinal) && v.Contains("sem rota", StringComparison.Ordinal));
    }

    [Fact]
    public void RateLimitScan_AcceptsAReadALimitedWriteAndAListedException()
    {
        var read = Endpoint("/api/v1/novo/a", new HttpMethodMetadata(["GET"]));
        var limited = Endpoint("/api/v1/novo/a", new HttpMethodMetadata(["POST"]), new EnableRateLimitingAttribute(RateLimitPolicies.Commands));
        var listed = Endpoint("/api/v1/novo/b", new HttpMethodMetadata(["POST"]));

        RouteInspector.RateLimitViolations([read, limited, listed], [("POST", "/api/v1/novo/b", "motivo")]).Should().BeEmpty();
    }

    // A TV: cada rota declara a permissão da tabela (rota -> permissão), e a varredura morde quando não declara.

    [Theory]
    [MemberData(nameof(Environments))]
    public async Task EveryTvRoute_DeclaresItsPermission_AsInTheMap(string environment)
    {
        await using var factory = await StartAsync(environment);
        var routes = RoutesOf(factory);
        var policies = factory.Services.GetRequiredService<IAuthorizationPolicyProvider>();

        routes.Count(r => RouteInspector.Pattern(r).StartsWith("/api/v1/tv/", StringComparison.Ordinal))
            .Should().BeGreaterThan(TvPermissionMap.Routes.Count, "a varredura precisa ter visto as rotas da TV (e a pública /info)");
        (await TvPermissionMap.ViolationsAsync(routes, policies)).Should().BeEmpty(
            "toda rota da TV cita a política da sua permissão e está na tabela, e nenhuma rota de outro módulo carrega permissão da TV");
    }

    /// <summary>As políticas por permissão do catálogo, como o Host as registra, para avaliar rotas montadas à mão.</summary>
    private static DefaultAuthorizationPolicyProvider PermissionPolicies()
    {
        var options = new AuthorizationOptions();
        foreach (var permission in AccessPermissions.All)
        {
            var captured = permission;
            options.AddPolicy(AccessPermissions.Policy(captured), policy => policy.RequirePermission(captured));
        }

        options.AddPolicy(UniOverAuth.OwnerPolicy, policy => policy.RequireAccountRole(AccountRoles.Owner));

        // A política de confirmação com a passkey, como o Identity a monta: papel de administrador mais a confirmação da ação.
        options.AddPolicy(
            StepUp.Policy("tv.bind-agent"),
            policy => policy.RequireAccountRole(AccountRoles.Owner).AddRequirements(new StepUpRequirement("tv.bind-agent")));
        return new DefaultAuthorizationPolicyProvider(Microsoft.Extensions.Options.Options.Create(options));
    }

    private static Task<List<string>> TvViolationsOfAsync(RouteEndpoint route) =>
        TvPermissionMap.ViolationsAsync([route], PermissionPolicies());

    [Fact]
    public async Task TvScan_RejectsATvRouteOnTheOwnerOnlyDefault_WhichWouldHideItFromTheTable()
    {
        var route = Endpoint("/api/v1/tv/keys", new HttpMethodMetadata(["POST"]), new Authorize { Policy = UniOverAuth.OwnerPolicy });

        (await TvViolationsOfAsync(route)).Should().Contain(v => v.StartsWith("POST /api/v1/tv/keys:", StringComparison.Ordinal) && v.Contains("tv:control", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TvScan_RejectsATvRouteThatDeclaresAnotherPermission()
    {
        var route = Endpoint(
            "/api/v1/tv/keys", new HttpMethodMetadata(["POST"]), new Authorize { Policy = AccessPermissions.Policy(AccessPermissions.TvPower) });

        (await TvViolationsOfAsync(route)).Should().Contain(v => v.Contains("declara [tv:power]", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TvScan_RejectsANewTvRouteThatIsNotInTheTable()
    {
        var route = Endpoint(
            "/api/v1/tv/novidade", new HttpMethodMetadata(["POST"]), new Authorize { Policy = AccessPermissions.Policy(AccessPermissions.TvControl) });

        (await TvViolationsOfAsync(route)).Should().Contain(v => v.Contains("POST /api/v1/tv/novidade", StringComparison.Ordinal) && v.Contains("fora do mapa", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TvScan_RejectsATvPermissionOnARouteOutsideTheTv()
    {
        var route = Endpoint(
            "/api/v1/training/exercises", new HttpMethodMetadata(["GET"]), new Authorize { Policy = AccessPermissions.Policy(AccessPermissions.TvControl) });

        (await TvViolationsOfAsync(route)).Should().Contain(v => v.Contains("rota fora da TV com a permissão da TV 'tv:control'", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TvScan_AcceptsARouteThatDeclaresExactlyThePermissionOfItsLine()
    {
        var route = Endpoint(
            "/api/v1/tv/keys", new HttpMethodMetadata(["POST"]), new Authorize { Policy = AccessPermissions.Policy(AccessPermissions.TvControl) });

        // As demais linhas da tabela ficam sem rota (só há uma montada), mas a rota certa não gera nenhuma violação própria.
        (await TvViolationsOfAsync(route)).Should().NotContain(v => v.StartsWith("POST /api/v1/tv/keys:", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TvScan_AcceptsTheAdminRoutesDeclaredAsTheTableSays()
    {
        var read = Endpoint("/api/v1/tv/config", new HttpMethodMetadata(["GET"]), new Authorize { Policy = UniOverAuth.OwnerPolicy });
        var write = Endpoint(
            "/api/v1/tv/config/agent", new HttpMethodMetadata(["PUT"]), new Authorize { Policy = StepUp.Policy("tv.bind-agent") });

        (await TvViolationsOfAsync(read)).Should().NotContain(v => v.StartsWith("GET /api/v1/tv/config:", StringComparison.Ordinal));
        (await TvViolationsOfAsync(write)).Should().NotContain(v => v.StartsWith("PUT /api/v1/tv/config/agent:", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TvScan_RejectsAnAdminRouteThatIsOpenToTheGuest_ByTvPermission()
    {
        var route = Endpoint(
            "/api/v1/tv/config", new HttpMethodMetadata(["GET"]), new Authorize { Policy = AccessPermissions.Policy(AccessPermissions.TvModule) });

        var violations = await TvViolationsOfAsync(route);

        violations.Should().Contain(v => v.StartsWith("GET /api/v1/tv/config:", StringComparison.Ordinal) && v.Contains("permissão [module:tv]", StringComparison.Ordinal));
        violations.Should().Contain(v => v.StartsWith("GET /api/v1/tv/config:", StringComparison.Ordinal) && v.Contains("exatamente administrador", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TvScan_RejectsTheAgentSwitchWithoutThePasskeyConfirmation()
    {
        var route = Endpoint(
            "/api/v1/tv/config/agent", new HttpMethodMetadata(["PUT"]), new Authorize { Policy = UniOverAuth.OwnerPolicy });

        (await TvViolationsOfAsync(route)).Should().Contain(v =>
            v.StartsWith("PUT /api/v1/tv/config/agent:", StringComparison.Ordinal) && v.Contains("'tv.bind-agent'", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TvScan_RejectsAnAdminReadThatAsksForAConfirmationItsLineDoesNotHave()
    {
        var route = Endpoint(
            "/api/v1/tv/config", new HttpMethodMetadata(["GET"]), new Authorize { Policy = StepUp.Policy("tv.bind-agent") });

        (await TvViolationsOfAsync(route)).Should().Contain(v =>
            v.StartsWith("GET /api/v1/tv/config:", StringComparison.Ordinal) && v.Contains("deveria ser nenhuma", StringComparison.Ordinal));
    }

    // O Treino: cada rota declara uma política NOMEADA e a permissão da tabela (rota -> permissão); a varredura morde quando não.

    // Compras: a tabela é escrita por extenso (rota -> permissão). Rota nova só passa quando ganhar a sua linha aqui.
    private const string ShoppingPrefix = "/api/v1/shopping/";

    private static readonly (string Method, string Pattern, string Permission)[] ShoppingPermissions =
    [
        ("GET", "/api/v1/shopping/group", AccessPermissions.ShoppingModule),
        ("GET", "/api/v1/shopping/group/lists", AccessPermissions.ShoppingModule),
        ("GET", "/api/v1/shopping/group/members", AccessPermissions.ShoppingModule),
        ("GET", "/api/v1/shopping/group/people", AccessPermissions.ShoppingModule),
        ("POST", "/api/v1/shopping/group/leave", AccessPermissions.ShoppingModule),
        ("GET", "/api/v1/shopping/changes", AccessPermissions.ShoppingModule),
        ("GET", "/api/v1/shopping/purchases", AccessPermissions.ShoppingModule),
        ("GET", "/api/v1/shopping/products/{id:guid}/last-price", AccessPermissions.ShoppingModule),
        ("PUT", "/api/v1/shopping/group/members/{userId:guid}", AccessPermissions.ShoppingModule),
        ("PUT", "/api/v1/shopping/group/open", AccessPermissions.ShoppingModule),
        ("PUT", "/api/v1/shopping/products/{id:guid}", AccessPermissions.ShoppingModule),
        ("PUT", "/api/v1/shopping/list-items/{id:guid}", AccessPermissions.ShoppingModule),
        ("POST", "/api/v1/shopping/purchases/{id:guid}/open", AccessPermissions.ShoppingModule),
        ("PUT", "/api/v1/shopping/purchases/{id:guid}/budget", AccessPermissions.ShoppingModule),
        ("POST", "/api/v1/shopping/purchases/{id:guid}/close", AccessPermissions.ShoppingModule),
        ("PUT", "/api/v1/shopping/purchases/{purchaseId:guid}/items/{id:guid}", AccessPermissions.ShoppingModule),
        ("POST", "/api/v1/shopping/operations", AccessPermissions.ShoppingModule),

        // Economize: além do módulo, só o administrador (a política de dono não é permissão, então não entra aqui).
        ("GET", "/api/v1/shopping/advice", AccessPermissions.ShoppingModule),
        ("POST", "/api/v1/shopping/import/economize", AccessPermissions.ShoppingModule),
        ("GET", "/api/v1/shopping/import/economize", AccessPermissions.ShoppingModule),
        ("POST", "/api/v1/shopping/import/economize/file", AccessPermissions.ShoppingModule),

        // Convites do grupo: criar, listar e cancelar só para quem criou o grupo (conferido na rota); aceitar, quem tem o módulo.
        ("POST", "/api/v1/shopping/group/invites", AccessPermissions.ShoppingModule),
        ("GET", "/api/v1/shopping/group/invites", AccessPermissions.ShoppingModule),
        ("POST", "/api/v1/shopping/group/invites/{id:guid}/revoke", AccessPermissions.ShoppingModule),
        ("POST", "/api/v1/shopping/group/invites/accept", AccessPermissions.ShoppingModule),
    ];

    /// <summary>
    /// O que há de errado nas rotas de Compras: toda rota do módulo cita uma política nomeada com a permissão da sua
    /// linha, toda escrita tem limite de taxa, nenhuma rota de outro módulo carrega <c>module:shopping</c> e nenhuma
    /// linha da tabela fica sem rota.
    /// </summary>
    private static async Task<List<string>> ShoppingViolationsAsync(IEnumerable<RouteEndpoint> endpoints, IAuthorizationPolicyProvider policies)
    {
        var found = new List<string>();
        var covered = new HashSet<(string Method, string Pattern, string Permission)>();
        foreach (var endpoint in endpoints)
        {
            var pattern = RouteInspector.Pattern(endpoint);
            var label = RouteInspector.Describe(endpoint);
            var authorize = endpoint.Metadata.GetOrderedMetadata<IAuthorizeData>();
            var policy = authorize.Count == 0 ? null : await AuthorizationPolicy.CombineAsync(policies, authorize);
            var permissions = policy?.Requirements.OfType<PermissionRequirement>().Select(r => r.Permission).ToList() ?? [];

            if (!pattern.StartsWith(ShoppingPrefix, StringComparison.Ordinal))
            {
                found.AddRange(permissions
                    .Where(p => p == AccessPermissions.ShoppingModule)
                    .Select(p => $"{label}: rota fora de Compras com a permissão de Compras '{p}'"));
                continue;
            }

            // Política NOMEADA em cada rota: `.RequireAuthorization()` sem nome cai na padrão e passaria despercebido.
            if (authorize.Count == 0 || authorize.Any(a => string.IsNullOrWhiteSpace(a.Policy)))
            {
                found.Add($"{label}: rota de Compras sem política nomeada");
                continue;
            }

            var methods = RouteInspector.Methods(endpoint);
            if (methods.Count == 0)
            {
                found.Add($"{label}: rota de Compras sem método explícito");
                continue;
            }

            foreach (var method in methods)
            {
                var rule = ShoppingPermissions.SingleOrDefault(r =>
                    string.Equals(r.Method, method, StringComparison.OrdinalIgnoreCase) && r.Pattern == pattern);
                if (rule == default)
                {
                    found.Add($"{method} {pattern}: rota de Compras fora da tabela de permissões (rota nova precisa de política e de uma linha aqui)");
                    continue;
                }

                covered.Add(rule);
                if (permissions.Count != 1 || permissions[0] != rule.Permission)
                {
                    found.Add($"{method} {pattern}: permissão [{string.Join(", ", permissions)}], deveria ser só '{rule.Permission}'");
                }

                if (!HttpMethods.IsGet(method) && endpoint.Metadata.GetMetadata<Microsoft.AspNetCore.RateLimiting.EnableRateLimitingAttribute>()?.PolicyName != RateLimitPolicies.Commands)
                {
                    found.Add($"{method} {pattern}: escrita de Compras sem o limite de taxa dos comandos");
                }
            }
        }

        found.AddRange(ShoppingPermissions.Except(covered).Select(r => $"{r.Method} {r.Pattern}: linha da tabela de Compras sem rota"));
        return found;
    }

    [Theory]
    [MemberData(nameof(Environments))]
    public async Task EveryShoppingRoute_DeclaresANamedPolicyAndItsPermission_AsInTheTable(string environment)
    {
        await using var factory = await StartAsync(environment);
        var routes = RoutesOf(factory);
        var policies = factory.Services.GetRequiredService<IAuthorizationPolicyProvider>();

        routes.Count(r => RouteInspector.Pattern(r).StartsWith(ShoppingPrefix, StringComparison.Ordinal))
            .Should().BeGreaterThanOrEqualTo(ShoppingPermissions.Length, "a varredura precisa ter visto as rotas de Compras");
        (await ShoppingViolationsAsync(routes, policies)).Should().BeEmpty(
            "toda rota de Compras cita uma política nomeada com a permissão da sua linha, e nenhuma rota de outro módulo carrega a permissão de Compras");
    }

    [Fact]
    public async Task ShoppingScan_RejectsARouteOutsideTheTable_ABarePolicy_AndAnotherPermission()
    {
        var policies = PermissionPolicies();
        var shopping = new Authorize { Policy = AccessPermissions.Policy(AccessPermissions.ShoppingModule) };
        var unknown = Endpoint("/api/v1/shopping/coupons", new HttpMethodMetadata(["GET"]), shopping);
        var bare = Endpoint("/api/v1/shopping/group", new HttpMethodMetadata(["GET"]), new Authorize());
        var other = Endpoint(
            "/api/v1/shopping/changes", new HttpMethodMetadata(["GET"]), new Authorize { Policy = AccessPermissions.Policy(AccessPermissions.TrainingModule) });
        var unlimited = Endpoint("/api/v1/shopping/operations", new HttpMethodMetadata(["POST"]), shopping);
        var foreign = Endpoint("/api/v1/training/routines", new HttpMethodMetadata(["GET"]), shopping);

        var violations = await ShoppingViolationsAsync([unknown, bare, other, unlimited, foreign], policies);

        violations.Should().Contain(v => v.StartsWith("GET /api/v1/shopping/coupons:", StringComparison.Ordinal) && v.Contains("fora da tabela", StringComparison.Ordinal));
        violations.Should().Contain(v => v.Contains("/api/v1/shopping/group", StringComparison.Ordinal) && v.Contains("sem política nomeada", StringComparison.Ordinal));
        violations.Should().Contain(v => v.StartsWith("GET /api/v1/shopping/changes:", StringComparison.Ordinal) && v.Contains("module:training", StringComparison.Ordinal));
        violations.Should().Contain(v => v.StartsWith("POST /api/v1/shopping/operations:", StringComparison.Ordinal) && v.Contains("limite de taxa", StringComparison.Ordinal));
        violations.Should().Contain(v => v.Contains("/api/v1/training/routines", StringComparison.Ordinal) && v.Contains("fora de Compras", StringComparison.Ordinal));
    }

    // Clima: a tabela é escrita por extenso. Rota nova só passa quando ganhar a sua linha aqui.
    private static readonly string[] ClimateRoutes =
    [
        "GET /api/v1/climate/units",
        "POST /api/v1/climate/units/off",
        "POST /api/v1/climate/units/{id:guid}/state",
        "PUT /api/v1/climate/units/{id:guid}/off-timer",
        "DELETE /api/v1/climate/units/{id:guid}/off-timer",
        "PUT /api/v1/climate/connection",
        "DELETE /api/v1/climate/connection",
        "GET /api/v1/climate/energy",
        "PUT /api/v1/climate/energy/price",
    ];

    // Aspirador: como a do Clima.
    private static readonly string[] VacuumRoutes =
    [
        "GET /api/v1/vacuum/robots",
        "POST /api/v1/vacuum/robots",
        "PATCH /api/v1/vacuum/robots/{id:guid}",
        "DELETE /api/v1/vacuum/robots/{id:guid}",
        "POST /api/v1/vacuum/robots/{id:guid}/carriers",
        "PUT /api/v1/vacuum/robots/{id:guid}/carriers/{agentId}/key",
        "DELETE /api/v1/vacuum/robots/{id:guid}/carriers/{agentId}",
        "GET /api/v1/vacuum/robots/{id:guid}/state",
        "POST /api/v1/vacuum/robots/{id:guid}/commands",
    ];

    [Theory]
    [MemberData(nameof(Environments))]
    public Task EveryClimateRoute_DeclaresItsPermission_AndNoOtherRouteCarriesIt(string environment) =>
        OnlyTheseRoutesCarryAsync(environment, "module:climate", "/api/v1/climate", ClimateRoutes);

    [Theory]
    [MemberData(nameof(Environments))]
    public Task EveryVacuumRoute_DeclaresItsPermission_AndNoOtherRouteCarriesIt(string environment) =>
        OnlyTheseRoutesCarryAsync(environment, "module:vacuum", "/api/v1/vacuum", VacuumRoutes);

    private async Task OnlyTheseRoutesCarryAsync(string environment, string permission, string prefix, string[] expected)
    {
        await using var factory = await StartAsync(environment);
        var policies = factory.Services.GetRequiredService<IAuthorizationPolicyProvider>();
        var carrying = new List<string>();
        foreach (var route in RoutesOf(factory))
        {
            var authorize = route.Metadata.GetOrderedMetadata<IAuthorizeData>();
            var policy = authorize.Count == 0 ? null : await AuthorizationPolicy.CombineAsync(policies, authorize);
            var permissions = policy?.Requirements.OfType<PermissionRequirement>().Select(r => r.Permission).ToList() ?? [];
            if (!permissions.Contains(permission))
            {
                RouteInspector.Pattern(route).Should().NotStartWith(prefix, "toda rota do módulo exige a permissão dele");
                continue;
            }

            permissions.Should().Equal(permission);
            policy!.Requirements.OfType<AccountRoleRequirement>().Should().NotBeEmpty();
            var method = RouteInspector.Methods(route).Single();
            carrying.Add($"{method} {RouteInspector.Pattern(route)}");
            if (!HttpMethods.IsGet(method))
            {
                route.Metadata.GetMetadata<EnableRateLimitingAttribute>()?.PolicyName.Should().Be(RateLimitPolicies.Commands);
            }
        }

        carrying.Should().BeEquivalentTo(expected);
    }

    [Theory]
    [MemberData(nameof(Environments))]
    public async Task EveryTrainingRoute_DeclaresANamedPolicyAndItsPermission_AsInTheMap(string environment)
    {
        await using var factory = await StartAsync(environment);
        var routes = RoutesOf(factory);
        var policies = factory.Services.GetRequiredService<IAuthorizationPolicyProvider>();

        routes.Count(r => RouteInspector.Pattern(r).StartsWith("/api/v1/training/", StringComparison.Ordinal))
            .Should().BeGreaterThanOrEqualTo(TrainingPermissionMap.Routes.Count + TrainingPermissionMap.AdminRoutes.Count, "a varredura precisa ter visto as 14 rotas do Treino");
        (await TrainingPermissionMap.ViolationsAsync(routes, policies)).Should().BeEmpty(
            "toda rota do Treino cita uma política nomeada, com a permissão da sua linha (ou a do dono, na importação), e nenhuma rota de outro módulo carrega a permissão do Treino");
    }

    private static Task<List<string>> TrainingViolationsOfAsync(params RouteEndpoint[] routes) =>
        TrainingPermissionMap.ViolationsAsync(routes, PermissionPolicies());

    [Fact]
    public async Task TrainingScan_RejectsATrainingRouteWithABareRequireAuthorization_ThatFallsOnTheOwnerOnlyDefault()
    {
        var route = Endpoint("/api/v1/training/routines", new HttpMethodMetadata(["GET"]), new Authorize());

        (await TrainingViolationsOfAsync(route)).Should().Contain(v => v.Contains("GET /api/v1/training/routines", StringComparison.Ordinal) && v.Contains("sem política nomeada", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TrainingScan_RejectsATrainingRouteWithoutAnyPolicy()
    {
        var route = Endpoint("/api/v1/training/routines", new HttpMethodMetadata(["GET"]));

        (await TrainingViolationsOfAsync(route)).Should().Contain(v => v.Contains("sem política nomeada", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TrainingScan_RejectsATrainingRouteOnTheOwnerOnlyPolicy_WhichWouldShutTheMembersOut()
    {
        var route = Endpoint("/api/v1/training/routines", new HttpMethodMetadata(["GET"]), new Authorize { Policy = UniOverAuth.OwnerPolicy });

        (await TrainingViolationsOfAsync(route)).Should().Contain(v =>
            v.StartsWith("GET /api/v1/training/routines:", StringComparison.Ordinal) && v.Contains("module:training", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TrainingScan_RejectsATrainingRouteThatDeclaresAnotherPermission()
    {
        var route = Endpoint(
            "/api/v1/training/routines", new HttpMethodMetadata(["GET"]), new Authorize { Policy = AccessPermissions.Policy(AccessPermissions.TvControl) });

        (await TrainingViolationsOfAsync(route)).Should().Contain(v => v.Contains("declara [tv:control]", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TrainingScan_RejectsANewTrainingRouteThatIsNotInTheTable()
    {
        var route = Endpoint(
            "/api/v1/training/medidas", new HttpMethodMetadata(["PUT"]), new Authorize { Policy = AccessPermissions.Policy(AccessPermissions.TrainingModule) });

        (await TrainingViolationsOfAsync(route)).Should().Contain(v => v.Contains("PUT /api/v1/training/medidas", StringComparison.Ordinal) && v.Contains("fora do mapa", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TrainingScan_RejectsTheCatalogImportOpenToTheMembers()
    {
        var route = Endpoint(
            "/api/v1/training/catalog/imports/wger", new HttpMethodMetadata(["POST"]), new Authorize { Policy = AccessPermissions.Policy(AccessPermissions.TrainingModule) });

        var violations = await TrainingViolationsOfAsync(route);

        violations.Should().Contain(v => v.StartsWith("POST /api/v1/training/catalog/imports/wger:", StringComparison.Ordinal) && v.Contains("permissão [module:training]", StringComparison.Ordinal));
        violations.Should().Contain(v => v.StartsWith("POST /api/v1/training/catalog/imports/wger:", StringComparison.Ordinal) && v.Contains("exatamente administrador", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TrainingScan_RejectsTheCatalogImportWithoutTheNamedOwnerPolicy()
    {
        var route = Endpoint("/api/v1/training/catalog/imports/wger", new HttpMethodMetadata(["POST"]), new Authorize());

        (await TrainingViolationsOfAsync(route)).Should().Contain(v => v.Contains("sem política nomeada", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TrainingScan_RejectsTheTrainingPermissionOnARouteOutsideTheTraining()
    {
        var route = Endpoint(
            "/api/v1/tv/state", new HttpMethodMetadata(["GET"]), new Authorize { Policy = AccessPermissions.Policy(AccessPermissions.TrainingModule) });

        (await TrainingViolationsOfAsync(route)).Should().Contain(v => v.Contains("rota fora do Treino com a permissão do Treino 'module:training'", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TrainingScan_AcceptsTheRoutesDeclaredAsTheTableSays()
    {
        var read = Endpoint(
            "/api/v1/training/routines", new HttpMethodMetadata(["GET"]), new Authorize { Policy = AccessPermissions.Policy(AccessPermissions.TrainingModule) });
        var import = Endpoint("/api/v1/training/catalog/imports/wger", new HttpMethodMetadata(["POST"]), new Authorize { Policy = UniOverAuth.OwnerPolicy });

        var violations = await TrainingViolationsOfAsync(read, import);

        // As demais linhas da tabela ficam sem rota (só há duas montadas), mas as rotas certas não geram violação própria.
        violations.Should().NotContain(v => v.StartsWith("GET /api/v1/training/routines:", StringComparison.Ordinal));
        violations.Should().NotContain(v => v.StartsWith("POST /api/v1/training/catalog/imports/wger:", StringComparison.Ordinal));
        violations.Should().OnlyContain(v => v.Contains("sem rota correspondente", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TrainingScan_FlagsEveryTableRowThatHasNoRoute()
    {
        var violations = await TrainingPermissionMap.ViolationsAsync([], PermissionPolicies());

        violations.Should().HaveCount(TrainingPermissionMap.Routes.Count + TrainingPermissionMap.AdminRoutes.Count);
    }

    [Fact]
    public void FillSample_ProducesRequestablePaths()
    {
        RouteInspector.FillSample("/api/v1/identity/passkeys/{id:guid}").Should().MatchRegex("^/api/v1/identity/passkeys/[0-9a-f-]{36}$");
        RouteInspector.FillSample("/api/v1/x/{name}/y/{n:int}").Should().Be("/api/v1/x/sample/y/1");
        RouteInspector.FillSample("/api/{**path}").Should().Be("/api/sample/path");
    }
}
