using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.Refresh;

namespace UniOver.IntegrationTests.Identity;

public sealed partial class RefreshRecoveryTests
{
    [Fact]
    public async Task Recovery_WithASignatureButNoChallenge_RevokesTheFamily()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        var (challenge, family) = await scene.App.ChallengeAsync(scene.OldSecret);

        using var response = await scene.App.SendAsync(
            HttpMethod.Post, "/api/v1/identity/auth/refresh", cookie: "uo_rt=" + scene.OldSecret,
            extraHeaders: new Dictionary<string, string> { ["X-UniOver-Recovery-Proof"] = scene.Device.Sign(family, challenge) });

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await AssertFamilyRevokedAsync(scene.App, RecoveryDenials.NoProof);
    }

    [Fact]
    public async Task Recovery_WithAChallengeButNoSignature_RevokesTheFamily()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        var (challenge, _) = await scene.App.ChallengeAsync(scene.OldSecret);

        using var response = await scene.App.RefreshWithProofAsync(scene.OldSecret, challenge, null);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await AssertFamilyRevokedAsync(scene.App, RecoveryDenials.NoProof);
    }

    [Theory]
    [InlineData("outra-chave")]
    [InlineData("lixo")]
    [InlineData("AAAA")]
    public async Task Recovery_WithASignatureThatDoesNotCheckOut_RevokesTheFamily(string kind)
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        var (challenge, family) = await scene.App.ChallengeAsync(scene.OldSecret);
        using var thief = new TestDevice();
        var proof = kind == "outra-chave" ? thief.Sign(family, challenge) : kind;

        using var response = await scene.App.RefreshWithProofAsync(scene.OldSecret, challenge, proof);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        IdentityApp.Cookies(response).Should().ContainSingle(c => c.Name == "uo_rt" && c.IsDeletion);
        await AssertFamilyRevokedAsync(scene.App, RecoveryDenials.BadSignature);
    }

    [Fact]
    public async Task Recovery_WithAProofForAnotherFamily_RevokesOnlyTheFamilyThatWasAttacked()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var deviceA = new TestDevice();
        using var deviceB = new TestDevice();
        var loginA = await app.LoginAsync(device: deviceA);
        var loginB = await app.LoginAsync(device: deviceB);
        (await app.RefreshRawAsync(loginA.RefreshSecret)).Dispose();
        app.Time.Advance(TimeSpan.FromSeconds(30));
        var (challengeA, familyA) = await app.ChallengeAsync(loginA.RefreshSecret);

        // A chave da outra família assina a mensagem da família A.
        using var wrongKey = await app.RefreshWithProofAsync(loginA.RefreshSecret, challengeA, deviceB.Sign(familyA, challengeA));
        wrongKey.StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        await using var db = app.Db();
        var tokenA = await TokenOfAsync(db, loginA.RefreshSecret);
        (await db.RefreshTokens.AsNoTracking().Where(t => t.FamilyId == tokenA.FamilyId).ToListAsync(Ct))
            .Should().OnlyContain(t => t.RevokedAt != null);
        (await TokenOfAsync(db, loginB.RefreshSecret)).RevokedAt.Should().BeNull("a outra família não foi tocada");
    }

    [Fact]
    public async Task Recovery_WithTheCorrectKeyButTheMessageOfAnotherFamily_RevokesTheFamily()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        var (challenge, _) = await scene.App.ChallengeAsync(scene.OldSecret);
        var otherFamily = Guid.NewGuid().ToString("N");

        using var response = await scene.App.RefreshWithProofAsync(
            scene.OldSecret, challenge, scene.Device.Sign(otherFamily, challenge));

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await AssertFamilyRevokedAsync(scene.App, RecoveryDenials.BadSignature);
    }

    [Fact]
    public async Task Recovery_WithAChallengeIssuedToAnotherFamily_RevokesTheFamilyThatPresentedIt()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var deviceA = new TestDevice();
        using var deviceB = new TestDevice();
        var loginA = await app.LoginAsync(device: deviceA);
        var loginB = await app.LoginAsync(device: deviceB);
        (await app.RefreshRawAsync(loginA.RefreshSecret)).Dispose();
        (await app.RefreshRawAsync(loginB.RefreshSecret)).Dispose();
        app.Time.Advance(TimeSpan.FromSeconds(30));
        var (challengeB, familyB) = await app.ChallengeAsync(loginB.RefreshSecret);

        // O desafio e a assinatura são legítimos da família B, apresentados com o token da família A.
        using var response = await app.RefreshWithProofAsync(loginA.RefreshSecret, challengeB, deviceB.Sign(familyB, challengeB));

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await using var db = app.Db();
        var tokenA = await TokenOfAsync(db, loginA.RefreshSecret);
        (await db.RefreshTokens.AsNoTracking().Where(t => t.FamilyId == tokenA.FamilyId).ToListAsync(Ct)).Should().OnlyContain(t => t.RevokedAt != null);
        (await LastReuseDetailAsync(app)).Should().EndWith("|" + RecoveryDenials.ChallengeInvalid);
    }

    [Fact]
    public async Task Recovery_ANewChallengeReplacesTheOneBefore_OnlyTheLastIsGood()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        var (first, family) = await scene.App.ChallengeAsync(scene.OldSecret);
        var (second, _) = await scene.App.ChallengeAsync(scene.OldSecret);

        using var response = await scene.App.RefreshWithProofAsync(scene.OldSecret, first, scene.Device.Sign(family, first));

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await AssertFamilyRevokedAsync(scene.App, RecoveryDenials.ChallengeInvalid);
        second.Should().NotBe(first);
        await using var db = scene.App.Db();
        (await db.RefreshRecoveryChallenges.CountAsync(Ct)).Should().Be(1);
    }

    [Fact]
    public async Task Recovery_WithAChallengeThatWasAlreadyConsumed_RevokesTheFamily()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        var (challenge, family) = await scene.App.ChallengeAsync(scene.OldSecret);
        await using (var db = scene.App.Db())
        {
            await db.RefreshRecoveryChallenges.ExecuteUpdateAsync(s => s.SetProperty(c => c.ConsumedAt, scene.App.Time.GetUtcNow()), Ct);
        }

        using var response = await scene.App.RefreshWithProofAsync(scene.OldSecret, challenge, scene.Device.Sign(family, challenge));

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await AssertFamilyRevokedAsync(scene.App, RecoveryDenials.ChallengeReplayed);
    }

    [Fact]
    public async Task Recovery_WhenThePageWasSuspendedPastTheChallenge_KeepsTheSessionAndRecoversWithANewOne()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        var (challenge, family) = await scene.App.ChallengeAsync(scene.OldSecret);

        // O iPhone suspendeu a página entre o desafio e a prova: ela sai assinada pelo aparelho, mas vencida.
        scene.App.Time.Advance(TimeSpan.FromMinutes(3));
        using var late = await scene.App.RefreshWithProofAsync(scene.OldSecret, challenge, scene.Device.Sign(family, challenge));

        late.StatusCode.Should().Be(HttpStatusCode.Conflict, "um desafio vencido não emite sessão, mas a assinatura mostra que é o aparelho");
        IdentityApp.Cookies(late).Should().BeEmpty("o cookie continua no aparelho para a próxima tentativa");
        await using (var db = scene.App.Db())
        {
            (await db.RefreshTokens.CountAsync(t => t.RevokedAt != null, Ct)).Should().Be(0);
            (await db.RefreshTokens.CountAsync(Ct)).Should().Be(2, "nenhum token novo saiu do desafio vencido");
            (await db.LoginAudit.CountAsync(a => a.Event == AuditEvents.RefreshReuseDetected, Ct)).Should().Be(0);
        }

        using var recovered = await scene.App.RecoverAsync(scene.OldSecret, scene.Device);
        recovered.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Recovery_WithAnExpiredChallengeSignedByAnotherKey_RevokesTheFamily()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        var (challenge, family) = await scene.App.ChallengeAsync(scene.OldSecret);
        using var thief = new TestDevice();
        scene.App.Time.Advance(TimeSpan.FromMinutes(3));

        using var response = await scene.App.RefreshWithProofAsync(scene.OldSecret, challenge, thief.Sign(family, challenge));

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await AssertFamilyRevokedAsync(scene.App, RecoveryDenials.BadSignature);
    }

    [Fact]
    public async Task Recovery_ReplayOfASpentProofAfterTheChallengeExpired_StillRevokes()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        var (challenge, family) = await scene.App.ChallengeAsync(scene.OldSecret);
        var proof = scene.Device.Sign(family, challenge);
        (await scene.App.RefreshWithProofAsync(scene.OldSecret, challenge, proof)).StatusCode.Should().Be(HttpStatusCode.OK);
        scene.App.Time.Advance(TimeSpan.FromMinutes(3));

        using var replay = await scene.App.RefreshWithProofAsync(scene.OldSecret, challenge, proof);

        replay.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await AssertFamilyRevokedAsync(scene.App, RecoveryDenials.ChallengeReplayed);
    }
}
