using System.Net;
using System.Net.Http.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// The default TV belongs to somebody, and no account sees it for being new, old or for having the TV module: only who owns it or
/// was given it. To the others it answers 404, like a TV that does not exist.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvDefaultForNewAccountsTests(PostgresFixture postgres)
{
    private const string OldEmail = "antiga@uniover.test";

    private static readonly Guid OldId = Guid.Parse("0192f1e4-0000-7000-8000-0000000000b7");

    private static readonly string OldPassword = "antiga-" + Guid.NewGuid().ToString("N");

    private static readonly string[] OnlyTraining = ["module:training"];

    private static readonly string[] TrainingAndTv = ["module:training", "module:tv", "tv:control"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<Guid> DefaultTvIdAsync(TvApp app)
    {
        await using var db = app.Db();
        return await db.Tvs.AsNoTracking().Where(t => t.IsDefault).Select(t => t.Id).SingleAsync(Ct);
    }

    private static async Task<List<Guid>> VisibleTvsAsync(TvApp app, string bearer)
    {
        using var response = await app.GetAsync("/api/v1/tv/tvs", bearer: bearer);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return [.. (await TvApp.JsonAsync(response)).GetProperty("items").EnumerateArray().Select(item => item.GetProperty("id").GetGuid())];
    }

    /// <summary>A rota chegou à TV: nem recusa de permissão nem o 404 de uma TV que a conta não vê.</summary>
    private static bool ReachedTheTv(HttpStatusCode status) => TvPermissionMap.Reached(status) && status != HttpStatusCode.NotFound;

    private static async Task<bool> PredatesModuleInvitesAsync(TvApp app, Guid userId)
    {
        await using var db = app.Identity();
        return await db.Users.Where(u => u.Id == userId).Select(u => u.PredatesModuleInvites).SingleAsync(Ct);
    }

    [Fact]
    public async Task ANewAccountWithTheTvModule_SeesNoTv_UntilSomebodySharesOne()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var defaultTvId = await DefaultTvIdAsync(app);

        var guest = await app.NewGuestAsync("Nova", null, 71);

        // EF has to write the real false: with the default of the column (true), every new account would count as an old one.
        (await PredatesModuleInvitesAsync(app, guest.UserId)).Should().BeFalse();

        (await VisibleTvsAsync(app, guest.Login.AccessToken)).Should().BeEmpty();
        foreach (var url in new[] { "/api/v1/tv/state", $"/api/v1/tv/state?tvId={defaultTvId}", "/api/v1/tv/shortcuts" })
        {
            using var hidden = await app.GetAsync(url, bearer: guest.Login.AccessToken);
            hidden.StatusCode.Should().Be(HttpStatusCode.NotFound, url);
        }

        await app.ShareDefaultTvAsync(guest.UserId);
        (await VisibleTvsAsync(app, guest.Login.AccessToken)).Should().Equal(defaultTvId);
    }

    [Fact]
    public async Task RemovingTheTvModule_TakesTheDefaultTvAway_RightAway()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var defaultTvId = await DefaultTvIdAsync(app);
        var guest = await app.NewHouseGuestAsync("Perde a TV", TrainingAndTv, 77);
        (await VisibleTvsAsync(app, guest.Login.AccessToken)).Should().Equal(defaultTvId);

        await SetPermissionsAsync(app, guest.UserId, OnlyTraining);

        // Sem o módulo a TV some, com o mesmo token: nem a lista a mostra nem a rota da TV a alcança.
        using var list = await app.GetAsync("/api/v1/tv/tvs", bearer: guest.Login.AccessToken);
        if (list.StatusCode == HttpStatusCode.OK)
        {
            (await TvApp.JsonAsync(list)).GetProperty("items").GetArrayLength().Should().Be(0);
        }
        else
        {
            list.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        using var state = await app.GetAsync($"/api/v1/tv/state?tvId={defaultTvId}", bearer: guest.Login.AccessToken);
        ReachedTheTv(state.StatusCode).Should().BeFalse("a concessão retirada não deixa cópia que mantenha a TV");
    }

    [Fact]
    public async Task NewAccountRemovedFromTheDefaultTv_SeesNoTv_AndTheDefaultTvAnswers404_DespiteTheGrant()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var defaultTvId = await DefaultTvIdAsync(app);
        var guest = await app.NewGuestAsync("Retirada", null, 72);

        // O dono a coloca na TV padrão e depois a tira: fica a marca de retirada, que vence a concessão e a marca de seguidor.
        using var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, "tv.bind-agent");
        foreach (var members in new[] { new[] { guest.UserId }, Array.Empty<Guid>() })
        {
            using var put = await app.SendAsync(HttpMethod.Put, $"/api/v1/tv/tvs/{defaultTvId}/members", new { userIds = members });
            put.StatusCode.Should().Be(HttpStatusCode.OK, await put.Content.ReadAsStringAsync(Ct));
        }

        (await VisibleTvsAsync(app, guest.Login.AccessToken)).Should().BeEmpty();

        using var byId = await app.GetAsync($"/api/v1/tv/state?tvId={defaultTvId}", bearer: guest.Login.AccessToken);
        using var withoutId = await app.GetAsync("/api/v1/tv/state", bearer: guest.Login.AccessToken);
        using var key = await app.SendAsync(HttpMethod.Post, $"/api/v1/tv/keys?tvId={defaultTvId}", new { key = "HOME" }, guest.Login.AccessToken);
        foreach (var response in new[] { byId, withoutId, key })
        {
            response.StatusCode.Should().Be(HttpStatusCode.NotFound, "a TV do dono não pode ser distinguida de uma TV que não existe");
        }

        // O dono continua vendo e controlando a TV padrão.
        using var owner = await app.GetAsync($"/api/v1/tv/state?tvId={defaultTvId}");
        ReachedTheTv(owner.StatusCode).Should().BeTrue();
    }

    [Fact]
    public async Task AddingTheTvModuleLater_GivesNoTv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await app.NewGuestAsync("Treino", OnlyTraining, 73);

        await SetPermissionsAsync(app, guest.UserId, TrainingAndTv);

        (await VisibleTvsAsync(app, guest.Login.AccessToken)).Should().BeEmpty();
    }

    [Fact]
    public async Task AccountThatExistedBeforeTheMigration_KeepsTheDefaultTv_AsAMember()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { SeedBeforeGrants = SeedTheOldAccountAsync });
        var defaultTvId = await DefaultTvIdAsync(app);

        (await PredatesModuleInvitesAsync(app, OldId)).Should().BeTrue("a migration marca toda conta que já existia");
        await app.ConvertImplicitAccessAsync();
        await using (var db = app.Db())
        {
            (await db.TvMembers.AnyAsync(m => m.UserId == OldId, Ct)).Should().BeTrue();
        }

        var login = await LoginOldAccountAsync(app);
        (await VisibleTvsAsync(app, login.AccessToken)).Should().Equal(defaultTvId);
        using var state = await app.GetAsync($"/api/v1/tv/state?tvId={defaultTvId}", bearer: login.AccessToken);
        ReachedTheTv(state.StatusCode).Should().BeTrue();

        // A conta criada depois da migration não herda a marca.
        var newcomer = await app.NewGuestAsync("Depois", null, 74);
        (await PredatesModuleInvitesAsync(app, newcomer.UserId)).Should().BeFalse();
    }

    internal static async Task SetPermissionsAsync(TvApp app, Guid guestId, string[] permissions)
    {
        using var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, "identity.permissions-change");
        using var put = await app.SendAsync(
            HttpMethod.Put, $"/api/v1/identity/guests/{guestId}/permissions", new { permissions });
        put.StatusCode.Should().Be(HttpStatusCode.OK, await put.Content.ReadAsStringAsync(Ct));
    }

    private static async Task SeedTheOldAccountAsync(IdentityDbContext context)
    {
        var hash = new PasswordService().Hash(OldPassword);
        var createdAt = new DateTimeOffset(2026, 10, 19, 10, 0, 0, TimeSpan.Zero);
        await context.Database.ExecuteSqlAsync(
            $"INSERT INTO identity.users (id, email, display_name, password_hash, created_at, failed_login_count, role, disabled_at) VALUES ({OldId}, {OldEmail}, {"Antiga"}, {hash}, {createdAt}, 0, 'guest', NULL)",
            Ct);
    }

    private static async Task<LoggedIn> LoginOldAccountAsync(TvApp app)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/v1/identity/auth/login")
        {
            Content = JsonContent.Create(new { email = OldEmail, password = OldPassword }),
        };
        request.Headers.Add(IdentityApp.ClientHeader, "web");
        using var response = await app.Client.SendAsync(request, Ct);
        return await GuestSeed.ReadLoginAsync(response);
    }
}
