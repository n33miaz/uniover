using System.Diagnostics.CodeAnalysis;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Npgsql;
using UniOver.BuildingBlocks.Messaging;
using UniOver.BuildingBlocks.Persistence;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Identity.Bootstrap;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Features.Tvs;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.IntegrationTests.Tv;

internal sealed record TvAppOptions
{
    /// <summary>Limite da política de comandos; o padrão alto não atrapalha os testes que não falam de limite.</summary>
    public int CommandsPermitted { get; init; } = 100000;

    /// <summary>
    /// Sem nenhuma TV salva: o computador "PC Casa" é pareado, mas a TV que a aprovação criou é apagada. Por padrão ela
    /// fica (a TV padrão, ligada ao <c>pc-casa</c>), como numa instalação em uso.
    /// </summary>
    public bool WithoutTv { get; init; }

    /// <summary>A variável de ambiente antiga da TV (<c>Modules:Tv:AgentId</c>), que só a passagem de partida ainda lê.</summary>
    public string? LegacyAgentSlug { get; init; }

    /// <summary>Limite da política dos Atalhos do iPhone (por IP); o padrão alto só cai nos testes que falam de limite.</summary>
    public int SiriPermitted { get; init; } = 100000;

    /// <summary>
    /// Tira do host o laço dos desligamentos agendados: o teste chama o despachante à mão e confere cada rodada. O laço de
    /// verdade acorda no instante combinado (e o relógio falso o alcança num <c>Advance</c>), então ele chegaria antes do teste.
    /// </summary>
    public bool ManualPowerOff { get; init; }

    /// <summary>
    /// Quando informado, o banco do Identity é migrado só até a versão anterior às permissões, este gancho grava os dados
    /// "de antes" (convidados que já existiam) e só então as demais migrations rodam: o backfill é exercitado de verdade.
    /// </summary>
    public Func<Modules.Identity.Persistence.IdentityDbContext, Task>? SeedBeforeGrants { get; init; }

    /// <summary>Troca ou acrescenta serviços do host de teste (por exemplo, uma auditoria que falha de propósito).</summary>
    public Action<IServiceCollection>? ConfigureServices { get; init; }

    /// <summary>Settings of the host, over the ones every test of the TV has.</summary>
    public IReadOnlyDictionary<string, string?>? Settings { get; init; }

    /// <summary>Prazo de graça da presença em memória (0 nos testes comuns para a queda valer na hora).</summary>
    public int PresenceGraceSeconds { get; init; }
}

/// <summary>Os eventos de integração que um assinante de teste recebeu da outbox do módulo Tv.</summary>
internal sealed class TvEventsProbe
{
    public System.Collections.Concurrent.ConcurrentQueue<TvStateChanged> States { get; } = new();

    public System.Collections.Concurrent.ConcurrentQueue<TvWatchdogRecorded> Watchdogs { get; } = new();
}

internal sealed class StateChangedProbeHandler(TvEventsProbe probe) : IIntegrationEventHandler<TvStateChanged>
{
    public Task HandleAsync(TvStateChanged integrationEvent, CancellationToken cancellationToken)
    {
        probe.States.Enqueue(integrationEvent);
        return Task.CompletedTask;
    }
}

internal sealed class WatchdogProbeHandler(TvEventsProbe probe) : IIntegrationEventHandler<TvWatchdogRecorded>
{
    public Task HandleAsync(TvWatchdogRecorded integrationEvent, CancellationToken cancellationToken)
    {
        probe.Watchdogs.Enqueue(integrationEvent);
        return Task.CompletedTask;
    }
}

/// <summary>
/// Host real + Postgres real com Identity, Devices e Tv migrados, o dono logado e um agente pareado (o que controla a
/// TV), relógio falso e captura de log. O agente da TV é o <see cref="FakeAgent"/> que fala o contrato de verdade
/// pelo WebSocket do servidor de teste.
/// </summary>
internal sealed class TvApp : IAsyncDisposable
{
    public const string AgentSlug = "pc-casa";
    public const string ClientIp = "198.51.100.9";
    public const string UserAgentText = "pwa-teste/1.0";

    /// <summary>A última migration do Identity que existia antes das permissões (ver <see cref="TvAppOptions.SeedBeforeGrants"/>).</summary>
    private const string MigrationBeforeGrants = "20261020095337_AddGuestRoleAndInvites";

    private readonly EdgeFactory _root;
    private readonly WebApplicationFactory<Program> _factory;

