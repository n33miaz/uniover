using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Host.Vacuum;

/// <summary>Reading and commanding a robot through a PC: one PC, one message, and what the caller hears in each case.</summary>
[Collection(PostgresGroup.Name)]
public sealed class VacuumCommandsTests(PostgresFixture postgres)
{
    private const string Read = "vacuum.read.v1";
    private const string Command = "vacuum.command.v1";
    private static readonly object Body = new { control = "cleaning", value = true };

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_reading_and_a_command_give_the_controls_as_the_pc_sent_them()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();

        var state = await app.OkAsync(HttpMethod.Get, app.StateUrl);
        var done = await app.CommandAsync();
        await app.OkAsync(HttpMethod.Post, app.CommandsUrl, new { control = "suction", value = "gentle" });
        await app.OkAsync(HttpMethod.Post, app.CommandsUrl, new { control = "dock" });

        JsonElement.DeepEquals(state.GetProperty("controls"), JsonSerializer.SerializeToElement(VacuumPc.Controls)).Should().BeTrue(state.GetRawText());
        done.GetProperty("outcome").GetString().Should().Be("done");
        done.GetProperty("controls").GetRawText().Should().Be(state.GetProperty("controls").GetRawText());
        pc.Received(Read).Should().ContainSingle();
        pc.Received(Command).Select(m => m.Body.GetRawText()).Should().Equal(
            $$"""{"robotId":"{{app.Robot}}","control":"cleaning","value":true}""",
            $$"""{"robotId":"{{app.Robot}}","control":"suction","value":"gentle"}""",
            $$"""{"robotId":"{{app.Robot}}","control":"dock"}""");
    }

    [Fact]
    public async Task What_the_pc_refuses_has_its_code_and_no_other_pc_is_tried()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();
        var second = await app.ReadyPcAsync("PC do Quarto");

        // The last one takes the PC out of the choice.
        string[] codes = ["busy", "unreachable", "not_known", "unknown_robot", "invalid", "failed", "not_paired"];
        foreach (var code in codes)
        {
            pc.Answers[Command] = PcAnswer.Refuse(code);
            (await app.RefusalAsync(HttpMethod.Post, app.CommandsUrl, Body)).Should().Be((HttpStatusCode.Conflict, code));
        }

        pc.Received(Command).Should().HaveCount(codes.Length, "each one goes once");
        second.Received(Command).Should().BeEmpty();
    }

    [Fact]
    public async Task A_command_that_perhaps_ran_is_uncertain_and_the_same_key_does_not_send_it_again()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();
        var second = await app.ReadyPcAsync("PC do Quarto");

        string[] codes = ["uncertain", "agent_stopping", "um_codigo_novo"];
        foreach (var code in codes)
        {
            pc.Answers[Command] = PcAnswer.Refuse(code);
            var key = Guid.NewGuid();
            foreach (var _ in new[] { 1, 2 })
            {
                (await app.CommandAsync(key)).GetRawText().Should().Be("""{"outcome":"uncertain"}""", code);
            }
        }

        pc.Received(Command).Should().HaveCount(codes.Length, "each one goes once");
        second.Received(Command).Should().BeEmpty();
    }

    /// <param name="returns">Whether the PC connects again while the answer is awaited.</param>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_connection_that_falls_after_the_sending_is_uncertain_and_nothing_is_sent_again(bool returns)
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();
        var second = await app.ReadyPcAsync("PC do Quarto");
        pc.Answers[Command] = PcAnswer.Fall;
        var key = Guid.NewGuid();

        var sending = app.SendAsync(HttpMethod.Post, app.CommandsUrl, Body, key: key);
        await TransportApp.WaitUntilAsync(() => pc.Received(Command).Count == 1, "the command");
        var back = returns ? await app.ConnectAsync(pc.Pc) : null;
        await TransportApp.WaitUntilAsync(() =>
        {
            app.App.Time.Advance(TimeSpan.FromMilliseconds(250));
            return sending.IsCompleted;
        }, "the answer");
        using var response = await sending;

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await DevicesApp.JsonAsync(response)).GetRawText().Should().Be("""{"outcome":"uncertain"}""");
        (await app.CommandAsync(key)).GetProperty("outcome").GetString().Should().Be("uncertain");
        back ??= await app.ConnectAsync(pc.Pc);
        pc.Received(Command).Should().ContainSingle();
        back.Received(Command).Should().BeEmpty();
        second.Received(Command).Should().BeEmpty();
    }

    [Fact]
    public async Task A_command_pressed_with_the_connection_down_is_not_kept_for_the_next_one()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();
        await pc.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => TimersOf(app, seconds: 150) > 0, "the API notices the fall");

        // The PC still counts as connected for a while. The message is of that connection: it is not held for the next one.
        using var response = await app.SendAsync(HttpMethod.Post, app.CommandsUrl, Body);
        var back = await app.ConnectAsync(pc.Pc);

        (await DevicesApp.JsonAsync(response)).GetRawText().Should().Be("""{"outcome":"uncertain"}""");
        back.Received(Command).Should().BeEmpty();
    }

    /// <summary>How many timers of this length the API has made: the waits of the transport have fixed ones.</summary>
    private static int TimersOf(VacuumPcApp app, int seconds) =>
        app.App.Time.CreatedTimers.Count(t => t.Due == TimeSpan.FromSeconds(seconds));

    [Fact]
    public async Task A_caller_that_leaves_does_not_make_the_same_press_go_twice()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();
        var left = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        pc.Before = message => message.Type == Command ? left.Task.WaitAsync(FakeAgent.Patience, Ct) : Task.CompletedTask;
        var key = Guid.NewGuid();
        using var leaving = CancellationTokenSource.CreateLinkedTokenSource(Ct);

        var sending = app.App.SendAsync(
            HttpMethod.Post, app.CommandsUrl, Body, app.Holder.Login.AccessToken, idempotencyKey: key, abandon: leaving.Token);
        await TransportApp.WaitUntilAsync(() => pc.Received(Command).Count == 1, "the command");
        await leaving.CancelAsync();
        using (var during = await app.SendAsync(HttpMethod.Post, app.CommandsUrl, Body, key: key))
        {
            during.StatusCode.Should().Be(HttpStatusCode.Conflict, "the first one has not ended");
        }

        left.SetResult();
        await FluentActions.Awaiting(() => sending).Should().ThrowAsync<OperationCanceledException>();
        await TransportApp.WaitUntilAsync(async () =>
        {
            using var again = await app.SendAsync(HttpMethod.Post, app.CommandsUrl, Body, key: key);
            return again.StatusCode == HttpStatusCode.OK && again.Headers.Contains("Idempotent-Replayed");
        }, "the answer of the first one");

        pc.Received(Command).Should().ContainSingle();
    }

    [Fact]
    public async Task A_command_without_an_answer_in_time_is_uncertain_and_a_reading_says_the_code()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();
        pc.Answers[Command] = PcAnswer.Silence;
        pc.Answers[Read] = PcAnswer.Silence;

        using var command = await app.SendWhileTimePassesAsync(HttpMethod.Post, app.CommandsUrl, Body);
        using var reading = await app.SendWhileTimePassesAsync(HttpMethod.Get, app.StateUrl);

        command.StatusCode.Should().Be(HttpStatusCode.OK);
        (await DevicesApp.JsonAsync(command)).GetProperty("outcome").GetString().Should().Be("uncertain");
        reading.StatusCode.Should().Be(HttpStatusCode.GatewayTimeout);
        (await DevicesApp.JsonAsync(reading)).GetProperty("code").GetString().Should().Be("agent_timeout");
        pc.Received(Command).Should().ContainSingle();
        pc.Received(Read).Should().ContainSingle();
    }

    [Fact]
    public async Task A_reading_says_the_code_of_the_gateway_and_of_the_agent()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();
        foreach (var code in new[] { "busy", "unreachable", "not_known", "unknown_robot", "failed", "agent_stopping" })
        {
            pc.Answers[Read] = PcAnswer.Refuse(code);
            (await app.RefusalAsync(HttpMethod.Get, app.StateUrl)).Should().Be((HttpStatusCode.Conflict, code));
        }

        pc.Answers[Read] = PcAnswer.Fall;
        using var fallen = await app.SendWhileTimePassesAsync(HttpMethod.Get, app.StateUrl);

        fallen.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await DevicesApp.JsonAsync(fallen)).GetProperty("code").GetString().Should().Be("agent_offline");
    }

    [Fact]
    public async Task Without_a_ready_pc_connected_the_answer_is_at_once()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var offline = (HttpStatusCode.ServiceUnavailable, "agent_offline");
        (await app.RefusalAsync(HttpMethod.Post, app.CommandsUrl, Body)).Should().Be(offline);

        var waiting = await app.NewPcAsync("PC à Espera");
        await app.BeginAsync(waiting);
        var pc = await app.ReadyPcAsync();
        await pc.DisposeAsync();
        await TransportApp.WaitUntilAsync(() =>
        {
            app.App.Time.Advance(TimeSpan.FromSeconds(10));
            return app.Transport.Presence.Get(pc.Slug) is { Connected: false };
        }, "the PC is off");

        // The clock of the API does not move: a wait would not end.
        (await app.RefusalAsync(HttpMethod.Post, app.CommandsUrl, Body)).Should().Be(offline);
        (await app.RefusalAsync(HttpMethod.Get, app.StateUrl)).Should().Be(offline);
        (await app.RefusalAsync(HttpMethod.Post, app.CarriersUrl(), new { agentId = pc.Slug })).Should().Be(offline);
        waiting.Received(Command).Should().BeEmpty();
        waiting.Received(Read).Should().BeEmpty();
    }

    [Fact]
    public async Task A_pc_without_the_capability_is_outdated_and_receives_nothing()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();
        await pc.DisposeAsync();
        var older = await app.ConnectAsync(pc.Pc, null, "pc.control.v1");
        var outdated = (HttpStatusCode.Conflict, "agent_outdated");

        (await app.RefusalAsync(HttpMethod.Post, app.CommandsUrl, Body)).Should().Be(outdated);
        (await app.RefusalAsync(HttpMethod.Get, app.StateUrl)).Should().Be(outdated);
        (await app.RefusalAsync(HttpMethod.Post, app.CarriersUrl(), new { agentId = pc.Slug })).Should().Be(outdated);
        (await app.RefusalAsync(HttpMethod.Put, app.KeyUrl(pc.Slug), new { transferId = Guid.NewGuid(), @sealed = VacuumPcApp.Sealed() }))
            .Should().Be(outdated);

        older.Received().Should().BeEmpty();
    }

    [Fact]
    public async Task A_mute_pc_is_stalled_and_receives_nothing()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var paired = await app.PairAsync();
        var pc = await app.ConnectAsync(paired, null, VacuumPcApp.Capability, "transport.keepalive.v1");
        await app.GiveAsync(pc);
        app.App.Time.Advance(TimeSpan.FromSeconds(36));

        (await app.RefusalAsync(HttpMethod.Post, app.CommandsUrl, Body)).Should().Be((HttpStatusCode.ServiceUnavailable, "agent_stalled"));
        (await app.RefusalAsync(HttpMethod.Get, app.StateUrl)).Should().Be((HttpStatusCode.ServiceUnavailable, "agent_stalled"));

        pc.Received(Command).Should().BeEmpty();
        pc.Received(Read).Should().BeEmpty();
    }

    /// <param name="code">Said by the PC before any handler: nothing reached the robot.</param>
    [Theory]
    [InlineData("agent_starting")]
    [InlineData("invalid_message")]
    public async Task A_command_that_the_pc_refused_before_reading_it_is_not_uncertain(string code)
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();
        pc.Answers[Command] = PcAnswer.Refuse(code);

        using var response = await app.SendAsync(HttpMethod.Post, app.CommandsUrl, Body);

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        var problem = await DevicesApp.JsonAsync(response);
        problem.GetProperty("code").GetString().Should().Be(code);
        problem.GetProperty("title").GetString().Should().EndWith("Tente de novo em instantes.");
    }

    [Fact]
    public async Task A_state_of_another_robot_or_none_is_not_an_answer()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();
        pc.StateOf = Guid.NewGuid();

        (await app.RefusalAsync(HttpMethod.Get, app.StateUrl)).Should().Be((HttpStatusCode.Conflict, "failed"));
        (await app.CommandAsync()).GetRawText().Should().Be("""{"outcome":"uncertain"}""");

        pc.Answers[Read] = PcAnswer.Bare;
        pc.Answers[Command] = PcAnswer.Bare;
        (await app.RefusalAsync(HttpMethod.Get, app.StateUrl)).Should().Be((HttpStatusCode.Conflict, "failed"));
        (await app.CommandAsync()).GetRawText().Should().Be("""{"outcome":"uncertain"}""");
    }

    [Fact]
    public async Task Of_two_states_for_the_same_request_the_first_one_counts()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();
        pc.Repeats = true;

        foreach (var answer in new[] { await app.OkAsync(HttpMethod.Get, app.StateUrl), await app.CommandAsync() })
        {
            JsonElement.DeepEquals(answer.GetProperty("controls"), JsonSerializer.SerializeToElement(VacuumPc.Controls))
                .Should().BeTrue(answer.GetRawText());
        }
    }

    [Fact]
    public async Task A_pc_that_left_the_account_does_not_hide_another_that_is_ready()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var left = await app.ReadyPcAsync("PC Perdido");
        var pc = await app.ReadyPcAsync();

        // Its row and its connection are still there, as in the instants before the API ends them.
        await app.ExecuteAsync($"UPDATE devices.agents SET revoked_at = now() WHERE id = {left.Pc.Id}");

        (await app.CommandAsync()).GetProperty("outcome").GetString().Should().Be("done");
        await app.OkAsync(HttpMethod.Get, app.StateUrl);
        left.Received(Command).Should().BeEmpty();
        left.Received(Read).Should().BeEmpty();
        pc.Received(Command).Should().ContainSingle();
    }

    /// <param name="type">The message in which the robot refuses the key.</param>
    [Theory]
    [InlineData(Read)]
    [InlineData(Command)]
    public async Task The_oldest_ready_pc_is_used_until_the_robot_refuses_its_key(string type)
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();
        var second = await app.ReadyPcAsync("PC do Quarto");
        await app.CommandAsync();
        pc.Received(Command).Should().ContainSingle();
        pc.Answers[type] = PcAnswer.Refuse("not_paired");

        (type == Read ? await app.RefusalAsync(HttpMethod.Get, app.StateUrl) : await app.RefusalAsync(HttpMethod.Post, app.CommandsUrl, Body))
            .Should().Be((HttpStatusCode.Conflict, "not_paired"));

        (await app.CarriersAsync()).Should().Equal((pc.Slug, "key_changed"), (second.Slug, "ready"));
        var before = pc.Received(Command).Count;
        await app.CommandAsync();
        pc.Received(Command).Count.Should().Be(before);
        second.Received(Command).Should().ContainSingle();

        await second.DisposeAsync();
        pc.Answers.Clear();
        await app.GiveAsync(pc);
        (await app.CarriersAsync()).Should().BeEquivalentTo([(pc.Slug, "ready"), (second.Slug, "ready")]);
    }

    [Fact]
    public async Task Each_command_enters_the_trail_with_the_account_the_control_and_the_outcome()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        (await app.RefusalAsync(HttpMethod.Post, app.CommandsUrl, Body)).Code.Should().Be("agent_offline");
        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        var pc = await app.ReadyPcAsync();
        await app.OkAsync(HttpMethod.Get, app.StateUrl);
        await app.CommandAsync();
        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        pc.Answers[Command] = PcAnswer.Refuse("uncertain");
        await app.CommandAsync();

        var lines = await TrailAsync(app, "action=vacuum.robot.command");

        lines.Select(l => (l.GetProperty("detail").GetString(), l.GetProperty("outcome").GetString())).Should().Equal(
            ("cleaning=uncertain", "failure"), ("cleaning=done", "success"), ("cleaning=agent_offline", "failure"));
        lines.Should().OnlyContain(l => l.GetProperty("actor").GetProperty("id").GetGuid() == app.Holder.UserId
            && l.GetProperty("target").GetString() == app.Robot.ToString());
        (await TrailAsync(app, "module=vacuum&outcome=failure")).Should().HaveCount(2);
        (await TrailAsync(app, "module=vacuum&outcome=success")).Should().HaveCount(2, "the robot added and the command done");
        (await TrailAsync(app, "module=vacuum&outcome=denied")).Should().BeEmpty();
    }

    private static async Task<List<JsonElement>> TrailAsync(VacuumPcApp app, string query)
    {
        using var response = await app.App.SendAsync(HttpMethod.Get, $"/api/v1/identity/audit?{query}", null, app.Transport.Login.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return [.. (await DevicesApp.JsonAsync(response)).GetProperty("items").EnumerateArray()];
    }
}
