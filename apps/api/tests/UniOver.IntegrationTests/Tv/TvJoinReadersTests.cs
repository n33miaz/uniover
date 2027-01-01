using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Features.Siri;
using UniOver.SharedKernel.Usage;
using static UniOver.IntegrationTests.Tv.TvJoinedTests;
using static UniOver.IntegrationTests.Tv.TvJoinOldAppTests;

namespace UniOver.IntegrationTests.Tv;

/// <summary>Who reads the TVs after a join, while the record of the phone is kept for an old app of the owner (ADR 0061).</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvJoinReadersTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task AMember_DoesNotReachTheKeptRecord_ByItsId_ByAnOldList_NorByTheSelection()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app, OldApp);
        var member = await SharedWithAsync(app, from);
        await OpenOnAsync(app, member, from);
        await JoinAsync(app, owner, from, into);

        await ShouldPointToAsync(app, member, from, into);
        foreach (var listing in new[] { Follows, OldApp })
        {
            (await IdsAsync(app, member, listing)).Should().Equal(into);
            (await OpensOnAsync(app, member, listing)).Should().Be(into);
        }

        foreach (var (method, url, body) in new (HttpMethod, string, object?)[]
        {
            (HttpMethod.Put, $"{TvsUrl}/{from}/default", null),
            (HttpMethod.Patch, $"{TvsUrl}/{from}", new { name = "Outro" }),
            (HttpMethod.Delete, $"{TvsUrl}/{from}", null),
        })
        {
            using var response = await app.SendAsync(method, url, body, member.Login.AccessToken);
            response.StatusCode.Should().Be(HttpStatusCode.NotFound, $"{method} {url}");
        }

        await using var scope = app.Services.CreateAsyncScope();
        var selection = scope.ServiceProvider.GetRequiredService<TvSelectionService>();
        (await selection.ResolveAsync(member.UserId, from, Ct)).Should().BeNull();
        (await selection.ResolveAsync(member.UserId, null, Ct))!.Id.Should().Be(into);
        (await selection.ListVisibleAsync(member.UserId, Ct)).Select(t => t.Id).Should().Equal(into);
    }

    /// <summary>A request with the id of a TV does not say which app sent it. What the new app does with the old id stays in the old record.</summary>
    [Fact]
    public async Task AnAppThatFollows_AskingForTheOldId_GetsTheKeptRecord_AndEndsOnTheJoinedOneAtItsNextList()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app, OldApp);
        await JoinAsync(app, owner, from, into);

        using (var state = await app.GetAsync($"/api/v1/tv/state?tvId={from}", owner.Login.AccessToken))
        {
            state.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await OpenOnAsync(app, owner, from);
        using (var renamed = await PatchAsync(app, owner, from, new { name = "Sala Nova" }))
        {
            renamed.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        (await IdsAsync(app, owner)).Should().Equal(into);
        (await JoinedAsync(app, owner)).Should().Equal((from, into));
        (await OpensOnAsync(app, owner, Follows)).Should().Be(into);
        (await TvRouteOwnership.ReadAsync(app, into))!.Name.Should().Be("TV do PC");

        await PassAsync(app, "15 days");
        await ShouldPointToAsync(app, owner, from, into);
    }

    [Fact]
    public async Task ALinkOfTheRecordOfThePhone_OpenedAfterTheJoin_GivesTheJoinedTv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app, OldApp);
        string secret;
        using (var created = await app.PostAsync($"{TvsUrl}/{from}/share-links", bearer: owner.Login.AccessToken))
        {
            created.StatusCode.Should().Be(HttpStatusCode.OK);
            secret = (await TvApp.JsonAsync(created)).GetProperty("secret").GetString()!;
        }

        await JoinAsync(app, owner, from, into);
        var invited = await app.NewGuestAsync("Primo", Person, 231);

        using var accepted = await app.PostAsync("/api/v1/tv/share-links/accept", new { secret }, invited.Login.AccessToken);

        accepted.StatusCode.Should().Be(HttpStatusCode.OK);
        (await TvApp.JsonAsync(accepted)).GetProperty("tvId").GetGuid().Should().Be(into);
        (await IdsAsync(app, invited)).Should().Equal(into);
        (await IdsAsync(app, invited, OldApp)).Should().Equal(into);
        await ShouldPointToAsync(app, invited, from, into);
    }

    [Fact]
    public async Task AKeyOfTheRecordOfThePhone_StaysInTheListOfKeys_UnderTheTvThatStayed()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app, OldApp);
        await using (var db = app.Db())
        {
            db.SiriTokens.Add(SiriToken.Create(owner.UserId, from, "Chave", new byte[32], ["power"], app.Time.GetUtcNow(), null));
            await db.SaveChangesAsync(Ct);
        }

        await JoinAsync(app, owner, from, into);

        await using var scope = app.Services.CreateAsyncScope();
        var keys = await scope.ServiceProvider.GetRequiredService<SiriTokensHandler>().ListAsync(owner.UserId, Ct);
        keys.Items.Select(k => (k.Name, k.TvId, k.TvName)).Should().Equal(
            [("Chave", into, "TV do PC")], "a key that is still active has to be seen to be revoked");
    }

    [Fact]
    public async Task TheTimeOfUse_NamesTheTvOnce()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app, OldApp);
        var now = app.Time.GetUtcNow();
        await using (var db = app.Db())
        {
            db.CommandAudit.AddRange(new[] { from, into }.Select((tv, i) => CommandAuditEntry.Create(
                owner.UserId, null, TvCommandNames.Key, "HOME", ok: true, errorCode: null, latencyMs: 20, new ClientInfo(null, null),
                now.AddMinutes(-10 * (i + 1)), tv)));
            await db.SaveChangesAsync(Ct);
        }

        await JoinAsync(app, owner, from, into);

        await using var scope = app.Services.CreateAsyncScope();
        var source = scope.ServiceProvider.GetServices<IUsageTimeSource>().Single(s => s.ModulePermission == "module:tv");
        (await source.ReadAsync(owner.UserId, now.AddHours(-1), now.AddMinutes(1), things: null, Ct)).Select(s => s.DeviceName)
            .Should().Equal("TV do PC", "TV do PC");
    }

    [Fact]
    public async Task TheKeptRecord_TakesNoPlaceInTheLimit_AndTheSameTvIsNotRegisteredAgain()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app, OldApp);
        var limit = app.Services.GetRequiredService<IOptions<TvModuleOptions>>().Value.MaxTvsWithoutPcPerAccount;
        await using (var db = app.Db())
        {
            db.Tvs.AddRange(Enumerable.Range(1, limit - 1).Select(i => ConfiguredTv.CreateWithoutPc(
                $"TV {i}", "android", i.ToString("x64", System.Globalization.CultureInfo.InvariantCulture), owner.UserId,
                app.Time.GetUtcNow(), phonesFollow: true)));
            await db.SaveChangesAsync(Ct);
        }

        using (var full = await RegisterAsync('b'))
        {
            full.StatusCode.Should().Be(HttpStatusCode.Conflict);
            (await TvApp.JsonAsync(full)).GetProperty("type").GetString().Should().EndWith("tv-too-many");
        }

        await JoinAsync(app, owner, from, into);

        using (var same = await RegisterAsync('a'))
        {
            same.StatusCode.Should().Be(HttpStatusCode.Conflict);
            (await TvApp.JsonAsync(same)).GetProperty("tvId").GetGuid().Should().Be(into);
        }

        using var other = await RegisterAsync('b');
        other.StatusCode.Should().Be(HttpStatusCode.OK);

        Task<HttpResponseMessage> RegisterAsync(char hash) => app.PostAsync(
            TvsUrl + Follows, new { name = "Outra", family = "android", deviceHash = new string(hash, 64) }, owner.Login.AccessToken);
    }
}
