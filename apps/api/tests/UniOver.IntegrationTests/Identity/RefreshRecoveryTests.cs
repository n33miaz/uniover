using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.Refresh;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Identity;

/// <summary>
/// A recuperação do refresh cuja resposta se perdeu (a página do iPhone foi suspensa no meio da renovação) e os ataques
/// contra ela: o mesmo aparelho, provando a chave da família sobre um desafio de uso único, recupera UMA vez; qualquer
/// outra coisa que reapresente um token já girado revoga a família, na hora ou, sem prova nenhuma, depois do limite de pedidos.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed partial class RefreshRecoveryTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>
    /// A cena do iPhone: login com chave do aparelho, uma renovação que o servidor concluiu e cuja resposta se perdeu. O
    /// teste só conhece o cookie ANTIGO (<see cref="OldSecret"/>); o sucessor existe no banco, sem uso.
    /// </summary>
    private sealed class LostResponse(IdentityApp app, TestDevice device, LoggedIn login, string lostSecret) : IAsyncDisposable
    {
        public IdentityApp App { get; } = app;

        public TestDevice Device { get; } = device;

        public LoggedIn Login { get; } = login;

        public string OldSecret => Login.RefreshSecret;

        /// <summary>O cookie que o servidor emitiu e o aparelho nunca recebeu (só o teste o sabe, para tentar usá-lo).</summary>
        public string LostSecret { get; } = lostSecret;

        public static async Task<LostResponse> StartAsync(PostgresFixture postgres, IReadOnlyDictionary<string, string?>? extra = null, bool withKey = true)
        {
            var app = await IdentityApp.StartAsync(postgres, extra is null ? null : new IdentityAppOptions { Extra = extra });
            var device = new TestDevice();
            var login = await app.LoginAsync(device: withKey ? device : null);
            using var rotated = await app.RefreshRawAsync(login.RefreshSecret);
            rotated.StatusCode.Should().Be(HttpStatusCode.OK);
            var lost = IdentityApp.Cookies(rotated).Single(c => c.Name == "uo_rt").Value;

            // Passa a tolerância de giro simultâneo (3 s): o aparelho volta depois de um tempo, não no mesmo instante.
            app.Time.Advance(TimeSpan.FromSeconds(30));
            return new LostResponse(app, device, login, lost);
        }

        public async ValueTask DisposeAsync()
        {
            Device.Dispose();
            await App.DisposeAsync();
        }
    }

    private static async Task<RefreshToken> TokenOfAsync(IdentityDbContext db, string secret)
    {
        var hash = SecretTokens.Hash(secret)!;
        return await db.RefreshTokens.AsNoTracking().SingleAsync(t => t.TokenHash == hash, Ct);
    }

    private static async Task<string?> LastReuseDetailAsync(IdentityApp app)
    {
        await using var db = app.Db();
        var entry = await db.LoginAudit.OrderByDescending(a => a.OccurredAt).FirstAsync(a => a.Event == AuditEvents.RefreshReuseDetected, Ct);
        return entry.Detail;
    }

    private static async Task AssertFamilyRevokedAsync(IdentityApp app, string reason)
    {
        await using var db = app.Db();
        var tokens = await db.RefreshTokens.AsNoTracking().ToListAsync(Ct);
        tokens.Should().OnlyContain(t => t.RevokedAt != null && t.RevokedReason == RevokeReasons.Reuse, "toda a família cai");
        (await LastReuseDetailAsync(app)).Should().EndWith("|" + reason);
    }

    /// <summary>Reapresenta o cookie antigo sem desafio nem prova, <paramref name="times"/> vezes, e confere que só a prova é pedida.</summary>
    private static async Task AskForProofAsync(IdentityApp app, string secret, int times)
    {
        for (var i = 1; i <= times; i++)
        {
            using var asked = await app.RefreshRawAsync(secret);
            asked.StatusCode.Should().Be(HttpStatusCode.Conflict, $"o pedido {i} cabe no limite");
            app.Time.Advance(TimeSpan.FromSeconds(30));
        }
    }

    [Fact]
    public async Task Login_StoresTheDevicePublicKeyForTheFamily_AndIgnoresAnythingThatIsNotAP256Key()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();

        var login = await app.LoginAsync(device: device);
        await app.LoginAsync(); // sem chave: família sem recuperação

        using var invalid = await app.SendAsync(
            HttpMethod.Post, "/api/v1/identity/auth/login", new { email = app.OwnerEmail, password = app.OwnerPassword },
            extraHeaders: new Dictionary<string, string> { ["X-UniOver-Device-Key"] = "lixo-que-nao-e-chave" });
        invalid.StatusCode.Should().Be(HttpStatusCode.OK, "uma chave ruim nunca derruba o login");

        await using var db = app.Db();
        var keys = await db.RefreshDeviceKeys.AsNoTracking().ToListAsync(Ct);
        keys.Should().ContainSingle().Which.PublicKey.Should().Be(device.PublicKey);
        var token = await TokenOfAsync(db, login.RefreshSecret);
        keys.Single().FamilyId.Should().Be(token.FamilyId);
        keys.Single().UserId.Should().Be(token.UserId);
    }

    [Fact]
    public async Task AGuestWhoAcceptedAnInviteWithAKey_RecoversALostResponse_LikeTheOwner()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var (_, invite) = await Guests.GuestSeed.InsertInviteAsync(app.Database, app.Time.GetUtcNow());
        using var accepted = await Guests.GuestSeed.AcceptAsync(
            app.Client, invite, Guests.GuestSeed.NewEmail(), Guests.GuestSeed.NewPassword(), device: device);
        var login = await Guests.GuestSeed.ReadLoginAsync(accepted);
        await using (var db = app.Db())
        {
            (await db.RefreshDeviceKeys.AsNoTracking().SingleAsync(Ct)).PublicKey.Should().Be(device.PublicKey);
        }

        (await app.RefreshRawAsync(login.RefreshSecret)).Dispose();
        app.Time.Advance(TimeSpan.FromMinutes(2));
        using var recovered = await app.RecoverAsync(login.RefreshSecret, device);

        recovered.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Recovery_AfterALostResponse_IssuesANewSuccessorInTheSameFamily_AndAuditsIt()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        var app = scene.App;

        app.Time.Advance(TimeSpan.FromMinutes(4));
        using var recovered = await app.RecoverAsync(scene.OldSecret, scene.Device);

        recovered.StatusCode.Should().Be(HttpStatusCode.OK);
        var cookie = IdentityApp.Cookies(recovered).Single(c => c.Name == "uo_rt");
        cookie.Value.Should().NotBe(scene.OldSecret).And.NotBe(scene.LostSecret);
        cookie.Has("httponly").Should().BeTrue();
        (await IdentityApp.JsonAsync(recovered)).GetProperty("accessToken").GetString().Should().NotBeNullOrEmpty();

        await using (var db = app.Db())
        {
            var tokens = await db.RefreshTokens.AsNoTracking().ToListAsync(Ct);
            tokens.Should().HaveCount(3).And.OnlyContain(t => t.RevokedAt == null);
            tokens.Select(t => t.FamilyId).Distinct().Should().ContainSingle();

            var old = await TokenOfAsync(db, scene.OldSecret);
            var lost = await TokenOfAsync(db, scene.LostSecret);
            var current = await TokenOfAsync(db, cookie.Value);
            old.RecoveredAt.Should().NotBeNull("o token apresentado gastou a única recuperação");
            lost.RecoveredAt.Should().NotBeNull("o sucessor consumido também não recupera de novo");
            lost.UsedAt.Should().NotBeNull();
            lost.ReplacedById.Should().Be(current.Id);
            current.UsedAt.Should().BeNull("só o sucessor novo segue ativo");
            tokens.Count(t => t.UsedAt == null).Should().Be(1);

            var audit = await db.LoginAudit.AsNoTracking().SingleAsync(a => a.Event == AuditEvents.RefreshRecovered, Ct);
            audit.UserId.Should().Be(old.UserId);
            audit.Detail.Should().Be("after-270s");
            (await db.LoginAudit.CountAsync(a => a.Event == AuditEvents.RefreshReuseDetected, Ct)).Should().Be(0);
            (await db.RefreshRecoveryChallenges.AsNoTracking().SingleAsync(Ct)).ConsumedAt.Should().NotBeNull("o desafio foi gasto");
        }

        // O sucessor novo gira normalmente, e a vida da sessão segue.
        app.Time.Advance(TimeSpan.FromMinutes(1));
        (await app.RefreshRawAsync(cookie.Value)).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Recovery_TheSuccessorTheDeviceNeverReceived_CannotBeUsedAfterwards()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        using (await scene.App.RecoverAsync(scene.OldSecret, scene.Device))
        {
        }

        scene.App.Time.Advance(TimeSpan.FromSeconds(10));
        await AskForProofAsync(scene.App, scene.LostSecret, RefreshPolicy.DefaultProofRequestLimit);
        using var response = await scene.App.RefreshRawAsync(scene.LostSecret);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await AssertFamilyRevokedAsync(scene.App, RecoveryDenials.Chained);
    }

    [Fact]
    public async Task Recovery_WhenTheRecoveryResponseIsAlsoLost_RecoversAgainWithANewProof()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        var app = scene.App;
        using var first = await app.RecoverAsync(scene.OldSecret, scene.Device);
        var lostAgain = IdentityApp.Cookies(first).Single(c => c.Name == "uo_rt").Value;
        first.StatusCode.Should().Be(HttpStatusCode.OK);

        // A resposta da recuperação também se perdeu (a página foi suspensa de novo): o aparelho ainda tem o cookie antigo.
        app.Time.Advance(TimeSpan.FromSeconds(30));
        using var again = await app.RecoverAsync(scene.OldSecret, scene.Device);

        again.StatusCode.Should().Be(HttpStatusCode.OK, "duas respostas perdidas seguidas não derrubam a sessão do aparelho com a chave");
        var current = IdentityApp.Cookies(again).Single(c => c.Name == "uo_rt").Value;
        await using (var db = app.Db())
        {
            (await db.RefreshTokens.AsNoTracking().CountAsync(t => t.RevokedAt != null, Ct)).Should().Be(0);
            (await db.RefreshTokens.AsNoTracking().CountAsync(t => t.UsedAt == null, Ct)).Should().Be(1, "só o sucessor novo segue ativo");
            (await db.LoginAudit.CountAsync(a => a.Event == AuditEvents.RefreshRecovered, Ct)).Should().Be(2);
        }

        app.Time.Advance(TimeSpan.FromMinutes(1));
        (await app.RefreshRawAsync(current)).StatusCode.Should().Be(HttpStatusCode.OK, "a sessão segue girando normalmente");

        // O sucessor que a segunda recuperação consumiu nunca chegou ao aparelho: quem o apresenta é cópia.
        app.Time.Advance(TimeSpan.FromSeconds(10));
        await AskForProofAsync(app, lostAgain, RefreshPolicy.DefaultProofRequestLimit);
        (await app.RefreshRawAsync(lostAgain)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await AssertFamilyRevokedAsync(app, RecoveryDenials.Chained);
    }
}
