using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Ports;
using static UniOver.IntegrationTests.Tv.TvRouteOwnership;

namespace UniOver.IntegrationTests.Tv;

/// <summary>Each account keeps its own default TV; the installation-wide one is only where an account that never chose opens.</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvAccountDefaultTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Owner_DeletesItsOnlyTv_EvenWhenItIsTheInstallationDefault()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);

        using var deleted = await DeleteAsync(app, await HouseTvAsync(app));

        deleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await ListAsync(app)).Should().BeEmpty();
        await using var db = app.Db();
        (await db.Tvs.CountAsync(Ct)).Should().Be(0);
    }

    [Fact]
    public async Task ChoosingADefault_ChangesOnlyThatAccount()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var administrator = await AdministratorIdAsync(app);
        var house = await HouseTvAsync(app);
        var bedroom = await TvOfAsync(app, administrator, "Quarto");
        var guest = await app.NewHouseGuestAsync("Convidado", TvOnly, 101);
        await ShareAsync(app, bedroom, guest.UserId);

        using (var chosen = await ChooseAsync(app, bedroom, guest.Login.AccessToken))
        {
            chosen.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        (await OpensOnAsync(app, guest.UserId)).Should().Be(bedroom);
        (await OpensOnAsync(app, administrator)).Should().Be(house);
        AccountDefaultOf(await ListAsync(app, guest.Login.AccessToken)).Should().Be(bedroom);
        AccountDefaultOf(await ListAsync(app)).Should().Be(house);
        // The installation-wide flag keeps its meaning for everybody.
        InstallationDefaultOf(await ListAsync(app, guest.Login.AccessToken)).Should().Be(house);

        // Choosing again replaces the choice instead of adding one.
        using (var back = await ChooseAsync(app, house, guest.Login.AccessToken))
        {
            back.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        (await OpensOnAsync(app, guest.UserId)).Should().Be(house);
        (await ChoicesAsync(app)).Should().Equal((guest.UserId, house));
    }

    [Fact]
    public async Task AccountThatNeverChose_OpensOnTheSameTvAsBefore()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var administrator = await AdministratorIdAsync(app);
        var house = await HouseTvAsync(app);
        var second = await TvOfAsync(app, administrator, "Bancada");
        var first = await TvOfAsync(app, administrator, "Ateliê");
        var guest = await app.NewGuestAsync("Convidado", TvOnly, 102);
        await ShareAsync(app, second, guest.UserId);
        await ShareAsync(app, first, guest.UserId);

        // The installation-wide default when the account sees it, or else the first by name.
        (await OpensOnAsync(app, administrator)).Should().Be(house);
        (await OpensOnAsync(app, guest.UserId)).Should().Be(first);
        AccountDefaultOf(await ListAsync(app)).Should().Be(house);
        AccountDefaultOf(await ListAsync(app, guest.Login.AccessToken)).Should().Be(first);
    }

    [Fact]
    public async Task ChoiceOfATvTheAccountNoLongerSees_IsIgnored_AndErasedWithTheMembership()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        var house = await HouseTvAsync(app);
        var bedroom = await TvOfAsync(app, await AdministratorIdAsync(app), "Quarto");
        var guest = await app.NewHouseGuestAsync("Convidado", TvOnly, 103);
        await ShareAsync(app, bedroom, guest.UserId);
        using (var chosen = await ChooseAsync(app, bedroom, guest.Login.AccessToken))
        {
            chosen.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        // Access lost without going through the members: the row is still there and gives nothing.
        await app.ExecuteSqlAsync($"DELETE FROM tv.tv_members WHERE tv_id = '{bedroom}'");
        (await ChoicesAsync(app)).Should().Equal((guest.UserId, bedroom));
        (await OpensOnAsync(app, guest.UserId)).Should().Be(house);
        AccountDefaultOf(await ListAsync(app, guest.Login.AccessToken)).Should().Be(house);

        await ShareAsync(app, bedroom, guest.UserId);
        (await OpensOnAsync(app, guest.UserId)).Should().Be(bedroom);
        using var removed = await app.SendAsync(HttpMethod.Put, $"{TvsUrl}/{bedroom}/members", new { userIds = Array.Empty<Guid>() });
        removed.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ChoicesAsync(app)).Should().BeEmpty();
        (await OpensOnAsync(app, guest.UserId)).Should().Be(house);
    }

    [Fact]
    public async Task OwnerWhoLeavesTheMembersOfItsOwnTv_KeepsTheChoice()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        var administrator = await AdministratorIdAsync(app);
        var bedroom = await TvOfAsync(app, administrator, "Quarto");
        await ShareAsync(app, bedroom, administrator);
        using (var chosen = await ChooseAsync(app, bedroom))
        {
            chosen.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        using var removed = await app.SendAsync(HttpMethod.Put, $"{TvsUrl}/{bedroom}/members", new { userIds = Array.Empty<Guid>() });

        removed.StatusCode.Should().Be(HttpStatusCode.OK);
        (await OpensOnAsync(app, administrator)).Should().Be(bedroom);
    }

    [Fact]
    public async Task TvTheAccountDoesNotSee_AnswersAsNotFound()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await app.NewGuestAsync("Convidado", TvOnly, 104);

        foreach (var tv in new[] { await HouseTvAsync(app), Guid.NewGuid() })
        {
            using var refused = await ChooseAsync(app, tv, guest.Login.AccessToken);
            refused.StatusCode.Should().Be(HttpStatusCode.NotFound);
        }

        (await ChoicesAsync(app)).Should().BeEmpty();
    }

    [Fact]
    public async Task DeletingTheInstallationDefault_PassesItToTheOldestTvLeft()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        var administrator = await AdministratorIdAsync(app);
        var house = await HouseTvAsync(app);
        // By name the newer one comes first: only the age may decide.
        var newer = await TvOfAsync(app, administrator, "Ateliê");
        var older = await TvOfAsync(app, administrator, "Quarto");
        await app.ExecuteSqlAsync($"UPDATE tv.tvs SET created_at = created_at - interval '1 day' WHERE id = '{older}'");
        var guest = await app.NewHouseGuestAsync("Convidado", TvOnly, 105);
        await ShareAsync(app, newer, guest.UserId);
        using (var chosen = await ChooseAsync(app, house, guest.Login.AccessToken))
        {
            chosen.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        // Fills the value kept in memory, which has to follow the change.
        (await CachedDefaultAsync(app)).Should().Be(TvApp.AgentSlug);

        using var deleted = await DeleteAsync(app, house);

        deleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        InstallationDefaultOf(await ListAsync(app)).Should().Be(older);
        (await CachedDefaultAsync(app)).Should().Be((await ReadAsync(app, older))!.AgentSlug);
        (await OpensOnAsync(app, administrator)).Should().Be(older);
        (await ChoicesAsync(app)).Should().BeEmpty();
        (await OpensOnAsync(app, guest.UserId)).Should().Be(newer);
    }

    [Fact]
    public async Task DeletingAnotherTv_KeepsTheInstallationDefault()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        var house = await HouseTvAsync(app);
        var bedroom = await TvOfAsync(app, await AdministratorIdAsync(app), "Quarto");

        using var deleted = await DeleteAsync(app, bedroom);

        deleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        InstallationDefaultOf(await ListAsync(app)).Should().Be(house);
    }

    [Fact]
    public async Task WithNoTvLeft_ConfigAndPairingStillAnswer()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        using (var deleted = await DeleteAsync(app, await HouseTvAsync(app)))
        {
            deleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        foreach (var url in new[] { "/api/v1/tv/config", "/api/v1/tv/config/agent", TvsUrl })
        {
            using var read = await app.GetAsync(url);
            read.StatusCode.Should().Be(HttpStatusCode.OK, url);
        }

        // No TV to pair with: "not configured", never a failure.
        using (var pair = await app.PostAsync("/api/v1/tv/pair", new { }))
        {
            pair.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        }

        // A PC approved now brings the first TV, which becomes the installation-wide default again.
        var paired = await app.PairAsync("PC Novo", keepTv: true);
        var tv = (await ListAsync(app)).Should().ContainSingle().Subject;
        tv.GetProperty("agentSlug").GetString().Should().Be(paired.Slug);
        tv.GetProperty("isDefault").GetBoolean().Should().BeTrue();
        tv.GetProperty("isAccountDefault").GetBoolean().Should().BeTrue();
    }

    [Fact]
    public async Task WithNoTvLeft_TheConfigRouteCreatesTheDefaultAgain()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        using (var deleted = await DeleteAsync(app, await HouseTvAsync(app)))
        {
            deleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        using var bound = await app.SendAsync(HttpMethod.Put, "/api/v1/tv/config/agent", new { agentSlug = TvApp.AgentSlug });

        bound.StatusCode.Should().Be(HttpStatusCode.OK);
        InstallationDefaultOf(await ListAsync(app)).Should().Be(await HouseTvAsync(app));
    }

    [Fact]
    public async Task ChangingTheDefaultTv_WhileItIsBeingDeleted_StartsAgainFromWhatIsLeft()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        var house = await HouseTvAsync(app);
        // Holds the removal for 2 s with the row locked: the change reads the TV, and its save finds it gone.
        await app.ExecuteSqlAsync("""
            CREATE FUNCTION tv.hold_statement() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN PERFORM pg_sleep(2); RETURN NULL; END $$;
            CREATE TRIGGER hold_statement BEFORE DELETE ON tv.tvs FOR EACH STATEMENT EXECUTE FUNCTION tv.hold_statement();
            """);

        var removal = DeleteAsync(app, house);
        await Task.Delay(TimeSpan.FromMilliseconds(700), Ct);
        using var bound = await app.SendAsync(
            HttpMethod.Put, "/api/v1/tv/config/agent", new { agentSlug = TvApp.AgentSlug, name = "Sala" });
        using var deleted = await removal;

        deleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        bound.StatusCode.Should().Be(HttpStatusCode.OK);
        var tv = (await ListAsync(app)).Should().ContainSingle().Subject;
        tv.GetProperty("id").GetGuid().Should().NotBe(house);
        tv.GetProperty("name").GetString().Should().Be("Sala");
        tv.GetProperty("isDefault").GetBoolean().Should().BeTrue();
    }

    [Fact]
    public async Task MessageOfThePcOfADeletedDefault_StoresNothing_EvenWithTheOldDefaultInMemory()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        await using var connection = await app.ConnectAndWaitAsync();
        using (var deleted = await DeleteAsync(app, await HouseTvAsync(app)))
        {
            deleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        // What another instance still remembers for some seconds.
        app.Services.GetRequiredService<ITvAgentResolver>().Set(new TvAgentBinding(TvApp.AgentSlug, "TV", TvAgentSource.Saved));

        await connection.SendTextAsync(connection.Envelope("tv.apps.v1", TvApp.AppsBody(("com.exemplo.um", "Um"))));

        await TvApp.WaitUntilAsync(
            async () => app.Logs.Lines.Any(line => line.Contains("descartada sem gravar", StringComparison.Ordinal)) || await ShortcutsAsync(app) > 0,
            "message dropped or stored");
        (await ShortcutsAsync(app)).Should().Be(0);
    }

    [Fact]
    public async Task DeletedTv_DoesNotComeBackFromTheOldEnvironmentVariable()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { LegacyAgentSlug = TvApp.AgentSlug });
        using var authenticator = await ConfirmedOwnerAsync(app);
        using (var deleted = await DeleteAsync(app, await HouseTvAsync(app)))
        {
            deleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        await app.RunLegacyImportAsync();

        (await ListAsync(app)).Should().BeEmpty();
    }

    // ---- helpers ----

    private static async Task<VirtualAuthenticator> ConfirmedOwnerAsync(TvApp app)
    {
        var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, PasskeyAction);
        return authenticator;
    }

    private static Task<HttpResponseMessage> DeleteAsync(TvApp app, Guid tvId) =>
        app.SendAsync(HttpMethod.Delete, $"{TvsUrl}/{tvId}");

    private static Task<HttpResponseMessage> ChooseAsync(TvApp app, Guid tvId, string? bearer = "") =>
        app.SendAsync(HttpMethod.Put, $"{TvsUrl}/{tvId}/default", bearer: bearer);

    private static async Task<List<JsonElement>> ListAsync(TvApp app, string? bearer = "")
    {
        using var response = await app.GetAsync(TvsUrl, bearer);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return [.. (await TvApp.JsonAsync(response)).GetProperty("items").EnumerateArray()];
    }

    private static Guid AccountDefaultOf(List<JsonElement> tvs) => OnlyOneWith(tvs, "isAccountDefault");

    private static Guid InstallationDefaultOf(List<JsonElement> tvs) => OnlyOneWith(tvs, "isDefault");

    private static Guid OnlyOneWith(List<JsonElement> tvs, string flag) =>
        tvs.Where(tv => tv.GetProperty(flag).GetBoolean()).Should().ContainSingle(flag).Subject.GetProperty("id").GetGuid();

    /// <summary>The TV of a request without <c>tvId</c>, by the same rule every route goes through.</summary>
    private static async Task<Guid?> OpensOnAsync(TvApp app, Guid userId)
    {
        await using var scope = app.Services.CreateAsyncScope();
        return (await scope.ServiceProvider.GetRequiredService<TvSelectionService>().ResolveAsync(userId, null, Ct))?.Id;
    }

    private static async Task<int> ShortcutsAsync(TvApp app)
    {
        await using var db = app.Db();
        return await db.Shortcuts.CountAsync(Ct);
    }

    private static async Task<string?> CachedDefaultAsync(TvApp app) =>
        (await app.Services.GetRequiredService<ITvAgentResolver>().ResolveAsync(Ct)).AgentSlug;

    private static async Task<List<(Guid UserId, Guid TvId)>> ChoicesAsync(TvApp app)
    {
        await using var db = app.Db();
        var rows = await db.TvAccountDefaults.AsNoTracking().ToListAsync(Ct);
        return [.. rows.Select(row => (row.UserId, row.TvId))];
    }
}
