using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.PowerSchedule;
using UniOver.Modules.Tv.Features.Siri;
using UniOver.Modules.Tv.Ports;
using Schedule = UniOver.Modules.Tv.Domain.PowerSchedule;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// Whoever paired the PC of a TV owns it and sees it, membership or not (ADR 0043, step d). Streams, the rename by the old
/// route, the layout and the iPhone keys all check the TV against the account that asks.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvOwnerVisibilityTests(PostgresFixture postgres)
{
    private const string TvsUrl = "/api/v1/tv/tvs";
    private const string BindUrl = "/api/v1/tv/config/agent";
    private const int KeepAliveSeconds = 15;

    private static readonly string[] TvOnly = ["module:tv"];
    private static readonly string[] VolumeOnly = ["volume_up"];

    private static readonly object Layout = new
    {
        name = "Sala", buttonSize = "large", showMedia = true, showChannel = true, startPage = "directions",
        padSpeed = "normal", pillLayout = "sides", extraKeys = (string[]?)null, dismissedSuggestions = Array.Empty<string>(),
    };

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>The TV of a PC paired by <paramref name="ownerId"/>, with no membership for anyone.</summary>
    private static async Task<(PairedAgent Pc, Guid Tv)> TvOfAsync(TvApp app, Guid ownerId, bool isDefault = false)
    {
        var pc = await app.PairAsync("PC do Sogro");
        await using (var devices = DevicesApp.CreateContext(app.Database.OwnerConnection))
        {
            await devices.Agents.Where(a => a.Slug == pc.Slug).ExecuteUpdateAsync(set => set.SetProperty(a => a.PairedBy, ownerId), Ct);
        }

        await using var db = app.Db();
        var tv = ConfiguredTv.Create("TV do Sogro", pc.Slug, isDefault, ownerId, DateTimeOffset.UtcNow);
        db.Tvs.Add(tv);
        await db.SaveChangesAsync(Ct);
        app.Services.GetRequiredService<ITvAgentResolver>().Invalidate();
        return (pc, tv.Id);
    }

    private static async Task<Guid> AdministratorIdAsync(TvApp app)
    {
        await using var devices = DevicesApp.CreateContext(app.Database.OwnerConnection);
        return await devices.Agents.Where(a => a.Slug == TvApp.AgentSlug).Select(a => a.PairedBy).SingleAsync(Ct);
    }

    private static async Task<Guid> OwnTvAsync(TvApp app)
    {
        await using var db = app.Db();
        return await db.Tvs.Where(t => t.AgentSlug == TvApp.AgentSlug).Select(t => t.Id).SingleAsync(Ct);
    }

    private static async Task ShareAsync(TvApp app, Guid tvId, Guid userId)
    {
        await using var db = app.Db();
        db.TvMembers.Add(TvMember.Create(tvId, userId, DateTimeOffset.UtcNow));
        await db.SaveChangesAsync(Ct);
    }

    private static async Task<List<Guid>> AccessAsync(TvApp app, Guid userId)
    {
        using var response = await app.GetAsync($"{TvsUrl}/access?userId={userId}");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var person = (await TvApp.JsonAsync(response)).GetProperty("items").EnumerateArray().Single();
        return [.. person.GetProperty("tvIds").EnumerateArray().Select(id => id.GetGuid())];
    }

    private static async Task<SseReader> ReadSnapshotAsync(HttpResponseMessage response)
    {
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var reader = new SseReader(await response.Content.ReadAsStreamAsync(Ct));
        (await reader.NextAsync())!.EventType.Should().Be("tv.state");
        (await reader.NextAsync())!.EventType.Should().Be("tv.shortcuts");
        return reader;
    }

    private static async Task<VirtualAuthenticator> ConfirmedAsync(TvApp app)
    {
        var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, "tv.bind-agent");
        return authenticator;
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task WhoeverPairedThePc_SeesItsTv_WithoutMembership_AndNobodyElseGainsIt(bool pcRemoved)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await app.NewGuestAsync("Sogro", TvOnly, 131);
        var bystander = await app.NewGuestAsync("Alice", TvOnly, 132);
        var bystanderBefore = await AccessAsync(app, bystander.UserId);
        var personBefore = await AccessAsync(app, person.UserId);

        var (pc, tv) = await TvOfAsync(app, person.UserId);
        if (pcRemoved)
        {
            using var revoke = await app.PostAsync($"/api/v1/devices/agents/{pc.Id}/revoke");
            revoke.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        (await AccessAsync(app, person.UserId)).Should().BeEquivalentTo([.. personBefore, tv], "ownership adds to the current rule");
        (await AccessAsync(app, bystander.UserId)).Should().Equal(bystanderBefore);
        using var own = await app.GetAsync($"/api/v1/tv/state?tvId={tv}", person.Login.AccessToken);
        own.StatusCode.Should().Be(HttpStatusCode.OK);
        using var foreign = await app.GetAsync($"/api/v1/tv/state?tvId={tv}", bystander.Login.AccessToken);
        foreign.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task WhoeverPairedThePc_StillSeesItsTv_AfterLeavingEveryTv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await app.NewGuestAsync("Sogro", TvOnly, 133);
        var (_, tv) = await TvOfAsync(app, person.UserId);
        await using (var db = app.Db())
        {
            db.TvMemberOptOuts.Add(TvMemberOptOut.Create(person.UserId, DateTimeOffset.UtcNow));
            await db.SaveChangesAsync(Ct);
        }

        (await AccessAsync(app, person.UserId)).Should().Equal(tv);
    }

    [Fact]
    public async Task AStreamOpenedWithNoTv_EndsWithoutAnyEventOfTheFirstTv()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { WithoutTv = true });
        using var authenticator = await ConfirmedAsync(app);
        var guest = await app.NewGuestAsync("Alice", TvOnly, 134);
        using var response = await app.OpenEventsAsync(await app.StreamTicketAsync(guest.Login.AccessToken));
        using var reader = await ReadSnapshotAsync(response);
        await using (var db = app.Db())
        {
            // From here on the account sees no TV at all.
            db.TvMemberOptOuts.Add(TvMemberOptOut.Create(guest.UserId, DateTimeOffset.UtcNow));
            await db.SaveChangesAsync(Ct);
        }

        using var bind = await app.SendAsync(HttpMethod.Put, BindUrl, new { agentSlug = app.Agent.Slug });
        bind.StatusCode.Should().Be(HttpStatusCode.OK);

        // The clock did not move: it is the first TV that ends the stream, not the periodic check.
        (await reader.NextAsync()).Should().BeNull("the events of the first TV are only for the accounts that see it");
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task AStreamOfTheAdministrator_Ends_WhenItNoLongerResolvesToTheSameTv(bool openedWithNoTv)
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { WithoutTv = openedWithNoTv });
        using var response = await app.OpenEventsAsync(await app.StreamTicketAsync());
        using var reader = await ReadSnapshotAsync(response);

        // Straight in the database, as another instance would do it: nothing here is told.
        await using (var db = app.Db())
        {
            if (openedWithNoTv)
            {
                db.Tvs.Add(ConfiguredTv.CreateDefault("Sala", TvApp.AgentSlug, await AdministratorIdAsync(app), DateTimeOffset.UtcNow));
                await db.SaveChangesAsync(Ct);
            }
            else
            {
                await db.TvMembers.ExecuteDeleteAsync(Ct);
                await db.Tvs.ExecuteDeleteAsync(Ct);
            }
        }

        for (var elapsed = 0; elapsed < KeepAliveSeconds; elapsed += 5)
        {
            app.Time.Advance(TimeSpan.FromSeconds(5));
            await Task.Delay(25, Ct);
        }

        (await reader.NextAsync()).Should().BeNull();
    }

    [Fact]
    public async Task RenamingTheDefaultTv_WithThePcItAlreadyHas_NeedsTheAccountThatOwnsIt()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { WithoutTv = true });
        var person = await app.NewGuestAsync("Sogro", TvOnly, 135);
        var (pc, tv) = await TvOfAsync(app, person.UserId, isDefault: true);
        var administrator = await AdministratorIdAsync(app);
        await using var db = app.Db();
        var own = ConfiguredTv.Create("TV da Sala", TvApp.AgentSlug, false, administrator, DateTimeOffset.UtcNow);
        db.Tvs.Add(own);
        db.TvMembers.Add(TvMember.Create(own.Id, administrator, DateTimeOffset.UtcNow));
        await db.SaveChangesAsync(Ct);
        using var authenticator = await ConfirmedAsync(app);

        using var refused = await app.SendAsync(HttpMethod.Put, BindUrl, new { agentSlug = pc.Slug, name = "Outro nome" });
        refused.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await db.Tvs.AsNoTracking().Where(t => t.Id == tv).Select(t => t.Name).SingleAsync(Ct)).Should().Be("TV do Sogro");

        await ShareAsync(app, tv, administrator);
        using var renamed = await app.SendAsync(HttpMethod.Put, BindUrl, new { agentSlug = pc.Slug, name = "Outro nome" });
        renamed.StatusCode.Should().Be(HttpStatusCode.BadRequest, "being given the TV lets them use it, not rename it");
        (await db.Tvs.AsNoTracking().Where(t => t.Id == tv).Select(t => t.Name).SingleAsync(Ct)).Should().Be("TV do Sogro");
    }

    [Theory]
    [InlineData("POST")]
    [InlineData("PUT")]
    public async Task TheLayout_IsWrittenOnlyByTheAccountThatOwnsTheTv(string method)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await app.NewGuestAsync("Sogro", TvOnly, method == "POST" ? 136 : 137);
        var (_, foreign) = await TvOfAsync(app, person.UserId);
        await ShareAsync(app, foreign, await AdministratorIdAsync(app));
        var own = await OwnTvAsync(app);

        using var refused = await app.SendAsync(new HttpMethod(method), $"/api/v1/tv/layout?tvId={foreign}", Layout);
        refused.StatusCode.Should().Be(HttpStatusCode.NotFound);
        using var read = await app.GetAsync($"/api/v1/tv/layout?tvId={foreign}");
        read.StatusCode.Should().Be(HttpStatusCode.NoContent, "the TV is visible, and nothing was written on it");

        using var saved = await app.SendAsync(new HttpMethod(method), $"/api/v1/tv/layout?tvId={own}", Layout);
        saved.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task IphoneKeys_AreCreatedAndListed_OnlyForTvsTheAccountSees()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await app.NewGuestAsync("Sogro", TvOnly, 138);
        var bystander = await app.NewGuestAsync("Alice", TvOnly, 139);
        var (_, tv) = await TvOfAsync(app, person.UserId);
        await using (var db = app.Db())
        {
            db.SiriTokens.Add(SiriToken.Create(bystander.UserId, tv, "antiga", SiriSecrets.New().Hash, VolumeOnly, app.Time.GetUtcNow(), null));
            await db.SaveChangesAsync(Ct);
        }

        // The routes are the administrator's: the rule itself is asked here, for any account.
        async Task<(CreatedSiriToken? Created, CreateSiriTokenFailure? Failure)> CreateAsync(Guid userId)
        {
            await using var scope = app.Services.CreateAsyncScope();
            return await scope.ServiceProvider.GetRequiredService<SiriTokensHandler>().CreateAsync(
                new CreateSiriTokenRequest("iPhone", tv, VolumeOnly, null), new TvCommandOrigin(userId, new ClientInfo(null, null)), Ct);
        }

        async Task<IReadOnlyList<SiriTokenSummary>> ListAsync(Guid userId)
        {
            await using var scope = app.Services.CreateAsyncScope();
            return (await scope.ServiceProvider.GetRequiredService<SiriTokensHandler>().ListAsync(userId, Ct)).Items;
        }

        (await CreateAsync(bystander.UserId)).Failure.Should().Be(CreateSiriTokenFailure.TvNotFound);
        (await ListAsync(bystander.UserId)).Should().BeEmpty();

        (await CreateAsync(person.UserId)).Created.Should().NotBeNull();
        (await ListAsync(person.UserId)).Should().ContainSingle().Which.TvName.Should().Be("TV do Sogro");

        var administrator = await AdministratorIdAsync(app);
        (await CreateAsync(administrator)).Failure.Should().Be(CreateSiriTokenFailure.TvNotFound);
        await ShareAsync(app, tv, administrator);
        (await CreateAsync(administrator)).Created.Should().NotBeNull();
        (await ListAsync(administrator)).Should().ContainSingle();
    }

    [Fact]
    public async Task TheAdministrator_GetsNotFound_OnEveryRouteOfATvThatIsNotTheirsNorShared()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { ManualPowerOff = true });
        var person = await app.NewGuestAsync("Sogro", TvOnly, 140);
        var (pc, tv) = await TvOfAsync(app, person.UserId);
        var administrator = await AdministratorIdAsync(app);
        var (secret, hash) = SiriSecrets.New();
        var now = app.Time.GetUtcNow();
        await using var db = app.Db();
        db.SiriTokens.Add(SiriToken.Create(administrator, tv, "antiga", hash, VolumeOnly, now, null));
        var schedule = Schedule.Create(tv, pc.Slug, administrator, true, now.AddMinutes(1), "UTC", now);
        db.PowerSchedules.Add(schedule);
        await db.SaveChangesAsync(Ct);
        using var authenticator = await ConfirmedAsync(app);

        (string Method, string Url, object? Body)[] routes =
        [
            ("GET", $"state?tvId={tv}", null),
            ("POST", $"keys?tvId={tv}", new { key = "HOME" }),
            ("GET", $"layout?tvId={tv}", null),
            ("PUT", $"layout?tvId={tv}", Layout),
            ("POST", $"permission/request?tvId={tv}", null),
            ("GET", $"power/schedule?tvId={tv}", null),
            ("GET", $"tvs/{tv}/members", null),
            ("GET", $"tvs/{tv}/cleanup-reports", null),
            ("GET", $"tvs/{tv}/apps", null),
            ("GET", $"tvs/{tv}/focus-catalog", null),
            ("PATCH", $"tvs/{tv}", new { name = "Outro nome" }),
        ];
        foreach (var (method, url, body) in routes)
        {
            using var response = await app.SendAsync(new HttpMethod(method), "/api/v1/tv/" + url, body);
            response.StatusCode.Should().Be(HttpStatusCode.NotFound, $"{method} {url}");
        }

        using var stream = await app.OpenEventsAsync(await app.StreamTicketAsync(), $"?tvId={tv}");
        stream.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await AccessAsync(app, administrator)).Should().Equal(await OwnTvAsync(app));

        using var command = new HttpRequestMessage(HttpMethod.Post, SiriCommandEndpoint.Path);
        command.Headers.Add(SiriHeaders.Token, secret);
        command.Content = System.Net.Http.Json.JsonContent.Create(new { action = "volume_up" });
        using var key = await app.Client.SendAsync(command, Ct);
        key.StatusCode.Should().Be(HttpStatusCode.NotFound);

        app.Time.Advance(TimeSpan.FromMinutes(2));
        await using (var scope = app.Services.CreateAsyncScope())
        {
            await scope.ServiceProvider.GetRequiredService<IPowerOffQueue>().RunOnceAsync(Ct);
        }

        await db.Entry(schedule).ReloadAsync(Ct);
        schedule.Status.Should().Be(Schedule.Cancelled, "a schedule saved by the administrator role gives nothing extra");
        schedule.Reason.Should().Be("permission_removed");
    }

    [Fact]
    public async Task AnOpenStreamOfTheAdministrator_Ends_WhenTheyAreRemovedFromThatTv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await app.NewGuestAsync("Sogro", TvOnly, 141);
        var (_, tv) = await TvOfAsync(app, person.UserId);
        await ShareAsync(app, tv, await AdministratorIdAsync(app));
        using var response = await app.OpenEventsAsync(await app.StreamTicketAsync(), $"?tvId={tv}");
        using var reader = await ReadSnapshotAsync(response);

        await app.ExecuteSqlAsync($"DELETE FROM tv.tv_members WHERE tv_id = '{tv}'");
        for (var elapsed = 0; elapsed < KeepAliveSeconds; elapsed += 5)
        {
            app.Time.Advance(TimeSpan.FromSeconds(5));
            await Task.Delay(25, Ct);
        }

        (await reader.NextAsync()).Should().BeNull();
    }

    [Fact]
    public async Task TheOldConfiguration_DoesNotDescribeADefaultTv_ThatTheAdministratorDoesNotSee()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { WithoutTv = true });
        var person = await app.NewGuestAsync("Sogro", TvOnly, 142);
        var (pc, tv) = await TvOfAsync(app, person.UserId, isDefault: true);

        (await ReadAsync()).Should().NotContain(pc.Slug).And.NotContain("TV do Sogro").And.Contain(TvApp.AgentSlug, "their own PC is still listed");

        await ShareAsync(app, tv, await AdministratorIdAsync(app));
        (await ReadAsync()).Should().Contain(pc.Slug).And.Contain("TV do Sogro");

        async Task<string> ReadAsync()
        {
            using var response = await app.GetAsync("/api/v1/tv/config");
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            return await response.Content.ReadAsStringAsync(Ct);
        }
    }
}
