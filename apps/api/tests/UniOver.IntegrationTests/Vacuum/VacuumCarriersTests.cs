using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.PcSharing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Host.Vacuum;

/// <summary>The PCs that keep the key of a robot: giving it, taking it away and what each PC may keep.</summary>
[Collection(PostgresGroup.Name)]
public sealed class VacuumCarriersTests(PostgresFixture postgres)
{
    private const string Begin = "vacuum.key.begin.v1";
    private const string Put = "vacuum.key.put.v1";
    private const string Keep = "vacuum.keep.v1";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task The_key_goes_to_the_pc_and_it_is_ready_only_after_the_pc_confirms()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.NewPcAsync();
        (await app.CarriersAsync()).Should().BeEmpty();

        var offer = await app.OkAsync(HttpMethod.Post, app.CarriersUrl(), new { agentId = pc.Slug });

        offer.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(["transferId", "publicKey"]);
        offer.GetProperty("publicKey").GetString().Should().Be(VacuumPc.PublicKey);
        var begun = pc.Received(Begin).Should().ContainSingle().Which.Body;
        begun.GetProperty("transferId").GetGuid().Should().Be(offer.GetProperty("transferId").GetGuid());
        begun.GetProperty("robotId").GetGuid().Should().Be(app.Robot);
        begun.GetProperty("name").GetString().Should().Be("Sala");
        (await app.CarriersAsync()).Should().Equal((pc.Slug, "waiting"));

        var during = "";
        pc.Before = async message => during = message.Type == Put ? (await app.CarriersAsync()).Single().State : during;
        (await app.StatusAsync(HttpMethod.Put, app.KeyUrl(pc.Slug),
            new { transferId = offer.GetProperty("transferId").GetGuid(), @sealed = VacuumPcApp.Sealed("SELADO") })).Should().Be(HttpStatusCode.NoContent);

