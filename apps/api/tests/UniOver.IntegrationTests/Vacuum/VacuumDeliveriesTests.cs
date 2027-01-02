using System.Net;
using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Vacuum.Features;

namespace UniOver.IntegrationTests.Host.Vacuum;

/// <summary>A delivery serves one robot, one PC and one connection, once; and it does not cross with what the PC is told to erase.</summary>
[Collection(PostgresGroup.Name)]
public sealed class VacuumDeliveriesTests(PostgresFixture postgres)
{
    private const string Begin = "vacuum.key.begin.v1";
    private const string Put = "vacuum.key.put.v1";
    private const string Keep = "vacuum.keep.v1";
    private static readonly (HttpStatusCode, string?) _expired = (HttpStatusCode.Conflict, "expired");

    /// <summary>Long enough for a message that should not go to arrive, when it does go.</summary>
    private static readonly TimeSpan _aMoment = TimeSpan.FromMilliseconds(500);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Two_deliveries_at_once_do_not_pass_the_limit_of_the_pc()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.NewPcAsync();
        foreach (var hash in "bcdef01")
        {
            await app.BeginAsync(pc, await app.AddRobotAsync(app.Holder, hash));
        }

        var other = await app.AddRobotAsync(app.Holder, '2');
        pc.Answers[Begin] = PcAnswer.Silence;
        var asking = new[] { app.Robot, other }
            .Select(robot => app.SendAsync(HttpMethod.Post, app.CarriersUrl(robot), new { agentId = pc.Slug })).ToList();
        await TransportApp.WaitUntilAsync(() => pc.Received(Begin).Count == 9, "both reach the PC");
        foreach (var message in pc.Received(Begin).Skip(7))
        {
            await pc.AnswerAsync(message, PcAnswer.Done);
        }

        var statuses = (await Task.WhenAll(asking)).Select(r => r.StatusCode).ToList();

