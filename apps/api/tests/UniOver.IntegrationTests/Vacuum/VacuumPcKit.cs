using System.Collections.Concurrent;
using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Npgsql;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.PcSharing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Host.Vacuum;

/// <summary>What the false agent does with a message.</summary>
internal enum PcAct
{
    Done,
    Refuse,
    Silence,

    /// <summary>Done, without the message that the contract sends before the result.</summary>
    Bare,

    /// <summary>The connection falls with the message received and no answer.</summary>
    Fall,
}

internal sealed record PcAnswer(PcAct Act, string? Code = null, string Message = "recusado")
{
    public static readonly PcAnswer Done = new(PcAct.Done);
    public static readonly PcAnswer Silence = new(PcAct.Silence);
    public static readonly PcAnswer Bare = new(PcAct.Bare);
    public static readonly PcAnswer Fall = new(PcAct.Fall);

    public static PcAnswer Refuse(string code, string message = "recusado") => new(PcAct.Refuse, code, message);
}

/// <summary>A message that the false agent received, without the envelope.</summary>
internal sealed record PcMessage(string Type, JsonElement Body, Guid Id);

/// <summary>A false agent that keeps what it received, in order, and answers as the contract says.</summary>
internal sealed class VacuumPc(PairedAgent pc, FakeAgent agent) : IAsyncDisposable
{
    public const string PublicKey = "BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

    private const string OtherKey = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA=";

    private readonly ConcurrentQueue<PcMessage> _received = new();
    private Task _reading = Task.CompletedTask;

    /// <summary>The delivery that is open: one at a time, and for one key.</summary>
    private string? _open;

    public PairedAgent Pc { get; } = pc;

    public string Slug => Pc.Slug;

    /// <summary>What it answers to each type; what is not here is done.</summary>
    public ConcurrentDictionary<string, PcAnswer> Answers { get; } = new();

    /// <summary>Runs with the message received and the answer not sent yet.</summary>
    public Func<PcMessage, Task>? Before { get; set; }

    /// <summary>The robot that its states name; null is the one that was asked for.</summary>
    public Guid? StateOf { get; set; }

    /// <summary>Whether a second offer or state, with something else in it, follows the first one.</summary>
    public bool Repeats { get; set; }

    public static JsonArray Controls => new(
        new JsonObject { ["id"] = "cleaning", ["kind"] = "switch", ["place"] = "main", ["label"] = "Limpar", ["value"] = true },
        new JsonObject { ["id"] = "dock", ["kind"] = "action", ["place"] = "main", ["label"] = "Voltar à Base" },
        new JsonObject
        {
            ["id"] = "suction",
            ["kind"] = "choice",
            ["place"] = "comfort",
            ["label"] = "Sucção",
            ["value"] = null,
            ["options"] = new JsonArray(new JsonObject { ["id"] = "gentle", ["label"] = "Suave" }),
        },
        new JsonObject { ["id"] = "battery", ["kind"] = "info", ["place"] = "main", ["label"] = "Bateria", ["value"] = 87, ["unit"] = "%" });

    private static JsonArray Other => new(
        new JsonObject { ["id"] = "pause", ["kind"] = "action", ["place"] = "main", ["label"] = "Pausar" });

    /// <summary>The keepalive of the agent: a mute PC is heard again.</summary>
    public Task BeatAsync() => agent.SendTextAsync(agent.Envelope("agent.keepalive.v1", new JsonObject()));

    public IReadOnlyList<PcMessage> Received(string? type = null) => [.. _received.Where(m => type is null || m.Type == type)];

    public void Start() => _reading = ReadAsync();

    private async Task ReadAsync()
    {
        while (await NextAsync() is { } envelope)
        {
            var message = new PcMessage(envelope.GetProperty("type").GetString()!, envelope.GetProperty("body"), envelope.GetProperty("id").GetGuid());
            if (!message.Type.StartsWith("vacuum.", StringComparison.Ordinal))
            {
                continue;
            }

            _received.Enqueue(message);
            if (Before is { } before)
            {
                await before(message);
            }

            var answer = Answers.GetValueOrDefault(message.Type, PcAnswer.Done);
            if (answer.Act == PcAct.Fall)
            {
                await CloseAsync();
                return;
            }

            if (answer.Act != PcAct.Silence)
            {
                await AnswerAsync(message, answer);
            }
        }
    }