    private TvApp(
        EdgeFactory root, WebApplicationFactory<Program> factory, TestDatabase database,
        FakeTimeProvider time, CapturingLoggerProvider logs, string ownerEmail, string ownerPassword)
    {
        _root = root;
        _factory = factory;
        Database = database;
        Time = time;
        Logs = logs;
        OwnerEmail = ownerEmail;
        OwnerPassword = ownerPassword;
        // A trilha dos comandos é gravada por uma fila, depois da resposta: o cliente de teste espera a fila esvaziar antes de
        // devolver a resposta, para os testes lerem a tabela logo em seguida sem esperas soltas (AuditDrain.Enabled = false a desliga).
        AuditDrain = new DrainAuditHandler(factory.Services);
        Client = factory.CreateDefaultClient(new Uri("https://localhost"), AuditDrain);
        Server = (TestServer)factory.Services.GetRequiredService<Microsoft.AspNetCore.Hosting.Server.IServer>();
    }

    public TestDatabase Database { get; }

    public FakeTimeProvider Time { get; }

    public CapturingLoggerProvider Logs { get; }

    public string OwnerEmail { get; }

    public string OwnerPassword { get; }

    public HttpClient Client { get; }

    internal DrainAuditHandler AuditDrain { get; }

    public TestServer Server { get; }

    public IServiceProvider Services => _factory.Services;

    public WebApplicationFactory<Program> SecondInstance() => _factory.WithWebHostBuilder(_ => { });

    public string SigningKey { get; private init; } = string.Empty;

    /// <summary>Token de acesso de outro usuário (a conta é única, então ele é assinado com a chave do teste).</summary>
    public string OtherUserToken(Guid? userId = null) => IdentityApp.CraftToken(
        SigningKey, Time.GetUtcNow().AddMinutes(-1), Time.GetUtcNow().AddHours(1), subject: userId ?? Guid.NewGuid());

    public LoggedIn Login { get; private set; } = null!;

    public PairedAgent Agent { get; private set; } = null!;

    public TvEventsProbe Events => Services.GetRequiredService<TvEventsProbe>();

    public IAgentPresenceReader Presence => Services.GetRequiredService<IAgentPresenceReader>();

