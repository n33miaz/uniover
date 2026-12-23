using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// "Conectar nova TV" only offers and only acts on the PCs the signed-in account paired. A PC that another person of the
/// same home paired is not listed, scanned or bound, even when its TV is shared with the account.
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
    public async Task Config_DoesNotListAnotherPersonsPc_EvenWhenThisAccountIsAMemberOfItsTv()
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

        (await ListedSlugsAsync(app)).Should().Equal(TvApp.AgentSlug);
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
        // refused before sending anything to a PC this account did not pair.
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

    [Fact]
    public async Task Update_ToAnotherPersonsPc_IsRefused_AndTheTvKeepsItsPc()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, BindAction);
        var person = await app.NewGuestAsync("Sogro", ["module:tv", "tv:control"], 85);
        var theirs = await PairForAnotherPersonAsync(app, "PC do Sogro", person.UserId);
        var mine = await app.PairAsync("Notebook");
        var tvId = await CreateTvAsync(app, mine.Slug);

        using var response = await app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { agentSlug = theirs.Slug });

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        await using var tv = app.Db();
        (await tv.Tvs.Where(t => t.Id == tvId).Select(t => t.AgentSlug).SingleAsync(Ct)).Should().Be(mine.Slug);
    }

    [Fact]
    public async Task Update_ToThisAccountsOwnPc_AndResendingAnUnchangedPc_StillWork_UntilThePcIsOfAnotherAccount()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, BindAction);
        var mine = await app.PairAsync("Notebook");
        var tvId = await CreateTvAsync(app, mine.Slug);
        var next = await app.PairAsync("Desktop");

        using var moved = await app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { agentSlug = next.Slug });
        moved.StatusCode.Should().Be(HttpStatusCode.OK);

        using var resent = await app.SendAsync(
            HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { agentSlug = next.Slug, name = "TV da Sala" });
        resent.StatusCode.Should().Be(HttpStatusCode.OK);

        // The PC now belongs to another person, and the TV with it: being given the TV is not enough to rename it.
        await using (var devices = DevicesApp.CreateContext(app.Database.OwnerConnection))
        {
            await devices.Agents.Where(a => a.Slug == next.Slug)
                .ExecuteUpdateAsync(set => set.SetProperty(a => a.PairedBy, Guid.NewGuid()), Ct);
        }

        await app.ShareWithOwnerAsync(next.Slug);

        using var renamed = await app.SendAsync(
            HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { agentSlug = next.Slug, name = "TV do Quarto" });
        renamed.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Create_WhenAnotherRequestTakesThePcFirst_AnswersInUse_AndKeepsOneTv()
    {
        var race = new Race();
        await using var app = await TvApp.StartAsync(postgres, Racing(race));
        using var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, BindAction);
        var mine = await app.PairAsync("Notebook");
        race.BeforeSaving = () => app.ExecuteSqlAsync(InsertTv(mine.Slug));

        using var response = await app.PostAsync("/api/v1/tv/tvs", new { agentSlug = mine.Slug, name = "TV da Sala" });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        await using var tv = app.Db();
        (await tv.Tvs.CountAsync(t => t.AgentSlug == mine.Slug, Ct)).Should().Be(1);
        (await tv.CommandAudit.CountAsync(a => a.AgentId == mine.Slug, Ct)).Should().Be(0, "nothing was added by this request");
    }

    [Fact]
    public async Task Move_WhenAnotherRequestTakesThePcFirst_AnswersInUse_AndKeepsTheTvWhereItWas()
    {
        var race = new Race();
        await using var app = await TvApp.StartAsync(postgres, Racing(race));
        using var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, BindAction);
        var mine = await app.PairAsync("Notebook");
        var free = await app.PairAsync("Desktop");
        await app.ExecuteSqlAsync($"DELETE FROM tv.tvs WHERE agent_slug IN ('{mine.Slug}', '{free.Slug}')");
        var id = await CreateTvAsync(app, mine.Slug);
        race.BeforeSaving = () => app.ExecuteSqlAsync(InsertTv(free.Slug));

        // The setting makes this request write its audit line, which is where the other request gets in.
        using var response = await app.SendAsync(
            HttpMethod.Patch, $"/api/v1/tv/tvs/{id}", new { agentSlug = free.Slug, allowBackgroundAppClosing = true }, "");

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        await using var tv = app.Db();
        (await tv.Tvs.Where(t => t.Id == id).Select(t => t.AgentSlug).SingleAsync(Ct)).Should().Be(mine.Slug);
    }

    private static async Task<Guid> CreateTvAsync(TvApp app, string agentSlug)
    {
        using var created = await app.PostAsync("/api/v1/tv/tvs", new { agentSlug, name = "TV da Sala" });
        created.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await TvApp.JsonAsync(created)).GetProperty("id").GetGuid();
    }

    private static string InsertTv(string agentSlug) =>
        "INSERT INTO tv.tvs (id, name, agent_slug, is_default, created_at, updated_at, updated_by) " +
        $"VALUES (gen_random_uuid(), 'TV', '{agentSlug}', false, now(), now(), gen_random_uuid())";

    /// <summary>What the other request does right before this one saves; runs once.</summary>
    private sealed class Race
    {
        public Func<Task>? BeforeSaving { get; set; }

        public async Task RunOnceAsync()
        {
            var action = BeforeSaving;
            BeforeSaving = null;
            if (action is not null)
            {
                await action();
            }
        }
    }

    private sealed class RacingAudit(TvDbContext db, Race race) : ITvCommandAudit
    {
        public async Task RecordAsync(CommandAuditEntry entry, CancellationToken cancellationToken)
        {
            await race.RunOnceAsync();
            db.CommandAudit.Add(entry);
            await db.SaveChangesAsync(cancellationToken);
        }
    }

    private static TvAppOptions Racing(Race race) => new()
    {
        ConfigureServices = services =>
        {
            services.RemoveAll<ITvCommandAudit>();
            services.AddSingleton(race);
            services.AddScoped<ITvCommandAudit, RacingAudit>();
        },
    };
}