    private async Task<JsonElement?> NextAsync()
    {
        try
        {
            return await agent.ReceiveAsync();
        }
        catch (Exception ex) when (ex is OperationCanceledException or ObjectDisposedException or System.Net.WebSockets.WebSocketException or IOException)
        {
            // The test ended, or took the connection down.
            return null;
        }
    }

    /// <summary>Answers a message. A test does it by itself after a <see cref="PcAct.Silence"/>.</summary>
    public async Task AnswerAsync(PcMessage message, PcAnswer answer)
    {
        if (answer.Act == PcAct.Done && message.Type == "vacuum.key.put.v1"
            && Interlocked.Exchange(ref _open, null) != message.Body.GetProperty("transferId").GetString())
        {
            answer = PcAnswer.Refuse("expired");
        }

        if (answer.Act == PcAct.Done && message.Type == "vacuum.key.begin.v1")
        {
            _open = message.Body.GetProperty("transferId").GetString();
            await ReplyAsync("vacuum.key.offer.v1", key => new JsonObject { ["transferId"] = _open, ["publicKey"] = key ? PublicKey : OtherKey }, message.Id);
        }
        else if (answer.Act == PcAct.Done && message.Type is ("vacuum.read.v1" or "vacuum.command.v1"))
        {
            var robot = StateOf?.ToString() ?? message.Body.GetProperty("robotId").GetString();
            await ReplyAsync("vacuum.state.v1", all => new JsonObject { ["robotId"] = robot, ["controls"] = all ? Controls : Other }, message.Id);
        }

        await agent.SendTextAsync(agent.Envelope("command.result.v1", answer.Act is PcAct.Done or PcAct.Bare
            ? new JsonObject { ["ok"] = true }
            : new JsonObject { ["ok"] = false, ["error"] = new JsonObject { ["code"] = answer.Code, ["message"] = answer.Message } }, message.Id));
    }

    private async Task ReplyAsync(string type, Func<bool, JsonObject> body, Guid id)
    {
        await agent.SendTextAsync(agent.Envelope(type, body(true), id));
        if (Repeats)
        {
            await agent.SendTextAsync(agent.Envelope(type, body(false), id));
        }
    }

    public async ValueTask DisposeAsync()
    {
        await CloseAsync();
        await _reading;
    }

    private async Task CloseAsync()
    {
        try
        {
            await agent.DisposeAsync();
        }
        catch (Exception ex) when (ex is ObjectDisposedException or IOException)
        {
            // The API ended the connection at the same time, or already did.
        }
    }
}

/// <summary>The API with the module on, an account with a robot and the false agents of its PCs.</summary>
internal sealed class VacuumPcApp : IAsyncDisposable
{
    public const string Robots = "/api/v1/vacuum/robots";
    public const string Capability = "vacuum.v1";
    private const string Module = "module:vacuum";
    private readonly List<VacuumPc> _pcs = [];

    private VacuumPcApp(TransportApp transport, GuestSession holder)
    {
        Transport = transport;
        Holder = holder;
    }

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public TransportApp Transport { get; }

    public DevicesApp App => Transport.App;

    public GuestSession Holder { get; }

    public Guid Robot { get; private set; }

    public static async Task<VacuumPcApp> StartAsync(PostgresFixture postgres, params (string Key, string Value)[] settings)
    {
        var extra = new Dictionary<string, string?>
        {
            ["Modules:Vacuum:Enabled"] = "true",
            // As in production: a PC that fell still counts as connected for a while.
            ["Modules:Devices:Transport:PresenceGraceSeconds"] = "150",
        };
        foreach (var (key, value) in settings)
        {
            extra[key] = value;
        }

        var transport = await PcSharingApp.StartAsync(postgres, extra);
        var app = new VacuumPcApp(transport, await transport.PersonAsync("Alice", [.. PcSharingApp.Permissions, Module]));
        app.Robot = await app.AddRobotAsync(app.Holder, 'a');
        return app;
    }

    public Task<GuestSession> PersonAsync(string label) => Transport.PersonAsync(label, [.. PcSharingApp.Permissions, Module]);

