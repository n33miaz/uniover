using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using UniOver.BuildingBlocks.Messaging;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Ports;

namespace UniOver.IntegrationTests.Tv;

/// <summary>A PC that was told to leave a TV and did not say whether it did: who has only that TV no longer reaches the PC.</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvOpenLostAnswerTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task AfterALostAnswer_AKeyOfAMemberOfTheFormerTv_NeverReachesThePc()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        var member = await scene.MemberOfOtherAsync();
        await using var agent = await scene.Phone.ConnectAsync();

        await scene.LoseTheAnswerAsync(agent);

        await scene.ShouldRefuseTheKeyAsync(scene.Other!.Value, member.Login.AccessToken);
        await scene.Phone.NothingElseReachedAsync(agent);
    }

    [Fact]
    public async Task BeforeThePcAnswers_TheFormerTvIsAlreadyParked_AndItsAccessIsRemoved()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        var member = await scene.MemberOfOtherAsync();
        await using var agent = await scene.Phone.ConnectAsync();

        var open = scene.OpenAsync();
        await TvOpenScene.ShouldStillWaitAsync(open);
        var select = await TvPhoneAccessScene.ReceiveAsync(agent, "tv.select.v1");

        // What a process that stops now leaves behind.
        await scene.ShouldBeParkedAsync();
        (await RemovalsAsync(app)).Should().Be(1);
        await scene.ShouldRefuseTheKeyAsync(scene.Other!.Value, member.Login.AccessToken);

        await TvApp.ReplyAsync(agent, select);
        await TvPhoneAccessScene.StatusAsync(open, "ok");
        (await RemovalsAsync(app)).Should().Be(1, "one switch removes the access once");
    }

    [Theory]
    [InlineData("select_failed")]
    [InlineData("agent_stopping")]
    [InlineData("something_new")]
    [InlineData("agent_stalled")]
    [InlineData("invalid_message")]
    public async Task ARefusalThatDoesNotProveThatThePcStayed_ParksTheFormerTv(string code)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        await using var agent = await scene.Phone.ConnectAsync();

        await TvOpenScene.SelectedAsync(agent, scene.OpenAsync(), TvSharedPc.FoundTv, "failed", TvApp.Failed(code));

        await scene.ShouldBeParkedAsync();
        await scene.OpenAndSelectAsync(agent);
    }

    [Fact]
    public async Task AConnectionLostAfterTheOrderLeft_ParksTheFormerTv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        Task<HttpResponseMessage> open;
        await using (var agent = await scene.Phone.ConnectAsync())
        {
            open = scene.OpenAsync();
            await TvOpenScene.ShouldStillWaitAsync(open);
            await TvPhoneAccessScene.ReceiveAsync(agent, "tv.select.v1");
        }

        await scene.ShouldFailInTimeAsync(open);

        await scene.ShouldBeParkedAsync();
    }

    /// <summary>The codes of the gateway: only two of them are given before anything leaves this API.</summary>
    [Theory]
    [InlineData(TvSendStatus.AgentOffline, "agent_stalled", true)]
    [InlineData(TvSendStatus.InvalidMessage, "invalid_message", true)]
    [InlineData(TvSendStatus.InvalidMessage, "something_new", false)]
    [InlineData(TvSendStatus.AgentOffline, "agent_offline", false)]
    [InlineData(TvSendStatus.AgentTimeout, "agent_timeout", false)]
    public async Task TheFormerTvTakesThePcBack_OnlyWhenTheOrderSurelyNeverLeft(TvSendStatus status, string code, bool stayed)
    {
        var outcome = TvSendOutcome.Failed(status, code);
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions
        {
            ConfigureServices = services => services.AddSingleton<ITvCommandSender>(_ => new FixedSender(outcome)),
        });
        var scene = await TvOpenScene.SetAsync(app);
        await using var agent = await scene.Phone.ConnectAsync();

        await TvPhoneAccessScene.StatusAsync(scene.OpenAsync(), "failed");

        await (stayed ? scene.ShouldBeUnchangedAsync() : scene.ShouldBeParkedAsync());
    }

    [Fact]
    public async Task AfterALostAnswer_TheFormerTvOpensAgain_EvenIfThePcNeverLeftIt_AndItsMembersHaveItBack()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        var other = scene.Other!.Value;
        var member = await scene.MemberOfOtherAsync();
        await using var agent = await scene.Phone.ConnectAsync();
        await scene.LoseTheAnswerAsync(agent);

        // The PC answers ok for the TV it already has, as for one it goes to.
        var body = await scene.OpenAndSelectAsync(agent, other, TvOpenScene.OtherTv);

        body.GetProperty("tvId").GetGuid().Should().Be(other);
        await scene.ShouldBeUnchangedAsync();
        (await TvRouteOwnership.MembersAsync(app, other)).Should().Equal(member.UserId);
        (await scene.ListedAsync(other, member.Login.AccessToken)).GetProperty("away").GetBoolean().Should().BeFalse();
        await scene.PressAsync(agent, other, member.Login.AccessToken);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("tv_not_found")]
    public async Task ATvRegisteredOnThePcMeanwhile_KeepsIt(string? refusal)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        await using var agent = await scene.Phone.ConnectAsync();
        var open = scene.OpenAsync();
        await TvOpenScene.ShouldStillWaitAsync(open);
        var select = await TvPhoneAccessScene.ReceiveAsync(agent, "tv.select.v1");
        var third = await TvOpenScene.AddTvAsync(app, scene.Phone.Pc.Slug, scene.Phone.Owner.UserId, null, "TV da Varanda");

        await TvApp.ReplyAsync(agent, select, refusal is null ? null : TvApp.Failed(refusal));
        await TvPhoneAccessScene.StatusAsync(open, refusal is null ? "failed" : "not_found");

        (await TvRouteOwnership.ReadAsync(app, third))!.AgentSlug.Should().Be(scene.Phone.Pc.Slug);
        await scene.ShouldBeParkedAsync();
    }

    [Fact]
    public async Task ARefusedSwitch_ThatIsNoLongerTheLastOne_DoesNotGiveThePcBack()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        await using var agent = await scene.Phone.ConnectAsync();
        var first = scene.OpenAsync();
        await TvOpenScene.ShouldStillWaitAsync(first);
        var refused = await TvPhoneAccessScene.ReceiveAsync(agent, "tv.select.v1");
        var second = scene.OpenAsync();
        await TvOpenScene.ShouldStillWaitAsync(second);
        var taken = await TvPhoneAccessScene.ReceiveAsync(agent, "tv.select.v1");

        await TvApp.ReplyAsync(agent, refused, TvApp.Failed("tv_not_found"));
        await TvPhoneAccessScene.StatusAsync(first, "not_found");
        await scene.ShouldBeParkedAsync();

        await TvApp.ReplyAsync(agent, taken);
        await TvPhoneAccessScene.StatusAsync(second, "ok");
        (await TvRouteOwnership.ReadAsync(app, scene.Phone.Tv))!.AgentSlug.Should().Be(scene.Phone.Pc.Slug);
    }

    /// <summary>What was decided before the lock changes while the request waits for it.</summary>
    [Theory]
    [InlineData("UPDATE tv.tvs SET nearby_id = '1111222233334444' WHERE id = '{other}'")]
    [InlineData("UPDATE tv.tvs SET agent_slug = NULL, owner_id = '{owner}' WHERE id = '{other}'")]
    [InlineData("UPDATE tv.tvs SET owner_id = gen_random_uuid() WHERE id = '{tv}'")]
    public async Task WhenWhatWasDecidedNoLongerHolds_NothingIsSent(string change)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        await using var agent = await scene.Phone.ConnectAsync();
        await using var connection = new NpgsqlConnection(app.Database.OwnerConnection);
        await connection.OpenAsync(Ct);
        await using var transaction = await connection.BeginTransactionAsync(Ct);
        await ExecuteAsync(change.Replace("{other}", $"{scene.Other}", StringComparison.Ordinal)
            .Replace("{tv}", $"{scene.Phone.Tv}", StringComparison.Ordinal)
            .Replace("{owner}", $"{scene.Phone.Owner.UserId}", StringComparison.Ordinal));

        await using var xid = new NpgsqlCommand("SELECT pg_current_xact_id()::text", connection, transaction);
        var holder = (string)(await xid.ExecuteScalarAsync(Ct))!;

        var open = scene.OpenAsync();
        await TvApp.WaitUntilAsync(async () => open.IsCompleted || await IsWaitedForAsync(app, holder), "request behind the lock");
        await transaction.CommitAsync(Ct);

        await TvPhoneAccessScene.StatusAsync(open, "failed");
        await scene.Phone.NothingElseReachedAsync(agent);
        (await RemovalsAsync(app)).Should().Be(0);
        (await TvRouteOwnership.ReadAsync(app, scene.Other!.Value))!.ParkedOn.Should().BeNull();

        async Task ExecuteAsync(string sql)
        {
            await using var command = new NpgsqlCommand(sql, connection, transaction);
            (await command.ExecuteNonQueryAsync(Ct)).Should().Be(1);
        }
    }

    [Fact]
    public async Task AfterALostAnswer_ThePcIsStillHeldForWhoOpened()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvOpenScene.SetAsync(app);
        var friend = await TvSharedPc.PersonAsync(app, "Vizinha", 145);
        await TvSharedPc.ShareAsync(app, scene.Phone.Pc, friend.UserId);
        // It says nothing about a TV of its own, so only the hold tells that it is not free.
        await using var agent = await TvSharedPc.ConnectAsync(app, scene.Phone.Pc, TvSharedPc.Free);

        await scene.LoseTheAnswerAsync(agent);

        await TvSharedPc.ShouldBeInUseAsync(TvSharedPc.SelectAsync(app, scene.Phone.Pc.Slug, friend.Login.AccessToken));
        await TvSharedPc.ShouldBeInUseAsync(TvSharedPc.CreateAsync(app, scene.Phone.Pc.Slug, friend.Login.AccessToken));
    }

    [Fact]
    public async Task AfterALostAnswer_NothingOfThePcIsShownAsTheFormerTv_AlsoWhenItIsTheDefault()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var house = await TvRouteOwnership.HouseTvAsync(app);
        await app.ExecuteSqlAsync($"UPDATE tv.tvs SET nearby_id = '{TvOpenScene.OtherTv}' WHERE id = '{house}'");
        var owner = new GuestSession(await TvRouteOwnership.AdministratorIdAsync(app), app.OwnerEmail, app.OwnerPassword, app.Login);
        var phone = new TvPhoneAccessScene(app, owner, await TvPhoneAccessScene.PhoneTvAsync(app, owner, "samsung", 'a'), app.Agent);
        await TvOpenScene.LinkAsync(phone);
        var scene = new TvOpenScene(phone, house);
        await using var agent = await phone.ConnectAsync();
        await ReportAsync("com.exemplo.antes");
        await TvApp.WaitUntilAsync(async () => await AppOfAsync(house) == "com.exemplo.antes", "state");
        using var events = await app.OpenEventsAsync(await app.StreamTicketAsync(), $"?tvId={house}");
        events.StatusCode.Should().Be(HttpStatusCode.OK);
        using var reader = new SseReader(await events.Content.ReadAsStreamAsync(Ct));
        (await NextStateAsync()).GetProperty("app").GetString().Should().Be("com.exemplo.antes");

        await scene.LoseTheAnswerAsync(agent);

        // The screens that were open learn it, and get nothing more of the PC.
        JsonElement seen;
        do
        {
            seen = await NextStateAsync();
        }
        while (seen.GetProperty("agentLinked").GetBoolean());
        seen.GetProperty("app").ValueKind.Should().Be(JsonValueKind.Null);
        await ReportAsync("com.exemplo.depois");
        await phone.NothingElseReachedAsync(agent);
        var state = await scene.StateAsync(house);
        state.GetProperty("agentLinked").GetBoolean().Should().BeFalse();
        state.GetProperty("app").ValueKind.Should().Be(JsonValueKind.Null);
        using (var response = await app.GetAsync("/api/v1/tv/config"))
        {
            (await TvApp.JsonAsync(response)).GetProperty("agentSlug").ValueKind.Should().Be(JsonValueKind.Null);
        }

        var listed = await scene.ListedAsync(house);
        listed.GetProperty("away").GetBoolean().Should().BeTrue();
        listed.GetProperty("isDefault").GetBoolean().Should().BeTrue();

        // What the PC said of the former TV does not come back with the TV that opens now.
        await scene.OpenAndSelectAsync(agent);
        (await AppOfAsync(phone.Tv)).Should().BeNull();

        Task ReportAsync(string package) => agent.SendTextAsync(agent.Envelope("tv.state.v1", TvApp.StateBody(app: package)));

        async Task<string?> AppOfAsync(Guid tv) => (await scene.StateAsync(tv)).GetProperty("app").GetString();

        async Task<JsonElement> NextStateAsync()
        {
            while (true)
            {
                var frame = await reader.NextAsync() ?? throw new InvalidOperationException("the stream ended");
                if (frame.EventType == "tv.state")
                {
                    return frame.Data!.Value;
                }
            }
        }
    }

    private static async Task<int> RemovalsAsync(TvApp app)
    {
        await using var db = app.Db();
        return await db.Set<OutboxMessage>().CountAsync(m => m.Type == TvDirectAccessRemoved.EventType, Ct);
    }

    private static async Task<bool> IsWaitedForAsync(TvApp app, string transaction)
    {
        await using var connection = new NpgsqlConnection(app.Database.OwnerConnection);
        await connection.OpenAsync(Ct);
        await using var command = new NpgsqlCommand(
            "SELECT count(*) FROM pg_locks WHERE NOT granted AND transactionid::text = @holder", connection);
        command.Parameters.AddWithValue("holder", transaction);
        return (long)(await command.ExecuteScalarAsync(Ct))! > 0;
    }

    private sealed class FixedSender(TvSendOutcome outcome) : ITvCommandSender
    {
        public Task<TvSendOutcome> RequestAsync(string agentId, TvMessage message, TimeSpan timeout, CancellationToken cancellationToken) =>
            Task.FromResult(outcome);

        public Task<TvSendOutcome> PostAsync(string agentId, TvMessage message, CancellationToken cancellationToken) => Task.FromResult(outcome);
    }
}