        during.Should().Be("waiting");
        var given = pc.Received(Put).Should().ContainSingle().Which.Body;
        given.GetProperty("sealed").GetString().Should().Be(VacuumPcApp.Sealed("SELADO"));
        given.GetProperty("robotId").GetGuid().Should().Be(app.Robot);
        given.GetProperty("transferId").GetGuid().Should().Be(offer.GetProperty("transferId").GetGuid());
        var robot = (await app.OkAsync(HttpMethod.Get, VacuumPcApp.Robots)).GetProperty("robots").EnumerateArray().Single();
        var carrier = robot.GetProperty("carriers").EnumerateArray().Should().ContainSingle().Which;
        carrier.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(["agentId", "name", "since", "state"]);
        carrier.GetProperty("name").GetString().Should().Be("PC da Sala");
        carrier.GetProperty("since").GetDateTimeOffset().Should().Be(app.App.Time.GetUtcNow());
        carrier.GetProperty("state").GetString().Should().Be("ready");
    }

    [Fact]
    public async Task A_delivery_that_the_pc_does_not_open_has_its_code_and_leaves_nothing()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.NewPcAsync();
        string[] codes = ["busy", "no_screen", "invalid", "failed", "agent_stopping"];

        foreach (var code in codes)
        {
            pc.Answers[Begin] = PcAnswer.Refuse(code);
            (await app.RefusalAsync(HttpMethod.Post, app.CarriersUrl(), new { agentId = pc.Slug })).Should().Be((HttpStatusCode.Conflict, code));
            (await app.CarriersAsync()).Should().BeEmpty(code);
        }

        pc.Received(Begin).Should().HaveCount(codes.Length, "each one goes once");
    }

    /// <param name="kept">Whether the PC already has a key that works.</param>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_key_that_the_pc_does_not_keep_has_its_code_and_changes_no_state(bool kept)
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = kept ? await app.ReadyPcAsync() : await app.NewPcAsync();
        var before = pc.Received(Put).Count;
        string[] codes = ["busy", "expired", "sealed_invalid", "unreachable", "not_paired", "not_known", "failed"];

        foreach (var code in codes)
        {
            pc.Answers[Put] = PcAnswer.Refuse(code);
            var body = new { transferId = await app.BeginAsync(pc), @sealed = VacuumPcApp.Sealed() };
            (await app.RefusalAsync(HttpMethod.Put, app.KeyUrl(pc.Slug), body)).Should().Be((HttpStatusCode.Conflict, code));
            (await app.CarriersAsync()).Should().Equal(
                [(pc.Slug, kept ? "ready" : "waiting")], $"{code}: the key that was there is only changed by another that works");
        }

        pc.Received(Put).Should().HaveCount(before + codes.Length, "each one goes once");
    }

    [Fact]
    public async Task A_pc_received_from_another_account_answers_as_one_that_does_not_exist()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var bruno = await app.PersonAsync("Bruno");
        var pc = await app.NewPcAsync("PC de Bruno", bruno);
        await app.Transport.ShareAsync(new PcOwner(bruno, pc.Pc, null!), app.Holder.Login.AccessToken, "control");

        foreach (var (method, url, body) in new (HttpMethod, Func<string, string>, Func<string, object?>)[]
        {
            (HttpMethod.Post, _ => app.CarriersUrl(), slug => new { agentId = slug }),
            (HttpMethod.Put, slug => app.KeyUrl(slug), _ => new { transferId = Guid.NewGuid(), @sealed = VacuumPcApp.Sealed() }),
            (HttpMethod.Delete, slug => app.CarrierUrl(slug), _ => null),
        })
        {
            var shared = await ProblemAsync(app, method, url(pc.Slug), body(pc.Slug));
            shared.Should().Be(await ProblemAsync(app, method, url("pc-que-nao-existe"), body("pc-que-nao-existe")), method.Method);
            shared.Status.Should().Be(HttpStatusCode.NotFound);
        }

        pc.Received().Select(m => m.Type).Should().Equal([Keep], "only the list that its hello asked for");
        (await app.CountAsync("vacuum.carriers")).Should().Be(0);
    }

    [Fact]
    public async Task The_robot_of_another_account_answers_as_one_that_does_not_exist_in_every_route()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();
        var bruno = await app.PersonAsync("Bruno");
        var before = pc.Received().Count;

        foreach (var (method, rest, body) in new (HttpMethod, string, object?)[]
        {
            (HttpMethod.Post, "/carriers", new { agentId = pc.Slug }),
            (HttpMethod.Put, $"/carriers/{pc.Slug}/key", new { transferId = Guid.NewGuid(), @sealed = VacuumPcApp.Sealed() }),
            (HttpMethod.Delete, $"/carriers/{pc.Slug}", null),
            (HttpMethod.Get, "/state", null),
            (HttpMethod.Post, "/commands", new { control = "dock" }),
        })
        {
            var foreign = await ProblemAsync(app, method, $"{VacuumPcApp.Robots}/{app.Robot}{rest}", body, bruno);
            foreign.Should().Be(await ProblemAsync(app, method, $"{VacuumPcApp.Robots}/{Guid.NewGuid()}{rest}", body, bruno), rest);
            foreign.Status.Should().Be(HttpStatusCode.NotFound);
        }

        pc.Received().Count.Should().Be(before);
        (await app.CarriersAsync()).Should().Equal((pc.Slug, "ready"));
    }

    [Fact]
    public async Task What_the_contract_does_not_take_is_refused_before_the_pc()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();
        var before = pc.Received().Count;
        var transferId = Guid.NewGuid();

        foreach (var (method, url, body, field) in new (HttpMethod, string, object, string)[]
        {
            (HttpMethod.Post, app.CarriersUrl(), new { }, "agentId"),
            (HttpMethod.Put, app.KeyUrl(pc.Slug), new { @sealed = VacuumPcApp.Sealed() }, "transferId"),
            (HttpMethod.Put, app.KeyUrl(pc.Slug), new { transferId = (Guid?)null, @sealed = VacuumPcApp.Sealed() }, "transferId"),
            (HttpMethod.Put, app.KeyUrl(pc.Slug), new { transferId = Guid.Empty, @sealed = VacuumPcApp.Sealed() }, "transferId"),
            (HttpMethod.Put, app.KeyUrl(pc.Slug), new { transferId }, "sealed"),
            (HttpMethod.Put, app.KeyUrl(pc.Slug), new { transferId, @sealed = new string('A', 127) }, "sealed"),
            (HttpMethod.Put, app.KeyUrl(pc.Slug), new { transferId, @sealed = new string('A', 2049) }, "sealed"),
            (HttpMethod.Put, app.KeyUrl(pc.Slug), new { transferId, @sealed = new string('-', 200) }, "sealed"),
            (HttpMethod.Post, app.CommandsUrl, new { value = true }, "control"),
            (HttpMethod.Post, app.CommandsUrl, new { control = "a b" }, "control"),
            (HttpMethod.Post, app.CommandsUrl, new { control = new string('a', 33) }, "control"),
            (HttpMethod.Post, app.CommandsUrl, new { control = "suction", value = 3 }, "value"),
            (HttpMethod.Post, app.CommandsUrl, new { control = "suction", value = "dois níveis" }, "value"),
        })
        {
            using var response = await app.SendAsync(method, url, body);
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest, field);
            (await DevicesApp.JsonAsync(response)).GetProperty("errors").EnumerateObject().Select(e => e.Name).Should().Equal(field);
        }

        pc.Received().Count.Should().Be(before);
    }

    [Fact]
    public async Task Each_hello_with_the_capability_brings_the_list_an_empty_one_included()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var paired = await app.PairAsync();

        var older = await app.ConnectAsync(paired, null, "transport.keepalive.v1");
        await older.DisposeAsync();
        var pc = await app.ConnectAsync(paired);
        older.Received().Should().BeEmpty();
        Kept(pc).Should().Equal("");

        var second = await app.AddRobotAsync(app.Holder, 'b');
        var third = await app.AddRobotAsync(app.Holder, 'c');
        await app.GiveAsync(pc);
        await app.BeginAsync(pc, second);
        await app.GiveAsync(pc, third);
        await pc.DisposeAsync();
        (await app.StatusAsync(HttpMethod.Delete, app.CarrierUrl(pc.Slug, third))).Should().Be(HttpStatusCode.NoContent);

        pc = await app.ConnectAsync(paired);
        Kept(pc)[0].Split(',').Should().BeEquivalentTo([app.Robot.ToString(), second.ToString()], "the one that waits is in it and the one that leaves is not");
    }

    [Fact]
    public async Task With_the_module_off_a_pc_with_the_capability_receives_no_list()
    {
        await using var app = await PcSharingApp.StartAsync(postgres, new Dictionary<string, string?> { ["Modules:Vacuum:Enabled"] = "false" });
        await using var bruno = await app.OwnerAsync("Bruno", VacuumPcApp.Capability, "pc.control.v1", "pc.key.v2");

        // The list goes out at the hello, before any command: the first message would be it.
        var (first, status, _) = await app.RunAsync(bruno.Agent, "key", new { key = "ENTER" }, bruno.Bearer);

        first.GetProperty("type").GetString().Should().StartWith("pc.key.");
        status.Should().Be(HttpStatusCode.NoContent);
    }

    [Fact]
    public async Task A_pc_that_was_off_erases_at_its_next_hello_and_only_then_the_row_leaves()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();
        var paired = pc.Pc;
        await pc.DisposeAsync();

        (await app.StatusAsync(HttpMethod.Delete, app.CarrierUrl(paired.Slug))).Should().Be(HttpStatusCode.NoContent);
        (await app.StatusAsync(HttpMethod.Delete, app.CarrierUrl(paired.Slug))).Should().Be(HttpStatusCode.NoContent);
        (await app.CarriersAsync()).Should().Equal((paired.Slug, "removing"));

        var refusing = await app.ConnectAsync(paired, fake => fake.Answers[Keep] = PcAnswer.Refuse("failed"));
        await refusing.DisposeAsync();
        (await app.CarriersAsync()).Should().Equal([(paired.Slug, "removing")], "the PC did not erase it");

        pc = await app.ConnectAsync(paired);
        Kept(pc).Should().Equal("");
        await TransportApp.WaitUntilAsync(async () => (await app.CarriersAsync()).Count == 0, "the row leaves");
        (await app.StatusAsync(HttpMethod.Delete, app.CarrierUrl(paired.Slug))).Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Taking_the_key_or_the_robot_away_reaches_a_connected_pc_at_once()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();
        var second = await app.AddRobotAsync(app.Holder, 'b');
        await app.GiveAsync(pc, second);

        (await app.StatusAsync(HttpMethod.Delete, app.CarrierUrl(pc.Slug))).Should().Be(HttpStatusCode.NoContent);
        await TransportApp.WaitUntilAsync(async () => (await app.CarriersAsync()).Count == 0, "the row leaves");
        Kept(pc)[^1].Should().Be(second.ToString());

        (await app.StatusAsync(HttpMethod.Delete, $"{VacuumPcApp.Robots}/{second}")).Should().Be(HttpStatusCode.NoContent);
        await TransportApp.WaitUntilAsync(() => Kept(pc)[^1].Length == 0, "the empty list");
        (await app.CountAsync("vacuum.carriers")).Should().Be(0);
    }

    [Fact]
    public async Task A_key_confirmed_after_it_was_taken_away_is_erased_again()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.NewPcAsync();
        var transferId = await app.BeginAsync(pc);
        pc.Before = async message =>
        {
            if (message.Type == Put)
            {
                (await app.StatusAsync(HttpMethod.Delete, app.CarrierUrl(pc.Slug))).Should().Be(HttpStatusCode.NoContent);
            }
        };

        (await app.StatusAsync(HttpMethod.Put, app.KeyUrl(pc.Slug), new { transferId, @sealed = VacuumPcApp.Sealed() }))
            .Should().Be(HttpStatusCode.NotFound);

        await TransportApp.WaitUntilAsync(async () => await app.CountAsync("vacuum.carriers") == 0, "the row leaves");
        pc.Received()[^1].Type.Should().Be(Keep, "the last word is the list without the robot");
        Kept(pc)[^1].Should().BeEmpty();
    }

    [Fact]
    public async Task Removing_the_pc_or_the_account_erases_the_rows()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var lost = await app.ReadyPcAsync("PC Perdido");
        var pc = await app.ReadyPcAsync();

        (await app.StatusAsync(HttpMethod.Post, $"/api/v1/devices/agents/{lost.Pc.Id}/revoke-own", new { })).Should().Be(HttpStatusCode.OK);
        (await app.CarriersAsync()).Should().Equal((pc.Slug, "ready"));
        await TransportApp.WaitUntilAsync(async () => await app.CountAsync("vacuum.carriers") == 1, "the row of the removed PC leaves");
        var lists = pc.Received(Keep).Count;

        using var revoked = await app.App.SendAsync(
            HttpMethod.Post, $"/api/v1/identity/guests/{app.Holder.UserId}/revoke", null, app.Transport.Login.AccessToken);
        revoked.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await app.CountAsync("vacuum.carriers")).Should().Be(0);
        (await app.CountAsync("vacuum.robots")).Should().Be(0);
        await TransportApp.WaitUntilAsync(() => pc.Received(Keep).Count > lists, "the PC that stays connected hears a new list");
        Kept(pc)[^1].Should().BeEmpty();
    }

    [Fact]
    public async Task A_pc_keeps_eight_robots_and_the_ninth_is_refused_before_it()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.NewPcAsync();
        foreach (var hash in "bcdef012")
        {
            await app.BeginAsync(pc, await app.AddRobotAsync(app.Holder, hash));
        }

        (await app.RefusalAsync(HttpMethod.Post, app.CarriersUrl(), new { agentId = pc.Slug })).Should().Be((HttpStatusCode.Conflict, "invalid"));

        pc.Received(Begin).Should().HaveCount(8);
        await pc.DisposeAsync();
        Kept(await app.ConnectAsync(pc.Pc))[0].Split(',').Should().HaveCount(8);
    }

    [Fact]
    public async Task The_sealed_text_is_in_no_row_log_trace_or_answer()
    {
        const string mark = "MARCADOTEXTOSELADO";
        var traced = new ConcurrentQueue<string>();
        using var listener = new ActivityListener
        {
            ShouldListenTo = _ => true,
            Sample = (ref ActivityCreationOptions<ActivityContext> _) => ActivitySamplingResult.AllDataAndRecorded,
            ActivityStopped = activity => traced.Enqueue(
                $"{activity.DisplayName} {string.Join(' ', activity.TagObjects)} {string.Join(' ', activity.Events.SelectMany(e => e.Tags))}"),
        };
        ActivitySource.AddActivityListener(listener);
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.NewPcAsync();
        var body = new { transferId = Guid.Empty, @sealed = VacuumPcApp.Sealed(mark) };
        var answers = new List<string>();

        foreach (var answer in new[]
        {
            PcAnswer.Refuse("sealed_invalid", $"não abre: {body.@sealed}"), PcAnswer.Refuse($"x_{mark}"), PcAnswer.Fall, PcAnswer.Done,
        })
        {
            pc.Answers[Put] = answer;
            body = body with { transferId = await app.BeginAsync(pc) };
            using var response = await app.SendWhileTimePassesAsync(HttpMethod.Put, app.KeyUrl(pc.Slug), body, Guid.NewGuid());
            answers.Add($"{response.Headers} {await response.Content.ReadAsStringAsync(Ct)}");
            if (answer.Act == PcAct.Fall)
            {
                pc.Received(Put)[^1].Body.GetProperty("sealed").GetString().Should().Contain(mark);
                pc = await app.ConnectAsync(pc.Pc);
            }
        }

        using (var refused = await app.SendAsync(HttpMethod.Put, app.KeyUrl(pc.Slug), new { body.transferId, @sealed = body.@sealed + "-" }))
        {
            answers.Add(await refused.Content.ReadAsStringAsync(Ct));
        }

        (await app.CarriersAsync()).Should().Equal((pc.Slug, "ready"));
        var rows = await app.EveryRowAsync();
        rows.Should().Contain(pc.Slug, "the search sees the rows of the module").And.NotContain(mark);
        string.Join('\n', app.App.Logs.Lines).Should().Contain("vacuum").And.NotContain(mark);
        string.Join('\n', app.App.Logs.Scopes).Should().NotContain(mark);
        string.Join('\n', traced).Should().Contain("vacuum").And.NotContain(mark);
        string.Join('\n', answers).Should().NotContain(mark);
    }

    /// <summary>Each list that the PC received, as its ids separated by commas.</summary>
    private static List<string> Kept(VacuumPc pc) =>
        [.. pc.Received(Keep).Select(m => string.Join(',', m.Body.GetProperty("robotIds").EnumerateArray().Select(id => id.GetString())))];

    private static async Task<(HttpStatusCode Status, string Text)> ProblemAsync(
        VacuumPcApp app, HttpMethod method, string url, object? body, GuestSession? who = null)
    {
        using var response = await app.SendAsync(method, url, body, who);
        var problem = System.Text.Json.Nodes.JsonNode.Parse(await response.Content.ReadAsStringAsync(Ct))!.AsObject();
        problem.Remove("traceId");
        return (response.StatusCode, problem.ToJsonString());
    }
}