    public async Task<Guid> AddRobotAsync(GuestSession holder, char hash)
    {
        var body = await OkAsync(HttpMethod.Post, Robots, new { name = "Sala", hash = new string(hash, 64) }, holder);
        return body.GetProperty("id").GetGuid();
    }

    public async Task<PairedAgent> PairAsync(string name = "PC da Sala", GuestSession? holder = null)
    {
        holder ??= Holder;
        await App.ConfirmWithPasswordAsync(holder);
        var started = await App.StartAsync(name);
        using var approved = await App.ApproveOwnRawAsync(holder.Login, new { userCode = started.UserCode, createTv = false });
        approved.StatusCode.Should().Be(HttpStatusCode.OK);
        using var poll = await App.PollRawAsync(started.PairingId, started.DeviceCode);
        var credentials = await DevicesApp.JsonAsync(poll);
        return new PairedAgent(
            (await DevicesApp.JsonAsync(approved)).GetProperty("id").GetGuid(),
            credentials.GetProperty("agentId").GetString()!,
            credentials.GetProperty("deviceToken").GetString()!);
    }

    /// <summary>The PC connects and, when it has the capability, the list that its <c>hello</c> asks for has already been answered.</summary>
    public async Task<VacuumPc> ConnectAsync(PairedAgent pc, Action<VacuumPc>? setup = null, params string[] capabilities)
    {
        var declared = capabilities.Length == 0 ? [Capability] : capabilities;
        var previous = Transport.Presence.Get(pc.Slug)?.SessionId;
        var agent = await FakeAgent.ConnectAsync(Transport.Server, pc.Slug, pc.Token);
        var fake = new VacuumPc(pc, agent);
        setup?.Invoke(fake);
        _pcs.Add(fake);
        fake.Start();
        await agent.SendHelloAsync("0.2.0", declared);
        await TransportApp.WaitUntilAsync(() => Transport.Presence.Get(pc.Slug) is { Connected: true, HelloAt: not null } now && now.SessionId != previous, "hello");
        if (declared.Contains(Capability))
        {
            await TransportApp.WaitUntilAsync(() => fake.Received("vacuum.keep.v1").Count > 0, "keep after the hello");
        }

        return fake;
    }

    public async Task<VacuumPc> NewPcAsync(string name = "PC da Sala", GuestSession? holder = null) =>
        await ConnectAsync(await PairAsync(name, holder));

    /// <summary>A PC of the holder, connected, with the key of the robot.</summary>
    public async Task<VacuumPc> ReadyPcAsync(string name = "PC da Sala")
    {
        var pc = await NewPcAsync(name);
        await GiveAsync(pc);
        return pc;
    }

    public async Task GiveAsync(VacuumPc pc, Guid? robot = null)
    {
        var transfer = await BeginAsync(pc, robot);
        (await StatusAsync(HttpMethod.Put, KeyUrl(pc.Slug, robot), new { transferId = transfer, @sealed = Sealed() }))
            .Should().Be(HttpStatusCode.NoContent);
        App.Time.Advance(TimeSpan.FromSeconds(1));
    }

    public async Task<Guid> BeginAsync(VacuumPc pc, Guid? robot = null) =>
        (await OkAsync(HttpMethod.Post, CarriersUrl(robot), new { agentId = pc.Slug })).GetProperty("transferId").GetGuid();

    public static string Sealed(string mark = "") => mark + new string('A', 200 - mark.Length);

    public string CarriersUrl(Guid? robot = null) => $"{Robots}/{robot ?? Robot}/carriers";

    public string CarrierUrl(string slug, Guid? robot = null) => $"{CarriersUrl(robot)}/{slug}";

    public string KeyUrl(string slug, Guid? robot = null) => $"{CarrierUrl(slug, robot)}/key";

    public string StateUrl => $"{Robots}/{Robot}/state";

    public string CommandsUrl => $"{Robots}/{Robot}/commands";

    public Task<HttpResponseMessage> SendAsync(HttpMethod method, string url, object? body = null, GuestSession? who = null, Guid? key = null) =>
        App.SendAsync(method, url, body, (who ?? Holder).Login.AccessToken, idempotencyKey: key).WaitAsync(FakeAgent.Patience, Ct);