        statuses.Should().BeEquivalentTo([HttpStatusCode.OK, HttpStatusCode.Conflict]);
        (await app.CountAsync("vacuum.carriers")).Should().Be(8);
    }

    [Fact]
    public async Task A_delivery_serves_its_robot_and_its_pc_once()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.NewPcAsync();
        var second = await app.NewPcAsync("PC do Quarto");
        var robot = await app.AddRobotAsync(app.Holder, 'b');
        await app.BeginAsync(second);
        await app.BeginAsync(pc, robot);
        var key = new { transferId = await app.BeginAsync(pc), @sealed = VacuumPcApp.Sealed() };

        (await app.RefusalAsync(HttpMethod.Put, app.KeyUrl(second.Slug), key)).Should().Be(_expired, "it is of another PC");
        (await app.RefusalAsync(HttpMethod.Put, app.KeyUrl(pc.Slug, robot), key)).Should().Be(_expired, "it is of another robot");
        (await app.RefusalAsync(HttpMethod.Put, app.KeyUrl(pc.Slug), key with { transferId = Guid.NewGuid() })).Should().Be(_expired);
        pc.Received(Put).Should().BeEmpty();
        second.Received(Put).Should().BeEmpty();

        (await app.StatusAsync(HttpMethod.Put, app.KeyUrl(pc.Slug), key)).Should().Be(HttpStatusCode.NoContent);
        (await app.RefusalAsync(HttpMethod.Put, app.KeyUrl(pc.Slug), key)).Should().Be(_expired, "it was used");
        pc.Received(Put).Should().ContainSingle();
    }

    [Fact]
    public async Task Of_two_keys_sent_together_for_one_delivery_only_one_reaches_the_pc()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.NewPcAsync();
        var key = new { transferId = await app.BeginAsync(pc), @sealed = VacuumPcApp.Sealed() };
        pc.Answers[Put] = PcAnswer.Silence;

        var first = app.StatusAsync(HttpMethod.Put, app.KeyUrl(pc.Slug), key);
        await TransportApp.WaitUntilAsync(() => pc.Received(Put).Count == 1, "the key");
        var again = app.RefusalAsync(HttpMethod.Put, app.KeyUrl(pc.Slug), key);
        await Task.WhenAny(again, Task.Delay(_aMoment, Ct));
        pc.Received(Put).Should().ContainSingle();
        await pc.AnswerAsync(pc.Received(Put)[0], PcAnswer.Done);

        (await first).Should().Be(HttpStatusCode.NoContent);
        (await again).Should().Be(_expired);
    }

    /// <param name="kept">Whether the PC already had a key that works: it has that one or the new one, and loses neither.</param>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_key_whose_answer_the_connection_lost_stays_only_on_a_pc_that_had_one(bool kept)
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = kept ? await app.ReadyPcAsync() : await app.NewPcAsync();
        var key = new { transferId = await app.BeginAsync(pc), @sealed = VacuumPcApp.Sealed() };
        pc.Answers[Put] = PcAnswer.Fall;

        using var response = await app.SendWhileTimePassesAsync(HttpMethod.Put, app.KeyUrl(pc.Slug), key);
        response.StatusCode.Should().NotBe(HttpStatusCode.NoContent);
        var back = await app.ConnectAsync(pc.Pc);

        Named(back.Received(Keep)[0]).Should().Equal(kept ? [app.Robot] : []);
        (await app.CarriersAsync()).Should().Equal((pc.Slug, kept ? "ready" : "waiting"));
        await app.GiveAsync(back);
        (await app.CarriersAsync()).Should().Equal([(pc.Slug, "ready")], "nothing holds the person back");
    }

    [Fact]
    public async Task A_pc_that_stays_up_and_does_not_answer_the_key_hears_at_once_not_to_keep_it()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.NewPcAsync();
        var key = new { transferId = await app.BeginAsync(pc), @sealed = VacuumPcApp.Sealed() };
        var lists = pc.Received(Keep).Count;
        pc.Answers[Put] = PcAnswer.Silence;

        using var response = await app.SendWhileTimePassesAsync(HttpMethod.Put, app.KeyUrl(pc.Slug), key);

        response.StatusCode.Should().NotBe(HttpStatusCode.NoContent);
        await TransportApp.WaitUntilAsync(() => pc.Received(Keep).Count == lists + 1, "the list without the robot");
        Named(pc.Received(Keep)[^1]).Should().BeEmpty();
    }

    private static List<Guid> Named(PcMessage list) => [.. list.Body.GetProperty("robotIds").EnumerateArray().Select(id => id.GetGuid())];

    /// <param name="minutes">How long after the beginning the key arrives: the PC closes a delivery at five minutes.</param>
    [Theory]
    [InlineData(4, HttpStatusCode.NoContent)]
    [InlineData(5, HttpStatusCode.Conflict)]
    public async Task A_delivery_ends_when_the_pc_ends_it(int minutes, HttpStatusCode expected)
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.NewPcAsync();
        var key = new { transferId = await app.BeginAsync(pc), @sealed = VacuumPcApp.Sealed() };
        var session = app.Transport.Presence.Get(pc.Slug)!.SessionId;
        app.App.Time.Advance(TimeSpan.FromMinutes(minutes));

        var status = await app.StatusAsync(HttpMethod.Put, app.KeyUrl(pc.Slug), key);

        app.Transport.Presence.Get(pc.Slug)!.SessionId.Should().Be(session, "only the time changed");
        status.Should().Be(expected);
        pc.Received(Put).Should().HaveCount(expected == HttpStatusCode.NoContent ? 1 : 0);
    }

    [Fact]
    public async Task A_key_that_a_mute_pc_did_not_receive_can_be_given_again()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ConnectAsync(await app.PairAsync(), null, VacuumPcApp.Capability, "transport.keepalive.v1");
        var key = new { transferId = await app.BeginAsync(pc), @sealed = VacuumPcApp.Sealed() };
        app.App.Time.Advance(TimeSpan.FromSeconds(36));

        (await app.RefusalAsync(HttpMethod.Put, app.KeyUrl(pc.Slug), key)).Should().Be((HttpStatusCode.ServiceUnavailable, "agent_stalled"));
        pc.Received(Put).Should().BeEmpty();

        await pc.BeatAsync();
        await TransportApp.WaitUntilAsync(() => !app.App.Services.GetRequiredService<AgentHealth>().IsUnresponsive(pc.Slug), "the PC is heard again");

        (await app.StatusAsync(HttpMethod.Put, app.KeyUrl(pc.Slug), key)).Should().Be(HttpStatusCode.NoContent);
        pc.Received(Put).Should().ContainSingle();
    }

    [Fact]
    public async Task A_caller_that_leaves_before_the_turn_of_the_pc_does_not_use_the_delivery()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.NewPcAsync();
        var transferId = await app.BeginAsync(pc);
        await using var scope = app.App.Services.CreateAsyncScope();
        var carriers = scope.ServiceProvider.GetRequiredService<VacuumCarriers>();
        using var leaving = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        var turn = await app.App.Services.GetRequiredService<VacuumPcTurns>().EnterAsync(pc.Slug, Ct);

        var giving = carriers.GiveAsync(app.Holder.UserId, app.Robot, pc.Slug, transferId, VacuumPcApp.Sealed(), leaving.Token);
        await Task.Delay(_aMoment, Ct);
        await leaving.CancelAsync();
        await Task.WhenAny(giving, Task.Delay(_aMoment, Ct));
        turn.Dispose();

        await giving.Invoking(g => g).Should().ThrowAsync<OperationCanceledException>();
        pc.Received(Put).Should().BeEmpty();
        (await app.StatusAsync(HttpMethod.Put, app.KeyUrl(pc.Slug), new { transferId, @sealed = VacuumPcApp.Sealed() }))
            .Should().Be(HttpStatusCode.NoContent);
    }

    [Fact]
    public async Task A_delivery_does_not_go_by_another_connection()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.NewPcAsync();
        var key = new { transferId = await app.BeginAsync(pc), @sealed = VacuumPcApp.Sealed() };
        await pc.DisposeAsync();
        var back = await app.ConnectAsync(pc.Pc);

        (await app.RefusalAsync(HttpMethod.Put, app.KeyUrl(pc.Slug), key)).Should().Be(_expired);

        back.Received(Put).Should().BeEmpty();
        await app.GiveAsync(back);
        (await app.CarriersAsync()).Should().Equal((pc.Slug, "ready"));
    }

    [Fact]
    public async Task Of_two_offers_for_the_same_request_the_first_one_counts_and_without_one_nothing_begins()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.NewPcAsync();
        pc.Answers[Begin] = PcAnswer.Bare;
        (await app.RefusalAsync(HttpMethod.Post, app.CarriersUrl(), new { agentId = pc.Slug })).Should().Be((HttpStatusCode.Conflict, "failed"));
        (await app.CarriersAsync()).Should().BeEmpty();

        pc.Answers.Clear();
        pc.Repeats = true;
        var offer = await app.OkAsync(HttpMethod.Post, app.CarriersUrl(), new { agentId = pc.Slug });

        offer.GetProperty("publicKey").GetString().Should().Be(VacuumPc.PublicKey);
    }

    [Fact]
    public async Task While_the_pc_has_a_key_to_erase_a_new_delivery_is_busy()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();
        var lists = pc.Received(Keep).Count;
        pc.Answers[Keep] = PcAnswer.Silence;
        (await app.StatusAsync(HttpMethod.Delete, app.CarrierUrl(pc.Slug))).Should().Be(HttpStatusCode.NoContent);
        await TransportApp.WaitUntilAsync(() => pc.Received(Keep).Count == lists + 1, "the list without the robot");

        (await app.RefusalAsync(HttpMethod.Post, app.CarriersUrl(), new { agentId = pc.Slug })).Should().Be((HttpStatusCode.Conflict, "busy"));

        pc.Received(Begin).Should().ContainSingle("the PC is not asked for a code that leads nowhere");
        (await app.CarriersAsync()).Should().Equal((pc.Slug, "removing"));
        pc.Answers.Clear();
        await pc.AnswerAsync(pc.Received(Keep)[^1], PcAnswer.Done);
        await TransportApp.WaitUntilAsync(async () => (await app.CarriersAsync()).Count == 0, "the row leaves");
        await app.GiveAsync(pc);
        (await app.CarriersAsync()).Should().Equal((pc.Slug, "ready"));
        pc.Received().SkipWhile(m => m.Type != Put || m == pc.Received(Put)[0]).Where(m => m.Type == Keep)
            .Should().OnlyContain(m => m.Body.GetRawText().Contains(app.Robot.ToString()), "no list may erase the new key");
    }

    [Fact]
    public async Task A_key_taken_away_while_the_pc_opens_another_delivery_goes_on_leaving()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();
        pc.Answers[Keep] = PcAnswer.Silence;
        pc.Before = async message =>
        {
            if (message.Type == Begin)
            {
                (await app.StatusAsync(HttpMethod.Delete, app.CarrierUrl(pc.Slug))).Should().Be(HttpStatusCode.NoContent);
            }
        };

        (await app.RefusalAsync(HttpMethod.Post, app.CarriersUrl(), new { agentId = pc.Slug })).Should().Be((HttpStatusCode.Conflict, "busy"));

        (await app.CarriersAsync()).Should().Equal((pc.Slug, "removing"));
    }

    [Fact]
    public async Task A_key_and_a_list_go_to_the_pc_one_after_the_other()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.NewPcAsync();
        var second = await app.AddRobotAsync(app.Holder, 'b');
        await app.GiveAsync(pc, second);
        var key = new { transferId = await app.BeginAsync(pc), @sealed = VacuumPcApp.Sealed() };
        var lists = pc.Received(Keep).Count;
        pc.Answers[Keep] = PcAnswer.Silence;
        pc.Answers[Put] = PcAnswer.Silence;
        (await app.StatusAsync(HttpMethod.Delete, app.CarrierUrl(pc.Slug, second))).Should().Be(HttpStatusCode.NoContent);
        await TransportApp.WaitUntilAsync(() => pc.Received(Keep).Count == lists + 1, "the list");

        // The list was read before the key: the key waits until the PC ends with it.
        var giving = app.StatusAsync(HttpMethod.Put, app.KeyUrl(pc.Slug), key);
        await Task.Delay(_aMoment, Ct);
        pc.Received(Put).Should().ContainSingle("only the one of the other robot");
        await pc.AnswerAsync(pc.Received(Keep)[^1], PcAnswer.Done);
        await TransportApp.WaitUntilAsync(() => pc.Received(Put).Count == 2, "the key");

        // And a list waits until the PC ends with the key.
        lists = pc.Received(Keep).Count;
        (await app.StatusAsync(HttpMethod.Delete, app.CarrierUrl(pc.Slug))).Should().Be(HttpStatusCode.NoContent);
        await Task.Delay(_aMoment, Ct);
        pc.Received(Keep).Should().HaveCount(lists);
        pc.Answers.Clear();
        await pc.AnswerAsync(pc.Received(Put)[^1], PcAnswer.Done);

        (await giving).Should().Be(HttpStatusCode.NotFound, "it was taken away meanwhile");
        await TransportApp.WaitUntilAsync(async () => await app.CountAsync("vacuum.carriers") == 0, "the row leaves");
        pc.Received()[^1].Type.Should().Be(Keep);
    }

    /// <param name="account">Whether the account leaves, and not only the robot.</param>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_pc_that_gets_the_robot_while_it_is_removed_hears_that_it_left(bool account)
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.NewPcAsync();
        await using var connection = new NpgsqlConnection(app.App.Database.OwnerConnection);
        await connection.OpenAsync(Ct);
        await using var delivery = await connection.BeginTransactionAsync(Ct);
        await using (var insert = VacuumPcApp.Command(connection,
            $"INSERT INTO vacuum.carriers (robot_id, agent_slug, since, state) VALUES ({app.Robot}, {pc.Slug}, now(), 'ready')"))
        {
            await insert.ExecuteNonQueryAsync(Ct);
        }

        await using var asking = new NpgsqlCommand("SELECT pg_current_xact_id()::text", connection);
        var held = (string)(await asking.ExecuteScalarAsync(Ct))!;

        // The removal waits for the delivery, which holds the robot, and then finds its row.
        var removing = account
            ? app.App.SendAsync(HttpMethod.Post, $"/api/v1/identity/guests/{app.Holder.UserId}/revoke", null, app.Transport.Login.AccessToken)
            : app.SendAsync(HttpMethod.Delete, $"{VacuumPcApp.Robots}/{app.Robot}");
        await TransportApp.WaitUntilAsync(
            async () => await app.CountAsync($"pg_locks WHERE NOT granted AND transactionid::text = '{held}'") > 0, "the removal waits");
        await delivery.CommitAsync(Ct);
        using var removed = await removing;

        removed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await app.CountAsync("vacuum.carriers")).Should().Be(0);
        await TransportApp.WaitUntilAsync(() => pc.Received(Keep).Count == 2, "the list without the robot");
        pc.Received(Keep)[^1].Body.GetProperty("robotIds").GetArrayLength().Should().Be(0);
    }
}
