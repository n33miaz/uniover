using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// "Conectar nova TV" only offers and only acts on the PCs the signed-in account is linked to: the PCs it paired, or the
/// PC of a TV it is a member of. A PC that another person of the same home paired is not listed, scanned or bound.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvAddPcScopeTests(PostgresFixture postgres)
{
    private const string ConfigUrl = "/api/v1/tv/config";
    private const string BindAction = "tv.bind-agent";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>A PC paired through the app and then handed to another person of the home, as their own pairing leaves it.</summary>
    private static async Task<PairedAgent> PairForAnotherPersonAsync(TvApp app, string name, Guid personId)
    {
        var paired = await app.PairAsync(name);
        await using var devices = DevicesApp.CreateContext(app.Database.OwnerConnection);
        await devices.Agents.Where(a => a.Slug == paired.Slug)
            .ExecuteUpdateAsync(set => set.SetProperty(a => a.PairedBy, personId), Ct);
        return paired;
    }

    private static async Task<List<string?>> ListedSlugsAsync(TvApp app)
    {
        using var response = await app.GetAsync(ConfigUrl);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var config = await TvApp.JsonAsync(response);
        return [.. config.GetProperty("agents").EnumerateArray().Select(a => a.GetProperty("slug").GetString())];
    }

    [Fact]
    public async Task Config_DoesNotListAPcThatAnotherPersonOfTheHomePaired()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await app.NewGuestAsync("Sogro", ["module:tv", "tv:control"], 81);
        var theirs = await PairForAnotherPersonAsync(app, "PC do Sogro", person.UserId);
        var mine = await app.PairAsync("Notebook");

        var listed = await ListedSlugsAsync(app);

        listed.Should().Equal(TvApp.AgentSlug, mine.Slug);
        listed.Should().NotContain(theirs.Slug);
    }

    [Fact]
    public async Task Config_ListsAnotherPersonsPc_WhenThisAccountIsAMemberOfItsTv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await app.NewGuestAsync("Sogro", ["module:tv", "tv:control"], 82);
        var theirs = await PairForAnotherPersonAsync(app, "PC do Sogro", person.UserId);
        Guid ownerId;
        await using (var devices = DevicesApp.CreateContext(app.Database.OwnerConnection))
        {
            ownerId = await devices.Agents.Where(a => a.Slug == TvApp.AgentSlug).Select(a => a.PairedBy).SingleAsync(Ct);
        }

        await using (var tv = app.Db())
        {
            var now = DateTimeOffset.UtcNow;
            var row = ConfiguredTv.Create("TV do Sogro", theirs.Slug, isDefault: false, person.UserId, now);
            tv.Tvs.Add(row);
            tv.TvMembers.Add(TvMember.Create(row.Id, ownerId, now));
            await tv.SaveChangesAsync(Ct);
        }

        (await ListedSlugsAsync(app)).Should().Equal(TvApp.AgentSlug, theirs.Slug);
    }

    [Fact]
    public async Task Nearby_ForAnotherPersonsPc_IsNotFound_AndNothingReachesTheAgent()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await app.NewGuestAsync("Sogro", ["module:tv", "tv:control"], 83);
        var theirs = await PairForAnotherPersonAsync(app, "PC do Sogro", person.UserId);
        await using var agent = await app.ConnectAsync(theirs);
        await agent.SendHelloAsync("2.0.0", "tv.remote", "tv.kind.samsung", "tv.discovery.v1");

        using var response = await app.GetAsync($"/api/v1/tv/tvs/nearby?agent={theirs.Slug}");

        // A scan sent to the PC would wait for its answer and come back 200 ("failed" or "offline"): 404 means the API
        // refused before sending anything to a PC this account is not linked to.
        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Create_OnAnotherPersonsPc_IsRefused_AndNoTvIsSaved()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, BindAction);
        var person = await app.NewGuestAsync("Sogro", ["module:tv", "tv:control"], 84);
        var theirs = await PairForAnotherPersonAsync(app, "PC do Sogro", person.UserId);

        using var response = await app.PostAsync("/api/v1/tv/tvs", new { agentSlug = theirs.Slug, name = "TV do Sogro" });

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        await using var tv = app.Db();
        (await tv.Tvs.AnyAsync(t => t.AgentSlug == theirs.Slug, Ct)).Should().BeFalse();
    }

    [Fact]
    public async Task Create_OnThisAccountsOwnPc_StillWorks()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, BindAction);
        var mine = await app.PairAsync("Notebook");

        using var response = await app.PostAsync("/api/v1/tv/tvs", new { agentSlug = mine.Slug, name = "TV da Sala" });

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        JsonElement body = await TvApp.JsonAsync(response);
        body.GetProperty("agentSlug").GetString().Should().Be(mine.Slug);
    }
}