    public async Task<HttpStatusCode> StatusAsync(HttpMethod method, string url, object? body = null, GuestSession? who = null)
    {
        using var response = await SendAsync(method, url, body, who);
        return response.StatusCode;
    }

    public async Task<JsonElement> OkAsync(HttpMethod method, string url, object? body = null, GuestSession? who = null, Guid? key = null)
    {
        using var response = await SendAsync(method, url, body, who, key);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(Ct));
        return await DevicesApp.JsonAsync(response);
    }

    /// <summary>The status and the code of a refusal.</summary>
    public async Task<(HttpStatusCode Status, string? Code)> RefusalAsync(HttpMethod method, string url, object? body = null, GuestSession? who = null)
    {
        using var response = await SendAsync(method, url, body, who);
        var problem = await DevicesApp.JsonAsync(response);
        return (response.StatusCode, problem.TryGetProperty("code", out var code) ? code.GetString() : null);
    }

    public Task<JsonElement> CommandAsync(Guid? key = null) =>
        OkAsync(HttpMethod.Post, CommandsUrl, new { control = "cleaning", value = true }, key: key);

    /// <summary>Sends and lets the time of the API pass until the answer.</summary>
    public async Task<HttpResponseMessage> SendWhileTimePassesAsync(HttpMethod method, string url, object? body = null, Guid? key = null)
    {
        var sending = SendAsync(method, url, body, key: key);
        await TransportApp.WaitUntilAsync(() =>
        {
            App.Time.Advance(TimeSpan.FromMilliseconds(250));
            return sending.IsCompleted;
        }, "the answer");
        return await sending;
    }

    public async Task<List<(string AgentId, string State)>> CarriersAsync(Guid? robot = null)
    {
        var robots = (await OkAsync(HttpMethod.Get, Robots)).GetProperty("robots").EnumerateArray();
        return [.. robots.Single(r => r.GetProperty("id").GetGuid() == (robot ?? Robot)).GetProperty("carriers").EnumerateArray()
            .Select(c => (c.GetProperty("agentId").GetString()!, c.GetProperty("state").GetString()!))];
    }

    public async Task<long> CountAsync(string from)
    {
        await using var connection = new NpgsqlConnection(App.Database.OwnerConnection);
        await connection.OpenAsync(Ct);
#pragma warning disable CA2100 // Fixed text written in the tests.
        await using var command = new NpgsqlCommand($"SELECT count(*) FROM {from}", connection);
#pragma warning restore CA2100
        return (long)(await command.ExecuteScalarAsync(Ct))!;
    }

    public async Task ExecuteAsync(FormattableString sql)
    {
        await using var connection = new NpgsqlConnection(App.Database.OwnerConnection);
        await connection.OpenAsync(Ct);
        await using var command = Command(connection, sql);
        await command.ExecuteNonQueryAsync(Ct);
    }

    /// <summary>A statement with its values as parameters.</summary>
    public static NpgsqlCommand Command(NpgsqlConnection connection, FormattableString sql)
    {
        var names = Enumerable.Range(0, sql.ArgumentCount).Select(i => $"@p{i}").ToArray();
#pragma warning disable CA2100 // Fixed text written in the tests; the values are parameters.
        var command = new NpgsqlCommand(string.Format(System.Globalization.CultureInfo.InvariantCulture, sql.Format, names), connection);
#pragma warning restore CA2100
        for (var i = 0; i < names.Length; i++)
        {
            command.Parameters.AddWithValue(names[i], sql.GetArgument(i)!);
        }

        return command;
    }

    /// <summary>Every row of every table of the API, as text.</summary>
    public async Task<string> EveryRowAsync()
    {
        await using var connection = new NpgsqlConnection(App.Database.OwnerConnection);
        await connection.OpenAsync(Ct);
        await using var command = new NpgsqlCommand(
            """
            SELECT coalesce(string_agg(query_to_xml(format('SELECT * FROM %I.%I', table_schema, table_name), true, true, '')::text, ' '), '')
            FROM information_schema.tables
            WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')
            """, connection);
        return (string)(await command.ExecuteScalarAsync(Ct))!;
    }

    public async ValueTask DisposeAsync()
    {
        foreach (var pc in _pcs)
        {
            await pc.DisposeAsync();
        }

        await Transport.DisposeAsync();
    }
}
