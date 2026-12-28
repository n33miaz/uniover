using System.Globalization;
using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Npgsql;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Training;

namespace UniOver.IntegrationTests.Host.Vacuum;

/// <summary>
/// The robots of an account over HTTP. The namespace is under <c>Host</c>, as the one of Climate: the partition of the tests of the API
/// only takes the namespaces it already lists.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class VacuumRobotsTests(PostgresFixture postgres)
{
    private const string Module = "module:vacuum";
    private const string Robots = "/api/v1/vacuum/robots";
    private const string Audit = "/api/v1/identity/audit";
    private static readonly string HashA = new('a', 64);
    private static readonly string HashB = new('b', 64);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static readonly (HttpMethod Method, string Path)[] Routes =
    [
        (HttpMethod.Get, Robots),
        (HttpMethod.Post, Robots),
        (HttpMethod.Patch, $"{Robots}/{Guid.Empty}"),
        (HttpMethod.Delete, $"{Robots}/{Guid.Empty}"),
        (HttpMethod.Post, $"{Robots}/{Guid.Empty}/carriers"),
        (HttpMethod.Put, $"{Robots}/{Guid.Empty}/carriers/pc/key"),
        (HttpMethod.Delete, $"{Robots}/{Guid.Empty}/carriers/pc"),
        (HttpMethod.Get, $"{Robots}/{Guid.Empty}/state"),
        (HttpMethod.Post, $"{Robots}/{Guid.Empty}/commands"),
    ];

    private Task<TrainingApp> StartAsync(Action<IServiceCollection>? services = null) =>
        TrainingApp.StartAsync(postgres, new TrainingAppOptions
        {
            FakeClock = true,
            Extra = new Dictionary<string, string?> { ["Modules:Vacuum:Enabled"] = "true" },
            ConfigureServices = services,
        });

    [Fact]
    public async Task With_the_module_off_every_route_answers_404_and_the_trail_does_not_name_it()
    {
        await using var app = await TrainingApp.StartAsync(postgres, new TrainingAppOptions
        {
            Extra = new Dictionary<string, string?> { ["Modules:Vacuum:Enabled"] = "false" },
        });
        var owner = (await app.LoginAsync()).AccessToken;

        foreach (var (method, path) in Routes)
        {
            foreach (var bearer in new[] { owner, null })
            {
                (await StatusAsync(app, method, path, Body(method), bearer)).Should().Be(HttpStatusCode.NotFound, $"{method} {path}");
            }
        }

        (await OkAsync(app, HttpMethod.Get, Audit + "/sources", owner)).GetRawText().Should().NotContain("vacuum");
    }

    [Fact]
    public async Task Every_route_asks_for_a_session_and_for_the_permission()
    {
        await using var app = await StartAsync();
        var guest = (await app.NewGuestAsync("Alice", ["module:climate"], 11)).Login.AccessToken;

        foreach (var (method, path) in Routes)
        {
            (await StatusAsync(app, method, path, Body(method))).Should().Be(HttpStatusCode.Unauthorized, $"{method} {path}");
            (await StatusAsync(app, method, path, Body(method), guest)).Should().Be(HttpStatusCode.Forbidden, $"{method} {path}");
        }
    }

    [Fact]
    public async Task The_same_hash_twice_is_one_robot_with_the_name_it_had()
    {
        await using var app = await StartAsync();
        var owner = (await app.LoginAsync()).AccessToken;

        var first = await AddAsync(app, owner, "  Robô da Sala ", HashA);
        var again = await AddAsync(app, owner, "Outro nome", HashA);
        var other = await AddAsync(app, owner, "Quarto", HashB);

        again.GetRawText().Should().Be(first.GetRawText());
        first.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(["id", "name", "owned", "hash", "carriers"]);
        first.GetProperty("name").GetString().Should().Be("Robô da Sala");
        first.GetProperty("owned").GetBoolean().Should().BeTrue();
        first.GetProperty("hash").GetString().Should().Be(HashA);
        (await ListAsync(app, owner)).Select(r => r.GetRawText()).Should().Equal(first.GetRawText(), other.GetRawText());
    }

    [Fact]
    public async Task The_same_hash_at_the_same_time_is_one_robot()
    {
        await using var app = await StartAsync();
        var owner = (await app.LoginAsync()).AccessToken;

        var answers = await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => AddAsync(app, owner, "Sala", HashA)));

        answers.Select(Id).Distinct().Should().ContainSingle();
        (await CountAsync(app, "vacuum.robots")).Should().Be(1);
        (await CountAsync(app, "vacuum.robot_audit")).Should().Be(1);
    }

    [Fact]
    public async Task An_account_has_at_most_twenty_robots_even_when_they_arrive_together()
    {
        await using var app = await StartAsync();
        var owner = (await app.LoginAsync()).AccessToken;
        var guest = (await app.NewGuestAsync("Bia", [Module], 16)).Login.AccessToken;
        static string Hash(int n) => n.ToString("x64", CultureInfo.InvariantCulture);
        for (var n = 0; n < 18; n++)
        {
            await AddAsync(app, owner, "Sala", Hash(n));
        }

        var together = await Task.WhenAll(Enumerable.Range(18, 8)
            .Select(n => StatusAsync(app, HttpMethod.Post, Robots, new { name = "Sala", hash = Hash(n) }, owner)));

        together.Count(s => s == HttpStatusCode.OK).Should().Be(2);
        together.Count(s => s == HttpStatusCode.Conflict).Should().Be(6);
        (await ListAsync(app, owner)).Should().HaveCount(20);
        (await CountAsync(app, "vacuum.robot_audit")).Should().Be(20);
        await AddAsync(app, owner, "Sala", Hash(0));
        await AddAsync(app, guest, "Sala", Hash(99));
    }

    [Fact]
    public async Task The_robot_of_another_account_answers_as_one_that_does_not_exist()
    {
        await using var app = await StartAsync();
        var owner = (await app.LoginAsync()).AccessToken;
        var guest = (await app.NewGuestAsync("Bia", [Module], 12)).Login.AccessToken;
        var id = Id(await AddAsync(app, guest, "Robô da Bia", HashA));

        (await ListAsync(app, owner)).Should().BeEmpty("nem o administrador vê o robô de outra conta");
        Id(await AddAsync(app, owner, "Meu", HashA)).Should().NotBe(id, "o mesmo resumo em outra conta é outro robô");
        foreach (var (method, body) in new[] { (HttpMethod.Patch, (object?)new { name = "Tomado" }), (HttpMethod.Delete, null) })
        {
            var foreign = await ProblemAsync(app, method, $"{Robots}/{id}", body, owner);
            var missing = await ProblemAsync(app, method, $"{Robots}/{Guid.NewGuid()}", body, owner);
            foreign.Should().Be(missing);
            foreign.Status.Should().Be(HttpStatusCode.NotFound);
        }

        (await ListAsync(app, guest)).Should().ContainSingle().Which.GetProperty("name").GetString().Should().Be("Robô da Bia");
    }

    [Fact]
    public async Task The_holder_renames_and_removes_and_the_trail_has_each_change_by_id()
    {
        await using var app = await StartAsync();
        var owner = (await app.LoginAsync()).AccessToken;
        var guest = await app.NewGuestAsync("Bia", [Module], 13);
        var bearer = guest.Login.AccessToken;
        var id = Id(await AddAsync(app, bearer, "Nome secreto", HashA));

        app.Time!.Advance(TimeSpan.FromSeconds(1));
        (await StatusAsync(app, HttpMethod.Patch, $"{Robots}/{id}", new { name = "Cozinha" }, bearer)).Should().Be(HttpStatusCode.NoContent);
        (await StatusAsync(app, HttpMethod.Patch, $"{Robots}/{id}", new { name = "Cozinha" }, bearer)).Should().Be(HttpStatusCode.NoContent);
        (await ListAsync(app, bearer)).Should().ContainSingle().Which.GetProperty("name").GetString().Should().Be("Cozinha");
        app.Time.Advance(TimeSpan.FromSeconds(1));
        (await StatusAsync(app, HttpMethod.Delete, $"{Robots}/{id}", null, bearer)).Should().Be(HttpStatusCode.NoContent);
        (await StatusAsync(app, HttpMethod.Delete, $"{Robots}/{id}", null, bearer)).Should().Be(HttpStatusCode.NotFound);
        (await ListAsync(app, bearer)).Should().BeEmpty();

        var trail = await OkAsync(app, HttpMethod.Get, Audit + "?module=vacuum", owner);
        var items = trail.GetProperty("items").EnumerateArray().ToList();
        items.Select(i => i.GetProperty("action").GetString())
            .Should().Equal("vacuum.robot.remove", "vacuum.robot.rename", "vacuum.robot.add");
        items.Should().OnlyContain(i => i.GetProperty("target").GetString() == id
            && i.GetProperty("actor").GetProperty("id").GetGuid() == guest.UserId
            && i.GetProperty("outcome").GetString() == "success");
        trail.GetRawText().Should().NotContain("secreto").And.NotContain("Cozinha").And.NotContain(HashA);

        var filtered = await OkAsync(app, HttpMethod.Get, $"{Audit}?action=vacuum.robot.rename&person={guest.UserId}&limit=1", owner);
        filtered.GetProperty("items").GetArrayLength().Should().Be(1);
        var page = await OkAsync(app, HttpMethod.Get, Audit + "?module=vacuum&limit=2", owner);
        var next = await OkAsync(app, HttpMethod.Get, $"{Audit}?module=vacuum&limit=2&cursor={page.GetProperty("nextCursor").GetString()}", owner);
        next.GetProperty("items").EnumerateArray().Should().ContainSingle()
            .Which.GetProperty("action").GetString().Should().Be("vacuum.robot.add");
    }

    [Fact]
    public async Task What_is_not_a_name_or_a_hash_is_refused_and_nothing_is_kept()
    {
        await using var app = await StartAsync();
        var owner = (await app.LoginAsync()).AccessToken;

        foreach (var (name, hash, field) in new (string?, string?, string)[]
        {
            (null, HashA, "name"),
            ("   ", HashA, "name"),
            (new string('n', 61), HashA, "name"),
            ("Sala\u202e", HashA, "name"),
            ("Sala", null, "hash"),
            ("Sala", HashA[1..], "hash"),
            ("Sala", new string('A', 64), "hash"),
            ("Sala", new string('g', 64), "hash"),
        })
        {
            var (status, text) = await ProblemAsync(app, HttpMethod.Post, Robots, new { name, hash }, owner);
            status.Should().Be(HttpStatusCode.BadRequest);
            using var problem = JsonDocument.Parse(text);
            problem.RootElement.GetProperty("errors").EnumerateObject().Select(e => e.Name).Should().Equal(field);
        }

        var id = Id(await AddAsync(app, owner, "Sala", HashA));
        (await StatusAsync(app, HttpMethod.Patch, $"{Robots}/{id}", new { name = "" }, owner)).Should().Be(HttpStatusCode.BadRequest);
        (await ListAsync(app, owner)).Should().ContainSingle().Which.GetProperty("name").GetString().Should().Be("Sala");
    }

    [Fact]
    public async Task Connecting_asks_for_the_permission_stored_in_the_account()
    {
        await using var app = await StartAsync(services =>
        {
            services.RemoveAll<IAccessGrants>();
            services.AddSingleton<IAccessGrants>(new OnlyReceived());
        });
        var guest = (await app.NewGuestAsync("Bia", [Module], 14)).Login.AccessToken;

        (await StatusAsync(app, HttpMethod.Post, Robots, new { name = "Sala", hash = HashA }, guest)).Should().Be(HttpStatusCode.Forbidden);

        (await ListAsync(app, guest)).Should().BeEmpty();
        (await CountAsync(app, "vacuum.robots")).Should().Be(0);
    }

    /// <param name="withdrawn">Whether the permission was taken from the account before the pause.</param>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_paused_account_keeps_its_robots_and_a_removed_one_loses_them(bool withdrawn)
    {
        await using var app = await StartAsync();
        var owner = (await app.LoginAsync()).AccessToken;
        await AddAsync(app, owner, "Do administrador", HashA);
        GuestSession guest = await app.NewGuestAsync("Alice", [Module, "module:shopping"], 15);
        await AddAsync(app, guest.Login.AccessToken, "Sala", HashA);
        await AddAsync(app, guest.Login.AccessToken, "Quarto", HashB);
        if (withdrawn)
        {
            await ScalarAsync(app, "WITH gone AS (DELETE FROM identity.user_grants WHERE permission = 'module:vacuum' RETURNING 1) SELECT count(*) FROM gone");
        }

        foreach (var (action, kept) in new[] { ("pause", 3L), ("resume", 3L), ("revoke", 1L) })
        {
            (await StatusAsync(app, HttpMethod.Post, $"/api/v1/identity/guests/{guest.UserId}/{action}", null, owner))
                .Should().Be(HttpStatusCode.NoContent, action);
            (await CountAsync(app, "vacuum.robots")).Should().Be(kept, action);
        }
    }

    /// <summary>An account that has the module only from a family.</summary>
    private sealed class OnlyReceived : IAccessGrants
    {
        public Task<bool> HasAsync(Guid userId, string permission, CancellationToken cancellationToken = default) => Task.FromResult(true);

        public Task<bool> HasOwnAsync(Guid userId, string permission, CancellationToken cancellationToken = default) => Task.FromResult(false);

        public Task<IReadOnlyList<string>> GetAsync(Guid userId, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<string>>([Module]);
    }

    private static object? Body(HttpMethod method) =>
        method != HttpMethod.Get && method != HttpMethod.Delete ? new { name = "Sala", hash = HashA } : null;

    private static string Id(JsonElement robot) => robot.GetProperty("id").GetString()!;

    private static async Task<HttpStatusCode> StatusAsync(
        TrainingApp app, HttpMethod method, string path, object? body = null, string? bearer = null)
    {
        using var response = await app.SendAsync(method, path, body, bearer);
        return response.StatusCode;
    }

    /// <summary>The status and the body without the id of the request, which changes in each one.</summary>
    private static async Task<(HttpStatusCode Status, string Text)> ProblemAsync(
        TrainingApp app, HttpMethod method, string path, object? body, string bearer)
    {
        using var response = await app.SendAsync(method, path, body, bearer);
        var problem = System.Text.Json.Nodes.JsonNode.Parse(await response.Content.ReadAsStringAsync(Ct))!.AsObject();
        problem.Remove("traceId");
        return (response.StatusCode, problem.ToJsonString());
    }

    private static async Task<JsonElement> OkAsync(TrainingApp app, HttpMethod method, string path, string bearer, object? body = null)
    {
        using var response = await app.SendAsync(method, path, body, bearer);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(Ct));
        return await TrainingApp.JsonAsync(response);
    }

    private static Task<JsonElement> AddAsync(TrainingApp app, string bearer, string name, string hash) =>
        OkAsync(app, HttpMethod.Post, Robots, bearer, new { name, hash });

    private static async Task<List<JsonElement>> ListAsync(TrainingApp app, string bearer) =>
        [.. (await OkAsync(app, HttpMethod.Get, Robots, bearer)).GetProperty("robots").EnumerateArray()];

    private static Task<long> CountAsync(TrainingApp app, string table) => ScalarAsync(app, $"SELECT count(*) FROM {table}");

    private static async Task<long> ScalarAsync(TrainingApp app, string sql)
    {
        await using var connection = new NpgsqlConnection(app.Database.OwnerConnection);
        await connection.OpenAsync(Ct);
#pragma warning disable CA2100 // Fixed text written in this file.
        await using var command = new NpgsqlCommand(sql, connection);
#pragma warning restore CA2100
        return (long)(await command.ExecuteScalarAsync(Ct))!;
    }
}
