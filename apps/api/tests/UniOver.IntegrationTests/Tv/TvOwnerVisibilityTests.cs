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
using UniOver.Modules.Tv.Features.Siri;
using UniOver.Modules.Tv.Ports;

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
    public async Task RenamingTheDefaultTv_WithThePcItAlreadyHas_NeedsAnAccountThatSeesIt()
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
        renamed.StatusCode.Should().Be(HttpStatusCode.OK);
        (await db.Tvs.AsNoTracking().Where(t => t.Id == tv).Select(t => t.Name).SingleAsync(Ct)).Should().Be("Outro nome");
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

        // The routes are the administrator's, who sees every TV for now: the rule itself is asked here.
        async Task<(CreatedSiriToken? Created, CreateSiriTokenFailure? Failure)> CreateAsync(Guid userId, bool isOwner)
        {
            await using var scope = app.Services.CreateAsyncScope();
            return await scope.ServiceProvider.GetRequiredService<SiriTokensHandler>().CreateAsync(
                new CreateSiriTokenRequest("iPhone", tv, VolumeOnly, null), new TvCommandOrigin(userId, new ClientInfo(null, null)), isOwner, Ct);
        }

        async Task<IReadOnlyList<SiriTokenSummary>> ListAsync(Guid userId, bool isOwner)
        {
            await using var scope = app.Services.CreateAsyncScope();
            return (await scope.ServiceProvider.GetRequiredService<SiriTokensHandler>().ListAsync(userId, isOwner, Ct)).Items;
        }

        (await CreateAsync(bystander.UserId, isOwner: false)).Failure.Should().Be(CreateSiriTokenFailure.TvNotFound);
        (await ListAsync(bystander.UserId, isOwner: false)).Should().BeEmpty();

        (await CreateAsync(person.UserId, isOwner: false)).Created.Should().NotBeNull();
        (await ListAsync(person.UserId, isOwner: false)).Should().ContainSingle().Which.TvName.Should().Be("TV do Sogro");

        var administrator = await AdministratorIdAsync(app);
        (await CreateAsync(administrator, isOwner: true)).Created.Should().NotBeNull();
        (await ListAsync(administrator, isOwner: true)).Should().ContainSingle();
    }
}
