using System.Data.Common;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Http;
using Npgsql;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Training;
using UniOver.Modules.Climate.Persistence;
using static UniOver.IntegrationTests.Host.Climate.ClimateKit;

namespace UniOver.IntegrationTests.Host.Climate;

/// <summary>
/// The key that protects the tokens, made by the server. Each start of the Host is an instance; the ones of a test share the database of
/// the first. The row is opened here by hand, so the tests do not trust the code they check.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class ClimateTokenKeyTests(PostgresFixture postgres) : IAsyncLifetime
{
    private const string Module = "module:climate";
    private const string Unavailable = "climate-key-unavailable";

    private static readonly (string, string?) Replace = ("Modules:Climate:ReplaceUnreadableKey", "true");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private readonly List<TrainingApp> _instances = [];
    private readonly FakeMaker _maker = new();

    private TrainingApp First => _instances[0];

    public ValueTask InitializeAsync() => ValueTask.CompletedTask;

    public async ValueTask DisposeAsync()
    {
        foreach (var instance in _instances)
        {
            await instance.DisposeAsync();
        }
    }

    private static string NewKey() => IdentityApp.NewKey();

    private static (string, string?) Previous(string key) => ("Modules:Identity:Jwt:PreviousSigningKey", key);

    private static (string, string?) Configured(string key) => ("Modules:Climate:TokenKey", key);

    /// <summary>Another instance, or the same one after a restart.</summary>
    private Task<TrainingApp> StartAsync(string signingKey, params (string Name, string? Value)[] more) => StartAsync(signingKey, null, more);

    private async Task<TrainingApp> StartAsync(string signingKey, DbCommandInterceptor? interceptor, params (string Name, string? Value)[] more)
    {
        var settings = new Dictionary<string, string?>
        {
            ["Modules:Climate:Enabled"] = "true",
            ["Modules:Identity:Jwt:SigningKey"] = signingKey,
        };
        if (_instances.Count > 0)
        {
            settings["ConnectionStrings:Default"] = First.Database.RuntimeConnection;
            settings["UNIOVER_OWNER_PASSWORD"] = First.OwnerPassword;
        }

        foreach (var (name, value) in more)
        {
            settings[name] = value;
        }

        var app = await TrainingApp.StartAsync(postgres, new TrainingAppOptions
        {
            FakeClock = true,
            Extra = settings,
            ConfigureServices = services =>
            {
                services.Configure<HttpClientFactoryOptions>(
                    "climate-maker", http => http.HttpMessageHandlerBuilderActions.Add(builder => builder.PrimaryHandler = _maker));
                if (interceptor is not null)
                {
                    services.ConfigureDbContext<ClimateDbContext>(builder => builder.AddInterceptors(interceptor));
                }
            },
        });
        _instances.Add(app);
        return app;
    }

    private Task<string> OwnerOfAsync(TrainingApp app) => SignInAsync(app, First.OwnerEmail, First.OwnerPassword);

    private static async Task<string> SignInAsync(TrainingApp app, string email, string password)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/v1/identity/auth/login") { Content = JsonContent.Create(new { email, password }) };
        request.Headers.Add(IdentityApp.ClientHeader, "web");
        using var response = await app.Client.SendAsync(request, Ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await IdentityApp.JsonAsync(response)).GetProperty("accessToken").GetString()!;
    }

    private async Task ConnectOwnerAsync(TrainingApp app) => await ConnectedAsync(app, await OwnerOfAsync(app));

    private async Task RefusedAsync(TrainingApp app)
    {
        var (row, tokens) = (await RowTextAsync(), await TokensAsync());

        await ProblemAsync(ConnectAsync(app, await OwnerOfAsync(app)), HttpStatusCode.ServiceUnavailable, Unavailable);

        (await RowTextAsync()).Should().Be(row);
        (await TokensAsync()).Should().Be(tokens);
    }

    /// <summary>What a reading answers, a while after the last one.</summary>
    private async Task<string?> ConnectionOfAsync(TrainingApp app)
    {
        app.Time!.Advance(TimeSpan.FromSeconds(10));
        return (await UnitsAsync(app, await OwnerOfAsync(app))).GetProperty("connection").GetString();
    }

    private sealed record Row(byte[]? Salt, byte[]? WrappedKey, string? WrappingKeyId, byte[]? ConfiguredCheck);

    private async Task<Row?> RowAsync()
    {
        await using var connection = await OpenAsync();
        await using var command = new NpgsqlCommand("SELECT salt, wrapped_key, wrapping_key_id, configured_check FROM climate.token_key", connection);
        await using var reader = await command.ExecuteReaderAsync(Ct);
        if (!await reader.ReadAsync(Ct))
        {
            return null;
        }

        T? Value<T>(int column) where T : class => reader.IsDBNull(column) ? null : reader.GetFieldValue<T>(column);
        var row = new Row(Value<byte[]>(0), Value<byte[]>(1), Value<string>(2), Value<byte[]>(3));
        (await reader.ReadAsync(Ct)).Should().BeFalse("the key has one row");
        return row;
    }

    private Task<string> RowTextAsync() => ScalarAsync<string>("SELECT coalesce((SELECT k::text FROM climate.token_key k), 'none')");

    private Task<string> TokensAsync() =>
        ScalarAsync<string>("SELECT coalesce(string_agg(user_id || encode(token, 'hex'), ',' ORDER BY user_id), 'none') FROM climate.connections");

    private async Task<NpgsqlConnection> OpenAsync()
    {
        var connection = new NpgsqlConnection(First.Database.OwnerConnection);
        await connection.OpenAsync(Ct);
        return connection;
    }

    private async Task<T> ScalarAsync<T>(string sql)
    {
        await using var connection = await OpenAsync();
#pragma warning disable CA2100 // Fixed text written in this file.
        await using var command = new NpgsqlCommand(sql, connection);
#pragma warning restore CA2100
        return (T)(await command.ExecuteScalarAsync(Ct))!;
    }

    private Task<int> ExecuteAsync(string sql) => ScalarAsync<int>($"WITH done AS ({sql} RETURNING 1) SELECT count(*)::int FROM done");

    /// <summary>Version, nonce, tag and text, as the module writes them.</summary>
    private static byte[] Open(byte[] key, byte[] sealedText, byte[] boundTo)
    {
        var plain = new byte[sealedText.Length - 29];
        using var aes = new AesGcm(key, 16);
        aes.Decrypt(sealedText.AsSpan(1, 12), sealedText.AsSpan(29), sealedText.AsSpan(13, 16), plain, boundTo);
        return plain;
    }

    private static byte[] KeyOf(Row row, string signingKey) => Open(
        HKDF.DeriveKey(HashAlgorithmName.SHA256, Convert.FromBase64String(signingKey), 32, row.Salt, Encoding.UTF8.GetBytes("uniover/climate/token-key/v1")),
        row.WrappedKey!,
        Encoding.UTF8.GetBytes(row.WrappingKeyId!));

    private async Task<string> StoredTokenAsync(byte[] key) => Encoding.UTF8.GetString(Open(
        key,
        await ScalarAsync<byte[]>("SELECT token FROM climate.connections"),
        (await ScalarAsync<Guid>("SELECT user_id FROM climate.connections")).ToByteArray()));

    private static string[] ErrorsOf(TrainingApp app, string named) =>
        [.. app.Logs.Lines.Where(l => l.Contains(named, StringComparison.Ordinal) && l.Contains("ar-condicionado", StringComparison.Ordinal))];

    [Fact]
    public async Task The_first_connection_creates_one_encrypted_key()
    {
        var signing = NewKey();
        var app = await StartAsync(signing);
        var owner = await OwnerOfAsync(app);
        (await UnitsAsync(app, owner)).GetProperty("connection").GetString().Should().Be("none");
        (await RowAsync()).Should().BeNull("nothing is made before it is needed");

        await ConnectedAsync(app, owner);

        var row = (await RowAsync())!;
        var key = KeyOf(row, signing);
        key.Should().HaveCount(32);
        row.Salt.Should().HaveCount(32);
        row.ConfiguredCheck.Should().BeNull();
        (await StoredTokenAsync(key)).Should().Be(Token);
        var stored = await RowTextAsync();
        stored.Should().NotContain(Convert.ToHexStringLower(key)).And.NotContain(Convert.ToBase64String(key));

        await ConnectedAsync(app, (await app.NewGuestAsync("Alice", [Module], 41)).Login.AccessToken);
        (await RowTextAsync()).Should().Be(stored, "everybody uses the same key");
    }

    [Fact]
    public async Task It_survives_a_restart()
    {
        var signing = NewKey();
        await ConnectOwnerAsync(await StartAsync(signing));
        var row = await RowTextAsync();

        var restarted = await StartAsync(signing);

        (await ConnectionOfAsync(restarted)).Should().Be("ok");
        (await RowTextAsync()).Should().Be(row);
    }

    /// <summary>Holds the creation of the key until every instance has reached it: all of them saw no row.</summary>
    private sealed class Together(int count) : DbCommandInterceptor
    {
        private readonly TaskCompletionSource _all = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private int _arrived;

        public int Arrived => _arrived;

        public override async ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("INSERT INTO climate.token_key", StringComparison.Ordinal))
            {
                if (Interlocked.Increment(ref _arrived) == count)
                {
                    _all.SetResult();
                }

                await _all.Task.WaitAsync(TimeSpan.FromSeconds(30), cancellationToken);
            }

            return result;
        }
    }

    [Fact]
    public async Task Instances_starting_together_end_with_one_key()
    {
        var signing = NewKey();
        var together = new Together(3);
        var people = new List<(TrainingApp App, string Email, string Password)>();
        for (var i = 0; i < 3; i++)
        {
            var app = await StartAsync(signing, together);
            var person = await First.NewGuestAsync($"Pessoa {i}", [Module], 50 + i);
            people.Add((app, person.Email, person.Password));
        }

        await Task.WhenAll(people.Select(async p => await ConnectedAsync(p.App, await SignInAsync(p.App, p.Email, p.Password))));

        together.Arrived.Should().Be(3);
        (await RowAsync()).Should().NotBeNull();
        var restarted = await StartAsync(signing);
        foreach (var (_, email, password) in people)
        {
            (await UnitsAsync(restarted, await SignInAsync(restarted, email, password))).GetProperty("connection").GetString().Should().Be("ok");
        }
    }

    /// <summary>Lets something happen right after the first reading of the row, which found nothing.</summary>
    private sealed class AfterTheRow(Func<Task> next) : DbCommandInterceptor
    {
        private Func<Task>? _next = next;

        public override async ValueTask<DbDataReader> ReaderExecutedAsync(
            DbCommand command, CommandExecutedEventData eventData, DbDataReader result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("token_key", StringComparison.Ordinal) && Interlocked.Exchange(ref _next, null) is { } now)
            {
                await now();
            }

            return result;
        }
    }

    [Fact]
    public async Task A_key_made_by_another_instance_between_two_readings_is_used()
    {
        var signing = NewKey();
        var other = await StartAsync(signing);
        var person = await other.NewGuestAsync("Alice", [Module], 45);
        var app = await StartAsync(signing, new AfterTheRow(() => ConnectedAsync(other, person.Login.AccessToken)));

        await ConnectOwnerAsync(app);

        (await ScalarAsync<long>("SELECT count(*) FROM climate.connections")).Should().Be(2);
        (await ConnectionOfAsync(await StartAsync(signing))).Should().Be("ok");
        ErrorsOf(app, "Modules:Climate:TokenKey").Should().BeEmpty();
    }

    [Fact]
    public async Task A_configured_token_key_wins()
    {
        var configured = NewKey();
        var app = await StartAsync(NewKey(), Configured(configured));

        await ConnectOwnerAsync(app);

        (await StoredTokenAsync(Convert.FromBase64String(configured))).Should().Be(Token);
        var row = (await RowAsync())!;
        row.WrappedKey.Should().BeNull("no key is drawn");
        row.ConfiguredCheck.Should().HaveCount(32).And.NotEqual(Convert.FromBase64String(configured));
        (await ConnectionOfAsync(await StartAsync(NewKey(), Configured(configured)))).Should().Be("ok", "it does not depend on the signing key");
    }

    [Fact]
    public async Task A_configured_token_key_works_with_an_ephemeral_signing_key()
    {
        var app = await StartAsync(string.Empty, Configured(NewKey()));

        await ConnectOwnerAsync(app);

        (await ConnectionOfAsync(app)).Should().Be("ok");
    }

    [Fact]
    public async Task A_generated_token_is_still_read_after_a_key_is_configured()
    {
        var (signing, configured) = (NewKey(), NewKey());
        await ConnectOwnerAsync(await StartAsync(signing));
        var wrapped = (await RowAsync())!.WrappedKey;

        var after = await StartAsync(signing, Configured(configured));

        (await ConnectionOfAsync(after)).Should().Be("ok");
        (await StoredTokenAsync(Convert.FromBase64String(configured))).Should().Be(Token, "it is written again with the configured key");
        var row = (await RowAsync())!;
        row.WrappedKey.Should().Equal(wrapped);
        row.ConfiguredCheck.Should().NotBeNull();
        (await ConnectionOfAsync(await StartAsync(NewKey(), Configured(configured)))).Should().Be("ok", "the generated key is not needed any more");
    }

    [Fact]
    public async Task Removing_the_configured_key_does_not_draw_another()
    {
        var (signing, configured) = (NewKey(), NewKey());
        await ConnectOwnerAsync(await StartAsync(signing, Configured(configured)));
        var person = await First.NewGuestAsync("Alice", [Module], 42);

        var without = await StartAsync(signing, Replace);

        await RefusedAsync(without);
        await ProblemAsync(
            ConnectAsync(without, await SignInAsync(without, person.Email, person.Password)), HttpStatusCode.ServiceUnavailable, Unavailable);
        (await ConnectionOfAsync(without)).Should().Be("busy");
        (await ConnectionOfAsync(without)).Should().Be("busy");
        (await RowAsync())!.WrappedKey.Should().BeNull();
        ErrorsOf(without, "Modules:Climate:TokenKey").Should().ContainSingle("the remedy is said once");
        (await ConnectionOfAsync(await StartAsync(signing, Configured(configured)))).Should().Be("ok");
    }

    [Fact]
    public async Task With_no_connection_left_a_removed_configured_key_does_not_hold_anything()
    {
        var signing = NewKey();
        var configured = await StartAsync(signing, Configured(NewKey()));
        await ConnectOwnerAsync(configured);
        var without = await StartAsync(signing);
        var owner = await OwnerOfAsync(without);
        await RefusedAsync(without);

        using (var gone = await without.SendAsync(HttpMethod.Delete, Base + "/connection", bearer: owner))
        {
            gone.StatusCode.Should().Be(HttpStatusCode.NoContent, "disconnecting needs no key");
        }

        (await ConnectionOfAsync(without)).Should().Be("none");
        await ConnectOwnerAsync(without);
        (await StoredTokenAsync(KeyOf((await RowAsync())!, signing))).Should().Be(Token);
    }

    [Fact]
    public async Task A_token_of_a_removed_configured_key_stays_although_an_older_generated_key_exists()
    {
        var (signing, configured) = (NewKey(), NewKey());
        var before = await StartAsync(signing);
        await ConnectedAsync(before, (await before.NewGuestAsync("Alice", [Module], 43)).Login.AccessToken);
        await ConnectOwnerAsync(await StartAsync(signing, Configured(configured)));
        var tokens = await TokensAsync();

        var without = await StartAsync(signing);

        (await ConnectionOfAsync(without)).Should().Be("busy");
        (await ConnectionOfAsync(without)).Should().Be("busy");
        (await TokensAsync()).Should().Be(tokens);
        ErrorsOf(without, "Modules:Climate:TokenKey").Should().ContainSingle();
        await ConnectOwnerAsync(without);
        (await ConnectionOfAsync(without)).Should().Be("ok", "a usable key lets the person connect again");
    }

    [Fact]
    public async Task Rotation_with_the_previous_key_rewraps_and_keeps_the_tokens()
    {
        var (old, current) = (NewKey(), NewKey());
        await ConnectOwnerAsync(await StartAsync(old));
        var (key, tokens) = (KeyOf((await RowAsync())!, old), await TokensAsync());

        (await ConnectionOfAsync(await StartAsync(current, Previous(old)))).Should().Be("ok");

        KeyOf((await RowAsync())!, current).Should().Equal(key);
        (await TokensAsync()).Should().Be(tokens);
        (await ConnectionOfAsync(await StartAsync(current))).Should().Be("ok", "the previous key may leave now");
    }

    [Fact]
    public async Task An_old_instance_does_not_overwrite_a_newer_row()
    {
        var (old, current) = (NewKey(), NewKey());
        await ConnectOwnerAsync(await StartAsync(old));
        var late = await StartAsync(old);
        var newer = await StartAsync(current, Previous(old));
        (await ConnectionOfAsync(newer)).Should().Be("ok");

        await RefusedAsync(late);

        (await ConnectionOfAsync(late)).Should().Be("busy");
        await ConnectOwnerAsync(newer);
        (await ConnectionOfAsync(newer)).Should().Be("ok");
    }

    /// <summary>The same happens to a copy of the database in another environment and to a backup older than the last two signing keys.</summary>
    [Fact]
    public async Task Rotation_without_the_previous_key_fails_closed_and_keeps_the_rows()
    {
        var (old, current) = (NewKey(), NewKey());
        await ConnectOwnerAsync(await StartAsync(old));

        var without = await StartAsync(current);

        await RefusedAsync(without);
        await RefusedAsync(without);
        (await ConnectionOfAsync(without)).Should().Be("busy", "it is not the token that is wrong");
        ErrorsOf(without, "Modules:Identity:Jwt:PreviousSigningKey").Should().ContainSingle();
        (await ConnectionOfAsync(await StartAsync(current, Previous(old)))).Should().Be("ok");
    }

    [Fact]
    public async Task A_failure_is_not_remembered()
    {
        var app = await StartAsync(NewKey());
        await ConnectOwnerAsync(app);
        (await ConnectionOfAsync(app)).Should().Be("ok");
        await ExecuteAsync("UPDATE climate.token_key SET wrapped_key = set_byte(wrapped_key, 40, get_byte(wrapped_key, 40) # 1)");
        await RefusedAsync(app);

        await ExecuteAsync("UPDATE climate.token_key SET wrapped_key = set_byte(wrapped_key, 40, get_byte(wrapped_key, 40) # 1)");

        await ConnectOwnerAsync(app);
        (await ConnectionOfAsync(app)).Should().Be("ok");
    }

    [Fact]
    public async Task An_ephemeral_signing_key_creates_nothing()
    {
        var app = await StartAsync(string.Empty, Replace);

        await RefusedAsync(app);

        (await RowAsync()).Should().BeNull();
        (await ConnectionOfAsync(app)).Should().Be("none");
        _maker.Calls.Should().BeEmpty("the token does not leave when it cannot be kept");
        ErrorsOf(app, "Modules:Identity:Jwt:SigningKey").Should().ContainSingle();
    }

    [Fact]
    public async Task An_ephemeral_signing_key_neither_opens_nor_replaces_the_row()
    {
        var signing = NewKey();
        await ConnectOwnerAsync(await StartAsync(signing));

        var ephemeral = await StartAsync(string.Empty, Previous(signing), Replace);

        await RefusedAsync(ephemeral);
        var row = await RowTextAsync();
        (await ConnectionOfAsync(ephemeral)).Should().Be("busy");
        (await RowTextAsync()).Should().Be(row);
    }

    [Fact]
    public async Task Replacing_an_unreadable_key_needs_the_setting()
    {
        var (lost, signing) = (NewKey(), NewKey());
        var before = await StartAsync(lost);
        var person = await before.NewGuestAsync("Alice", [Module], 44);
        await ConnectedAsync(before, person.Login.AccessToken);
        await ConnectOwnerAsync(before);
        var row = await RowTextAsync();
        await RefusedAsync(await StartAsync(signing));

        var replacing = await StartAsync(signing, Replace);

        (await ConnectionOfAsync(replacing)).Should().Be("busy");
        (await RowTextAsync()).Should().Be(row, "only a new connection needs another key");
        await ConnectOwnerAsync(replacing);
        (await ConnectionOfAsync(replacing)).Should().Be("ok");
        KeyOf((await RowAsync())!, signing).Should().HaveCount(32);
        (await UnitsAsync(replacing, await SignInAsync(replacing, person.Email, person.Password)))
            .GetProperty("connection").GetString().Should().Be("busy", "each person connects again");
        (await ScalarAsync<long>("SELECT count(*) FROM climate.connections")).Should().Be(2);
        ErrorsOf(replacing, "ReplaceUnreadableKey").Should().Contain(l => l.Contains("trocada", StringComparison.Ordinal));

        // A readable key is never replaced, even with the setting left on.
        row = await RowTextAsync();
        await ConnectOwnerAsync(replacing);
        (await RowTextAsync()).Should().Be(row);
    }

    [Fact]
    public async Task The_key_never_reaches_the_log()
    {
        var (old, current, configured) = (NewKey(), NewKey(), NewKey());
        await ConnectOwnerAsync(await StartAsync(old));
        var key = KeyOf((await RowAsync())!, old);
        await RefusedAsync(await StartAsync(current));
        (await ConnectionOfAsync(await StartAsync(current, Previous(old)))).Should().Be("ok");
        (await ConnectionOfAsync(await StartAsync(current, Configured(configured)))).Should().Be("ok");
        (await ConnectionOfAsync(await StartAsync(current))).Should().Be("busy");
        await ConnectOwnerAsync(await StartAsync(NewKey(), Replace));

        var log = string.Join('\n', _instances.SelectMany(i => i.Logs.Lines.Concat(i.Logs.Scopes)));

        foreach (var secret in new[] { key, Convert.FromBase64String(old), Convert.FromBase64String(current), Convert.FromBase64String(configured) })
        {
            log.Should().NotContain(Convert.ToBase64String(secret)).And.NotContainEquivalentOf(Convert.ToHexString(secret));
        }

        log.Should().NotContain(Token);
    }
}
