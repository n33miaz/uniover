using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Persistence;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;
using static UniOver.IntegrationTests.Tv.TvJoinedTests;

namespace UniOver.IntegrationTests.Tv;

/// <summary>The owner joins two records of a TV: which name stays, and what an old app of the owner keeps (ADR 0061).</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvJoinOldAppTests(PostgresFixture postgres)
{
    internal const string OldApp = "";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData("phone", "Sala")]
    [InlineData("pc", "TV do PC")]
    [InlineData(null, "TV do PC")]
    public async Task TheNameTheOwnerChose_Stays_AndWithoutAChoiceTheOneOfThePc(string? choice, string expected)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app);
        object body = choice is null ? new { sameAs = into } : new { sameAs = into, nameFrom = choice == "phone" ? from : into };

        using var response = await PatchAsync(app, owner, from, body);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await TvApp.JsonAsync(response)).GetProperty("name").GetString().Should().Be(expected);
        (await TvRouteOwnership.ReadAsync(app, into))!.Name.Should().Be(expected);
    }

    [Fact]
    public async Task ANameOfAnotherTv_OrWithoutAJoin_IsRefused_AndNothingChanges()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app);

        foreach (var body in new object[] { new { sameAs = into, nameFrom = Guid.NewGuid() }, new { name = "Outro", nameFrom = from } })
        {
            using var response = await PatchAsync(app, owner, from, body);
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        }

        (await IdsAsync(app, owner)).Should().BeEquivalentTo([from, into]);
    }

    [Theory]
    [InlineData(OldApp, Follows)]
    [InlineData(Follows, OldApp)]
    public async Task WithAnOldPhoneOfTheOwner_ItJoins_TheOldAppKeepsItsTv_AndTheNewOneSeesOne(string registering, string listing)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app, registering);
        await IdsAsync(app, owner, listing);
        await OpenOnAsync(app, owner, from);

        await JoinAsync(app, owner, from, into);

        (await IdsAsync(app, owner)).Should().Equal(into);
        (await JoinedAsync(app, owner)).Should().Equal((from, into));
        (await OpensOnAsync(app, owner, Follows)).Should().Be(into);
        var old = (await ListAsync(app, owner, OldApp)).GetProperty("items").EnumerateArray().Single(t => t.GetProperty("id").GetGuid() == from);
        (old.GetProperty("name").GetString(), old.GetProperty("appOnly").GetBoolean(), old.GetProperty("isOwner").GetBoolean())
            .Should().Be(("Sala", true, true));
        (await OpensOnAsync(app, owner, OldApp)).Should().Be(from, "the old app opens on the TV it had");
        foreach (var url in new[] { $"/api/v1/tv/state?tvId={from}", $"{TvsUrl}/{from}/members" })
        {
            using var served = await app.GetAsync(url, owner.Login.AccessToken);
            served.StatusCode.Should().Be(HttpStatusCode.OK, url);
        }

        using var renamed = await PatchAsync(app, owner, from, new { name = "Sala Nova" });
        renamed.StatusCode.Should().Be(HttpStatusCode.OK);
        (await TvRouteOwnership.ReadAsync(app, into))!.Name.Should().Be("TV do PC");
    }

    [Fact]
    public async Task TheRecordKeptForTheOldApp_TakesNoPcNoPersonAndNoSecondJoin()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app, OldApp);
        var free = await TvRouteOwnership.PcOfAsync(app, owner.UserId, "PC Livre");
        await JoinAsync(app, owner, from, into);

        foreach (var (method, url, body) in new (HttpMethod, string, object)[]
        {
            (HttpMethod.Patch, $"{TvsUrl}/{from}", new { agentSlug = free.Slug }),
            (HttpMethod.Patch, $"{TvsUrl}/{from}", new { sameAs = into }),
            (HttpMethod.Post, $"{TvsUrl}/{from}/share-links", new { }),
            (HttpMethod.Put, $"{TvsUrl}/{from}/members", new { userIds = Array.Empty<Guid>() }),
        })
        {
            using var response = await app.SendAsync(method, url, body, owner.Login.AccessToken);
            response.StatusCode.Should().Be(HttpStatusCode.NotFound, url);
        }

        using (var delete = await app.SendAsync(HttpMethod.Delete, $"{TvsUrl}/{into}", bearer: owner.Login.AccessToken))
        {
            delete.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        (await IdsAsync(app, owner, OldApp)).Should().BeEmpty("the owner deleted the TV, and both records are it");
    }

    [Fact]
    public async Task ThePersonWithTheShare_KeepsExactlyTheAccess_WhenTheOldPhoneIsOfTheOwner()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app, OldApp);
        var member = await SharedWithAsync(app, from);
        await IdsAsync(app, member);

        await JoinAsync(app, owner, from, into);

        (await IdsAsync(app, member)).Should().Equal(into);
        (await IdsAsync(app, member, OldApp)).Should().Equal(into);
        await ShouldPointToAsync(app, member, from, into);
        using var manage = await PatchAsync(app, member, into, new { name = "Outro" });
        manage.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Joining_ErasesNothing()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app, OldApp);
        var now = app.Time.GetUtcNow();
        await using (var db = app.Db())
        {
            db.Shortcuts.AddRange(
                Shortcut.Create(from, "com.exemplo.a", "A", 1, now), Shortcut.Create(from, "com.exemplo.b", "B", 2, now),
                Shortcut.Create(into, "com.exemplo.a", "A", 1, now));
            db.SiriTokens.Add(SiriToken.Create(owner.UserId, from, "Chave", new byte[32], ["power"], now, null));
            await db.SaveChangesAsync(Ct);
        }

        await app.ExecuteSqlAsync($"INSERT INTO tv.tv_layouts (tv_id, document, updated_at) VALUES ('{from}', '{{}}', now()), ('{into}', '{{}}', now())");
        var before = await RowsAsync(app);

        await JoinAsync(app, owner, from, into);

        (await RowsAsync(app)).Should().Contain(before);
        await using var after = app.Db();
        (await after.Shortcuts.Where(s => s.TvId == into).OrderBy(s => s.Position).Select(s => s.Package).ToListAsync(Ct))
            .Should().Equal("com.exemplo.a", "com.exemplo.b");
    }

    [Fact]
    public async Task TwoJoinsAtTheSameTime_LeaveOne()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app, OldApp);
        var other = await TvRouteOwnership.TvOfAsync(app, owner.UserId, "TV do Quarto");

        var answers = await Task.WhenAll(new[] { into, other }.Select(async tv =>
        {
            using var response = await PatchAsync(app, owner, from, new { sameAs = tv });
            return response.StatusCode;
        }));

        answers.Should().BeEquivalentTo([HttpStatusCode.OK, HttpStatusCode.NotFound]);
        await using var db = app.Db();
        (await db.TvJoins.CountAsync(Ct)).Should().Be(1);
        (await IdsAsync(app, owner)).Should().BeEquivalentTo([into, other]);
    }

    [Fact]
    public async Task TheRecordOfThePhone_IsErasedOnlyAfterTheDays_AndAfterTheTvAnsweredACommand()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, from, into) = await TwoRecordsAsync(app, OldApp);
        await OpenOnAsync(app, owner, from);
        await JoinAsync(app, owner, from, into);

        await PassAsync(app, "15 days");
        await PurgeAsync(app);
        (await TvRouteOwnership.ReadAsync(app, from)).Should().NotBeNull("the TV did not answer yet");
        await ShouldPointToAsync(app, owner, from, into);

        await AnswerAsync(app, owner, into, ok: false);
        await PurgeAsync(app);
        (await TvRouteOwnership.ReadAsync(app, from)).Should().NotBeNull("a command that failed is no answer");

        await AnswerAsync(app, owner, into, ok: true);
        await IdsAsync(app, owner, OldApp);
        await PurgeAsync(app);
        (await TvRouteOwnership.ReadAsync(app, from)).Should().NotBeNull("the old app came back");

        await PassAsync(app, "15 days");
        await PurgeAsync(app);
        (await TvRouteOwnership.ReadAsync(app, from)).Should().BeNull();
        (await JoinedAsync(app, owner)).Should().Equal((from, into));
        (await OpensOnAsync(app, owner, Follows)).Should().Be(into);
        await ShouldPointToAsync(app, owner, from, into);
    }

    internal static Task<HttpResponseMessage> PatchAsync(TvApp app, GuestSession person, Guid tv, object body) =>
        app.SendAsync(HttpMethod.Patch, $"{TvsUrl}/{tv}", body, person.Login.AccessToken);

    internal static async Task OpenOnAsync(TvApp app, GuestSession person, Guid tv)
    {
        using var response = await app.SendAsync(HttpMethod.Put, $"{TvsUrl}/{tv}/default", bearer: person.Login.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    internal static async Task<Guid> OpensOnAsync(TvApp app, GuestSession person, string listing) =>
        (await ListAsync(app, person, listing)).GetProperty("items").EnumerateArray()
            .Single(t => t.GetProperty("isAccountDefault").GetBoolean()).GetProperty("id").GetGuid();

    internal static async Task AnswerAsync(TvApp app, GuestSession person, Guid tv, bool ok)
    {
        await using var db = app.Db();
        var slug = await db.Tvs.Where(t => t.Id == tv).Select(t => t.AgentSlug).SingleAsync(Ct);
        db.CommandAudit.Add(CommandAuditEntry.Create(
            person.UserId, slug, TvCommandNames.Key, "HOME", ok, ok ? null : "timeout", 20, new ClientInfo(null, null),
            app.Time.GetUtcNow().AddSeconds(1), tv));
        await db.SaveChangesAsync(Ct);
    }

    internal static async Task PurgeAsync(TvApp app) =>
        // Only the module of the TV has its tables here, so the jobs of the others fail.
        (await app.Services.GetRequiredService<AuditPurgeService>().RunOnceAsync(Ct))
            .Should().ContainSingle(r => r.Name == "tv_joined").Which.Succeeded.Should().BeTrue();

    /// <summary>The ids of the rows that hold something of a TV.</summary>
    private static async Task<List<string>> RowsAsync(TvApp app)
    {
        await using var db = app.Db();
        return [
            .. (await db.Tvs.Select(t => t.Id).ToListAsync(Ct)).Select(id => $"tv {id}"),
            .. (await db.Shortcuts.Select(s => s.Id).ToListAsync(Ct)).Select(id => $"shortcut {id}"),
            .. (await db.SiriTokens.Select(t => t.Id).ToListAsync(Ct)).Select(id => $"key {id}"),
            .. (await db.TvLayouts.Select(l => l.TvId).ToListAsync(Ct)).Select(id => $"layout {id}"),
        ];
    }
}