    public static async Task<TvApp> StartAsync(PostgresFixture postgres, TvAppOptions? options = null)
    {
        ArgumentNullException.ThrowIfNull(postgres);
        options ??= new TvAppOptions();

        // Quem semeia entre migrations confere a própria sequência: esse caminho migra de verdade, do banco vazio.
        var database = options.SeedBeforeGrants is null
            ? await postgres.CreateMigratedDatabaseAsync(IdentityApp.CreateContext, DevicesApp.CreateContext, CreateContext)
            : await postgres.CreateDatabaseAsync();
        if (options.SeedBeforeGrants is { } seed)
        {
            await using (var identity = IdentityApp.CreateContext(database.OwnerConnection))
            {
                await identity.GetService<IMigrator>().MigrateAsync(MigrationBeforeGrants, TestContext.Current.CancellationToken);
                await seed(identity);
                await identity.Database.MigrateAsync(TestContext.Current.CancellationToken);
            }

            await using (var devices = DevicesApp.CreateContext(database.OwnerConnection))
            {
                await devices.Database.MigrateAsync(TestContext.Current.CancellationToken);
            }

            await using (var tv = CreateContext(database.OwnerConnection))
            {
                await tv.Database.MigrateAsync(TestContext.Current.CancellationToken);
            }
        }

        var password = IdentityApp.NewPassword();
        var ownerEmail = "dono@uniover.test";
        var time = new FakeTimeProvider(
            new DateTimeOffset(DateTimeOffset.UtcNow.Ticks / TimeSpan.TicksPerSecond * TimeSpan.TicksPerSecond, TimeSpan.Zero));
        var logs = new CapturingLoggerProvider();

        var signingKey = IdentityApp.NewKey();
        var settings = new Dictionary<string, string?>
        {
            ["ConnectionStrings:Default"] = database.RuntimeConnection,
            ["Modules:Identity:Jwt:SigningKey"] = signingKey,
            ["Modules:Identity:Passkeys:RpId"] = "localhost",
            ["Modules:Identity:Passkeys:Origins:0"] = "https://localhost",
            ["Modules:Devices:Pairing:RequireStepUp"] = "false",
            // Sem graça de presença por padrão: os testes comuns conferem a queda na hora.
            ["Modules:Devices:Transport:PresenceGraceSeconds"] = options.PresenceGraceSeconds.ToString(System.Globalization.CultureInfo.InvariantCulture),
            // O relógio dos testes não anda sozinho: a espera da partida do servidor só entra em quem a pede.
            ["Modules:Devices:Transport:StartWindowSeconds"] = "0",
            ["RateLimiting:login:Permitted"] = "100000",
            ["RateLimiting:refresh:Permitted"] = "100000",
            ["RateLimiting:pairing:Permitted"] = "100000",
            ["RateLimiting:siri:Permitted"] = options.SiriPermitted.ToString(System.Globalization.CultureInfo.InvariantCulture),
            ["RateLimiting:commands:Permitted"] = options.CommandsPermitted.ToString(System.Globalization.CultureInfo.InvariantCulture),
            ["Logging:LogLevel:Default"] = "Debug",

            // Desligados (o padrão) o Clima e o Aspirador não mapeiam as rotas, e a varredura do acesso do convidado precisa vê-las.
            ["Modules:Climate:Enabled"] = "true",
            ["Modules:Vacuum:Enabled"] = "true",

            // O IP real do cliente só aparece na auditoria com os cabeçalhos de proxy ligados.
            ["ForwardedHeaders:Enabled"] = "true",
            ["UNIOVER_OWNER_EMAIL"] = ownerEmail,
            ["UNIOVER_OWNER_PASSWORD"] = password,
        };

        if (options.LegacyAgentSlug is { } legacy)
        {
            settings["Modules:Tv:AgentId"] = legacy;
        }

        foreach (var (name, value) in options.Settings ?? new Dictionary<string, string?>())
        {
            settings[name] = value;
        }

        var root = new EdgeFactory("Development", settings);
        var factory = root.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<TimeProvider>();
            services.AddSingleton<TimeProvider>(time);
            services.AddSingleton<ILoggerProvider>(logs);
            services.AddSingleton<TvEventsProbe>();
            services.AddScoped<IIntegrationEventHandler<TvStateChanged>, StateChangedProbeHandler>();
            services.AddScoped<IIntegrationEventHandler<TvWatchdogRecorded>, WatchdogProbeHandler>();
            if (options.ManualPowerOff)
            {
                services.Remove(services.Single(d => d.ServiceType == typeof(Microsoft.Extensions.Hosting.IHostedService)
                    && d.ImplementationType == typeof(Modules.Tv.Features.PowerSchedule.ScheduledPowerOffWorker)));
            }

            options.ConfigureServices?.Invoke(services);
        }));

        var app = new TvApp(root, factory, database, time, logs, ownerEmail, password) { SigningKey = signingKey };
        await factory.Services.GetRequiredService<OwnerBootstrapService>().Completion;
        app.Login = await app.LoginAsync();
        app.Agent = await app.PairAsync("PC Casa", keepTv: !options.WithoutTv);
        app.Services.GetRequiredService<Modules.Tv.Ports.ITvAgentResolver>().Invalidate();
        return app;
    }

    /// <summary>
    /// Roda de novo a passagem que a partida faz com a variável antiga. O host de teste sobe antes de o computador ser pareado
    /// (a partida real encontra o computador já pareado), por isso o teste a chama depois do pareamento, como numa partida seguinte.
    /// </summary>
    public async Task RunLegacyImportAsync()
    {
        var import = Services.GetServices<Microsoft.Extensions.Hosting.IHostedService>()
            .OfType<Modules.Tv.Adapters.LegacyAgentImport>().Single();
        await import.StartAsync(TestContext.Current.CancellationToken);
    }

    /// <summary>Várias partidas ao mesmo tempo, como duas instâncias da API subindo juntas.</summary>
    public async Task RunLegacyImportConcurrentlyAsync(int instances)
    {
        var import = Services.GetServices<Microsoft.Extensions.Hosting.IHostedService>()
            .OfType<Modules.Tv.Adapters.LegacyAgentImport>().Single();
        await Task.WhenAll(Enumerable.Range(0, instances).Select(_ => import.StartAsync(TestContext.Current.CancellationToken)));
    }

    public static TvDbContext CreateContext(string connection)
    {
        var builder = new DbContextOptionsBuilder<TvDbContext>();
        ModuleDatabase.Configure(builder, connection, TvDbContext.SchemaName, typeof(TvDbContext).Assembly);
        return new TvDbContext(builder.Options);
    }

    /// <summary>Contexto com o papel dono, só para o teste inspecionar o banco.</summary>
    public TvDbContext Db() => CreateContext(Database.OwnerConnection);

    /// <summary>Contexto do Identity com o papel dono, só para o teste inspecionar o banco.</summary>
    public Modules.Identity.Persistence.IdentityDbContext Identity() => IdentityApp.CreateContext(Database.OwnerConnection);

    public Task<FakeAgent> ConnectAsync() => ConnectAsync(Agent);

    public Task<FakeAgent> ConnectAsync(PairedAgent agent) => FakeAgent.ConnectAsync(Server, agent.Slug, agent.Token);

    public async Task<FakeAgent> ConnectAndWaitAsync()
    {
        var agent = await ConnectAsync();
        await WaitUntilAsync(() => Presence.Get(Agent.Slug)?.Connected == true, "agente conectado");
        return agent;
    }

    /// <summary>
    /// O agente já mandou o hello e declara só o que um agente antigo declara (sem o desligar com leitura). Sem o hello a
    /// presença não tem capacidade nenhuma, e a API não manda <c>POWER</c> às cegas nesse estado.
    /// </summary>
    public async Task DeclareLegacyAgentAsync(FakeAgent agent)
    {
        ArgumentNullException.ThrowIfNull(agent);
        await agent.SendHelloAsync("1.0.0", "tv.remote", "tv.kind.android");
        await WaitUntilAsync(() => Presence.Get(Agent.Slug)?.Capabilities.Contains("tv.remote") == true, "capacidades do agente");
    }

    public async Task<HttpResponseMessage> SendAsync(
        HttpMethod method, string url, object? body = null, string? bearer = "", string? forwardedFor = ClientIp, string? userAgent = UserAgentText,
        Guid? idempotencyKey = null, HttpClient? client = null)
    {
        using var request = new HttpRequestMessage(method, url);
        if (body is not null)
        {
            request.Content = JsonContent.Create(body);
        }

        // "" significa "o dono logado"; nulo significa "sem credencial".
        var token = bearer == string.Empty ? Login.AccessToken : bearer;
        if (token is not null)
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        }

        if (forwardedFor is not null)
        {
            request.Headers.Add("X-Forwarded-For", forwardedFor);
        }

        if (userAgent is not null)
        {
            request.Headers.TryAddWithoutValidation("User-Agent", userAgent);
        }

        if (method == HttpMethod.Post || method == HttpMethod.Put || method == HttpMethod.Patch || method == HttpMethod.Delete)
        {
            request.Headers.Add("Idempotency-Key", (idempotencyKey ?? Guid.NewGuid()).ToString());
        }

        return await (client ?? Client).SendAsync(request, TestContext.Current.CancellationToken);
    }

    public Task<HttpResponseMessage> PostAsync(string url, object? body = null, string? bearer = "") =>
        SendAsync(HttpMethod.Post, url, body, bearer);

    public Task<HttpResponseMessage> GetAsync(string url, string? bearer = "") =>
        SendAsync(HttpMethod.Get, url, bearer: bearer);

    public static Task<JsonElement> JsonAsync(HttpResponseMessage response) => IdentityApp.JsonAsync(response);

    private async Task<LoggedIn> LoginAsync()
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/v1/identity/auth/login")
        {
            Content = JsonContent.Create(new { email = OwnerEmail, password = OwnerPassword }),
        };
        request.Headers.Add(IdentityApp.ClientHeader, "web");
        using var response = await Client.SendAsync(request, TestContext.Current.CancellationToken);
        response.EnsureSuccessStatusCode();
        var body = await IdentityApp.JsonAsync(response);
        var cookie = IdentityApp.Cookies(response).Single(c => c.Name == "uo_rt");
        return new LoggedIn(body.GetProperty("accessToken").GetString()!, cookie.Value, cookie, body);
    }

    /// <summary>Pareamento completo pelo fluxo HTTP (start, aprovação, consulta) para ter um token de dispositivo real.</summary>
    public async Task<PairedAgent> PairAsync(string name, bool keepTv = false)
    {
        using var start = await SendAsync(
            HttpMethod.Post, "/api/v1/devices/pairing/start", new { agentName = name, platform = "windows", agentVersion = "0.1.0" }, bearer: null);
        start.EnsureSuccessStatusCode();
        var started = await JsonAsync(start);

        using var approve = await SendAsync(
            HttpMethod.Post, "/api/v1/devices/pairing/approve", new { userCode = started.GetProperty("userCode").GetString() });
        approve.EnsureSuccessStatusCode();
        var approved = await JsonAsync(approve);
        var agentId = approved.GetProperty("id").GetGuid();

        // A aprovação cria a TV do computador. Só a do primeiro computador fica (a TV da instalação); as demais os testes montam.
        if (!keepTv)
        {
            await using (var tv = Db())
            {
                var slug = approved.GetProperty("slug").GetString();
                var created = await tv.Tvs.Where(t => t.AgentSlug == slug).Select(t => t.Id).ToListAsync();
                await tv.TvMembers.Where(m => created.Contains(m.TvId)).ExecuteDeleteAsync();
                await tv.Tvs.Where(t => created.Contains(t.Id)).ExecuteDeleteAsync();
            }
        }

        using var poll = await SendAsync(
            HttpMethod.Post, "/api/v1/devices/pairing/poll",
            new { pairingId = started.GetProperty("pairingId").GetGuid(), deviceCode = started.GetProperty("deviceCode").GetString() },
            bearer: null);
        poll.EnsureSuccessStatusCode();
        var polled = await JsonAsync(poll);
        return new PairedAgent(agentId, polled.GetProperty("agentId").GetString()!, polled.GetProperty("deviceToken").GetString()!);
    }

    // ---- SSE ----

    /// <summary>Bilhete do fluxo ao vivo; <paramref name="bearer"/> vazio é o dono logado, ou o JWT de um convidado.</summary>
    public async Task<string> StreamTicketAsync(string? bearer = "")
    {
        using var response = await PostAsync("/api/v1/identity/auth/stream-ticket", bearer: bearer);
        response.EnsureSuccessStatusCode();
        return IdentityApp.Cookies(response).Single(c => c.Name == "uo_st").Value;
    }

    // ---- convidados e permissões ----

    /// <summary>
    /// Convidado novo, com as permissões dadas (sem lista, o modelo "só controle da TV" de hoje). Cada um aceita o convite
    /// vindo de um IP próprio: o limite do aceite é por IP (dez por minuto), e uma matriz de testes cria vários.
    /// </summary>
    public async Task<GuestSession> NewGuestAsync(string label, IReadOnlyCollection<string>? permissions, int ipSuffix)
    {
        var (_, token) = await GuestSeed.InsertInviteAsync(Database, Time.GetUtcNow(), label, permissions: permissions);
        var email = GuestSeed.NewEmail();
        var password = GuestSeed.NewPassword();
        using var response = await GuestSeed.AcceptAsync(
            Client, token, email, password, forwardedFor: $"203.0.113.{ipSuffix}");
        var login = await GuestSeed.ReadLoginAsync(response);
        await GuestSeed.WaitForIdentityOutboxAsync(Database);

        await using var db = this.Identity();
        var user = await db.Users.SingleAsync(u => u.Email == email, TestContext.Current.CancellationToken);
        return new GuestSession(user.Id, email, password, login);
    }

    /// <summary>A guest who uses the TV of the house: the default TV is shared with them, as nobody sees it otherwise.</summary>
    public async Task<GuestSession> NewHouseGuestAsync(string label, IReadOnlyCollection<string>? permissions, int ipSuffix)
    {
        var guest = await NewGuestAsync(label, permissions, ipSuffix);
        await ShareDefaultTvAsync(guest.UserId);
        return guest;
    }

    /// <summary>Makes the administrator a member of the TV of a PC that is not theirs.</summary>
    public Task ShareWithOwnerAsync(string agentSlug) =>
        ExecuteSqlAsync("INSERT INTO tv.tv_members (tv_id, user_id, added_at) SELECT t.id, a.paired_by, now() "
            + $"FROM tv.tvs t, devices.agents a WHERE t.agent_slug = '{agentSlug}' AND a.slug = '{AgentSlug}'");

    public Task ShareDefaultTvAsync(Guid userId) =>
        ExecuteSqlAsync($"INSERT INTO tv.tv_members (tv_id, user_id, added_at) SELECT id, '{userId}', now() FROM tv.tvs WHERE is_default");

    /// <summary>
    /// Runs the last conversion of implicit access as if it had never run. The start of the host already ran it on an empty
    /// database, so a test about it first forgets the record.
    /// </summary>
    public async Task ConvertImplicitAccessAsync()
    {
        await ExecuteSqlAsync("DELETE FROM tv.tv_implicit_access_end");
        (await ConversionOf(Services).AttemptAsync(TestContext.Current.CancellationToken)).Should().Be(ImplicitAccessConversion.Outcome.Finished);
    }

    public static ImplicitAccessConversion ConversionOf(IServiceProvider services) =>
        services.GetServices<Microsoft.Extensions.Hosting.IHostedService>().OfType<ImplicitAccessConversion>().Single();

    /// <summary>Cadastra a passkey do dono num autenticador virtual (pré-requisito de toda ação que pede confirmação).</summary>
    public async Task RegisterOwnerPasskeyAsync(VirtualAuthenticator authenticator)
    {
        using var options = await SendAsync(
            HttpMethod.Post, "/api/v1/identity/passkeys/registration/options", new { password = OwnerPassword });
        options.EnsureSuccessStatusCode();
        var body = await JsonAsync(options);

        using var complete = await SendAsync(
            HttpMethod.Post,
            "/api/v1/identity/passkeys/registration/complete",
            new
            {
                challengeId = body.GetProperty("challengeId").GetGuid(),
                name = "teste",
                credential = authenticator.CreateAttestation(body.GetProperty("options")),
            });
        complete.EnsureSuccessStatusCode();
    }

    /// <summary>Confirmação por passkey de uma ação do dono (vale por poucos minutos e só para essa ação).</summary>
    public async Task ConfirmOwnerActionAsync(VirtualAuthenticator authenticator, string action)
    {
        using var options = await SendAsync(HttpMethod.Post, "/api/v1/identity/step-up/options", new { action });
        options.EnsureSuccessStatusCode();
        var body = await JsonAsync(options);

        using var complete = await SendAsync(
            HttpMethod.Post,
            "/api/v1/identity/step-up/complete",
            new
            {
                challengeId = body.GetProperty("challengeId").GetGuid(),
                credential = authenticator.CreateAssertion(body.GetProperty("options")),
            });
        complete.EnsureSuccessStatusCode();
    }

    /// <summary>O dono troca as permissões de um convidado pela API, com a confirmação por passkey que a rota exige.</summary>
    public async Task<HttpStatusCode> ChangeGuestPermissionsAsync(
        VirtualAuthenticator authenticator, Guid guestId, IReadOnlyCollection<string> permissions)
    {
        await ConfirmOwnerActionAsync(authenticator, StepUpActions.PermissionsChange);
        using var response = await SendAsync(HttpMethod.Put, $"/api/v1/identity/guests/{guestId}/permissions", new { permissions });
        return response.StatusCode;
    }

    public async Task<HttpResponseMessage> OpenEventsAsync(string? cookieTicket, string query = "")
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, $"/api/v1/tv/events{query}");
        if (cookieTicket is not null)
        {
            request.Headers.Add("Cookie", $"uo_st={cookieTicket}");
        }

        return await Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, TestContext.Current.CancellationToken);
    }

    // ---- conversa com o agente falso ----

    public static JsonObject Ok() => new() { ["ok"] = true };

    public static JsonObject Failed(string code) =>
        new() { ["ok"] = false, ["error"] = new JsonObject { ["code"] = code, ["message"] = "falhou" } };

    /// <summary>Lê o próximo comando que a API mandou ao agente falso.</summary>
    public static async Task<JsonElement> NextCommandAsync(FakeAgent agent) => (await agent.ReceiveAsync())!.Value;

    /// <summary>Responde o comando como o agente de verdade: <c>command.result.v1</c> apontando para o id dele.</summary>
    public static Task ReplyAsync(FakeAgent agent, JsonElement command, JsonObject? result = null) =>
        agent.SendTextAsync(agent.Envelope("command.result.v1", result ?? Ok(), command.GetProperty("id").GetGuid()));

    public static JsonObject StateBody(
        string power = "on", int? volume = 12, string? app = "com.exemplo.video", string connection = "hot", string? adbPermission = null, string? adbPermissionReason = null,
        string[]? wakeHints = null)
    {
        var body = new JsonObject
        {
            ["power"] = power,
            ["volume"] = volume,
            ["app"] = app,
            ["connection"] = connection,
        };
        if (adbPermission is not null)
        {
            body["adbPermission"] = adbPermission;
        }

        if (adbPermissionReason is not null)
        {
            body["adbPermissionReason"] = adbPermissionReason;
        }

        if (wakeHints is not null)
        {
            body["wakeHints"] = new JsonArray(wakeHints.Select(hint => (JsonNode?)JsonValue.Create(hint)).ToArray());
        }

        return body;
    }

    public static JsonObject AppsBody(params (string Package, string? Label)[] apps) =>
        new()
        {
            ["apps"] = new JsonArray([.. apps.Select(a => (JsonNode)new JsonObject { ["package"] = a.Package, ["label"] = a.Label })]),
            ["at"] = "2026-10-19T12:00:00Z",
        };

    // ---- esperas ----

    private int _volume;

    /// <summary>Sends a state and waits for it. The messages of an agent are handled in order, so what it sent before was handled too.</summary>
    public async Task StateAsync(FakeAgent agent, string power = "on", string connection = "hot", string? mode = null)
    {
        ArgumentNullException.ThrowIfNull(agent);
        var volume = (++_volume % 90) + 1;
        var body = StateBody(power, volume, connection: connection);
        if (mode is not null) body["mode"] = mode;
        await agent.SendTextAsync(agent.Envelope("tv.state.v1", body));
        var states = Services.GetRequiredService<Modules.Tv.Ports.ITvStateStore>();
        await WaitUntilAsync(() => states.Last(Agent.Slug)?.Volume == volume, $"state {power} {connection} {mode}");
    }

    /// <summary>The TV, on, sends this list as many times and as far apart as it takes for the apps it lacks to be gone.</summary>
    public async Task SendUntilGoneAsync(FakeAgent agent, params (string Package, string? Label)[] apps)
    {
        ArgumentNullException.ThrowIfNull(agent);
        await StateAsync(agent);
        await agent.SendTextAsync(agent.Envelope("tv.apps.v1", AppsBody(apps)));
        await StateAsync(agent);
        Time.Advance(TimeSpan.FromMinutes(10));
        await agent.SendTextAsync(agent.Envelope("tv.apps.v1", AppsBody(apps)));
        await StateAsync(agent);
    }

    public static async Task WaitUntilAsync(Func<bool> condition, string what)
    {
        var deadline = DateTime.UtcNow + FakeAgent.Patience;
        while (DateTime.UtcNow < deadline)
        {
            if (condition())
            {
                return;
            }

            await Task.Delay(25, TestContext.Current.CancellationToken);
        }

        throw new TimeoutException($"Condição não atingida a tempo: {what}.");
    }

    public static async Task WaitUntilAsync(Func<Task<bool>> condition, string what)
    {
        var deadline = DateTime.UtcNow + FakeAgent.Patience;
        while (DateTime.UtcNow < deadline)
        {
            if (await condition())
            {
                return;
            }

            await Task.Delay(25, TestContext.Current.CancellationToken);
        }

        throw new TimeoutException($"Condição não atingida a tempo: {what}.");
    }

    /// <summary>
    /// Anda o relógio falso em passos curtos até a condição valer: a gravação do estado espera alguns segundos no
    /// relógio injetado, e o temporizador só nasce depois que a mensagem do agente é tratada.
    /// </summary>
    public async Task AdvanceUntilAsync(Func<Task<bool>> condition, string what)
    {
        var deadline = DateTime.UtcNow + FakeAgent.Patience;
        while (DateTime.UtcNow < deadline)
        {
            if (await condition())
            {
                return;
            }

            Time.Advance(TimeSpan.FromSeconds(1));
            await Task.Delay(25, TestContext.Current.CancellationToken);
        }

        throw new TimeoutException($"Condição não atingida a tempo: {what}.");
    }

    /// <summary>
    /// Deixa o relógio andar um pouco em passos curtos (cerca de um segundo real): o temporizador da gravação nasce em
    /// outra tarefa, depois da mensagem do agente, e um único salto grande poderia vir antes dele existir.
    /// </summary>
    public async Task SettleAsync()
    {
        for (var i = 0; i < 20; i++)
        {
            Time.Advance(TimeSpan.FromSeconds(2));
            await Task.Delay(50, TestContext.Current.CancellationToken);
        }
    }

    /// <summary>
    /// Deixa o agente "fora há muito tempo": o relógio passa da janela de reconexão do gateway, e daí em diante o comando
    /// falha na hora com 503 em vez de esperar a sessão voltar.
    /// </summary>
    public void PassReconnectGrace() => Time.Advance(Presence.ReconnectGrace + TimeSpan.FromSeconds(1));

    /// <summary>
    /// Waits until the API has taken the agent's reply to its command: the audit row is written only after that. A test
    /// that replied and still needs the clock calls this first, or <see cref="AdvanceWhilePendingAsync{T}"/> can run out
    /// the command's limit while the reply is on its way.
    /// </summary>
    public Task ReplyTakenAsync() => WaitUntilAsync(async () =>
    {
        await using var db = Db();
        return await db.CommandAudit.AnyAsync(TestContext.Current.CancellationToken);
    }, "resposta do agente lida pela API");

    /// <summary>Anda o relógio enquanto a tarefa não termina (o prazo de espera do agente corre no relógio injetado).</summary>
    public async Task<T> AdvanceWhilePendingAsync<T>(Task<T> task)
    {
        var deadline = DateTime.UtcNow + FakeAgent.Patience;
        while (!task.IsCompleted)
        {
            if (DateTime.UtcNow > deadline)
            {
                throw new TimeoutException("A requisição não terminou mesmo com o relógio andando.");
            }

            Time.Advance(TimeSpan.FromSeconds(10));
            await Task.Delay(25, TestContext.Current.CancellationToken);
        }

        return await task;
    }

    public async Task WaitForOutboxAsync(int expectedProcessed)
    {
        await WaitUntilAsync(async () =>
        {
            await using var db = Db();
            return await db.Set<OutboxMessage>().CountAsync(m => m.ProcessedAt != null, TestContext.Current.CancellationToken) >= expectedProcessed;
        }, $"outbox do Tv com {expectedProcessed} evento(s) entregue(s)");
    }

    /// <summary>
    /// Impressão de todas as tabelas do schema <c>tv</c> (contagem, maior <c>xmin</c> e hash do conteúdo). Qualquer
    /// INSERT, UPDATE ou DELETE muda a impressão, salvo o carimbo de entrega do outbox (veja abaixo).
    /// </summary>
    [SuppressMessage("Security", "CA2100:Review SQL queries for security vulnerabilities",
        Justification = "Nomes de tabela lidos do catálogo do próprio banco de teste.")]
    public async Task<string> TvFingerprintAsync(params string[] excludeTables)
    {
        await using var connection = new NpgsqlConnection(Database.OwnerConnection);
        await connection.OpenAsync(TestContext.Current.CancellationToken);

        var tables = new List<string>();
        await using (var list = new NpgsqlCommand(
            "SELECT table_name FROM information_schema.tables WHERE table_schema = 'tv' AND table_type = 'BASE TABLE' ORDER BY 1", connection))
        await using (var reader = await list.ExecuteReaderAsync(TestContext.Current.CancellationToken))
        {
            while (await reader.ReadAsync(TestContext.Current.CancellationToken))
            {
                tables.Add(reader.GetString(0));
            }
        }

        var parts = new List<string>();
        foreach (var table in tables.Where(t => !excludeTables.Contains(t, StringComparer.Ordinal)))
        {
            // A entrega do outbox roda em segundo plano e carimba a linha (tentativas, processado em, erro) a qualquer
            // momento; isso não é escrita do teste. Nessa tabela vale o que foi publicado: quais eventos e com que conteúdo.
            var fingerprint = table == "outbox_messages"
                ? "SELECT count(*), 0::bigint, coalesce(md5(string_agg(concat_ws('|', t.id, t.type, t.payload::text), ',' ORDER BY t.id)), '')"
                : "SELECT count(*), coalesce(max(t.xmin::text::bigint), 0), coalesce(md5(string_agg(t::text, ',' ORDER BY t::text)), '')";
            await using var command = new NpgsqlCommand($"{fingerprint} FROM \"tv\".\"{table}\" t", connection);
            await using var reader = await command.ExecuteReaderAsync(TestContext.Current.CancellationToken);
            await reader.ReadAsync(TestContext.Current.CancellationToken);
            parts.Add($"{table}:{reader.GetInt64(0)}:{reader.GetInt64(1)}:{reader.GetString(2)}");
        }

        return string.Join('|', parts);
    }

    [SuppressMessage("Security", "CA2100:Review SQL queries for security vulnerabilities",
        Justification = "SQL fixo do teste, sem texto de usuário.")]
    public async Task ExecuteSqlAsync(string sql)
    {
        await using var connection = new NpgsqlConnection(Database.OwnerConnection);
        await connection.OpenAsync(TestContext.Current.CancellationToken);
        await using var command = new NpgsqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync(TestContext.Current.CancellationToken);
    }

    public async ValueTask DisposeAsync()
    {
        Client.Dispose();
        await _root.DisposeAsync();

        // Cada teste tem o seu banco e, portanto, os seus pools: fechá-los evita esgotar o max_connections do contêiner.
        NpgsqlConnection.ClearAllPools();
    }
}

/// <summary>Espera a fila da trilha de comandos esvaziar antes de devolver a resposta ao teste.</summary>
internal sealed class DrainAuditHandler(IServiceProvider services) : DelegatingHandler
{
    public bool Enabled { get; set; } = true;

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        var response = await base.SendAsync(request, cancellationToken);
        if (Enabled)
        {
            await services.GetRequiredService<UniOver.Modules.Tv.Adapters.TvAuditQueue>().DrainAsync(TimeSpan.FromSeconds(30), cancellationToken);
        }

        return response;
    }
}
