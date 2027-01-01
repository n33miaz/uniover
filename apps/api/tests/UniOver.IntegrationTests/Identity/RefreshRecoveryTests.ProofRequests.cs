using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.Refresh;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Identity;

public sealed partial class RefreshRecoveryTests
{
    private static async Task<int> ProofRequestsAsync(IdentityApp app)
    {
        await using var db = app.Db();
        return await db.LoginAudit.CountAsync(a => a.Event == AuditEvents.RefreshProofRequested, Ct);
    }

    [Fact]
    public async Task Recovery_WithoutChallengeAndProof_AsksForTheProof_AndHandsNothingOver()
    {
        await using var scene = await LostResponse.StartAsync(postgres);

        using var response = await scene.App.RefreshRawAsync(scene.OldSecret);

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        IdentityApp.Cookies(response).Should().BeEmpty("sem prova nenhum cookie sai, nem o que apaga o do aparelho");
        var body = await IdentityApp.JsonAsync(response);
        body.GetProperty("type").GetString().Should().EndWith("/refresh-conflict");
        body.GetProperty("title").GetString().Should().Be(
            "A sessão não foi renovada agora. Tente de novo.", "o mesmo 409 serve ao pedido da prova e a duas abas juntas");
        body.TryGetProperty("accessToken", out _).Should().BeFalse();
        await using (var db = scene.App.Db())
        {
            var tokens = await db.RefreshTokens.AsNoTracking().ToListAsync(Ct);
            tokens.Should().HaveCount(2, "nenhum token novo").And.OnlyContain(t => t.RevokedAt == null);
            var old = await TokenOfAsync(db, scene.OldSecret);
            body.GetRawText().Should().NotContain(old.UserId.ToString()).And.NotContain(old.UserId.ToString("N"))
                .And.NotContain(old.FamilyId.ToString("N")).And.NotContain(scene.App.OwnerEmail);
            var entry = await db.LoginAudit.AsNoTracking().SingleAsync(a => a.Event == AuditEvents.RefreshProofRequested, Ct);
            entry.UserId.Should().BeNull("quem apresentou o cookie não está autenticado");
            entry.Detail.Should().Be(AuditAboutAccount.Detail(old.UserId, old.Id.ToString("N")));
            (await db.LoginAudit.CountAsync(a => a.Event == AuditEvents.RefreshReuseDetected, Ct)).Should().Be(0);
        }

        // O aparelho com a chave responde ao pedido e continua na conta.
        using var recovered = await scene.App.RecoverAsync(scene.OldSecret, scene.Device);
        recovered.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Recovery_ADeviceThatLostItsKey_ReachesTheSignInPageThroughTheLimit()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        await AskForProofAsync(scene.App, scene.OldSecret, RefreshPolicy.DefaultProofRequestLimit);

        using var over = await scene.App.RefreshRawAsync(scene.OldSecret);

        over.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        IdentityApp.Cookies(over).Should().ContainSingle(c => c.Name == "uo_rt" && c.IsDeletion);
        await AssertFamilyRevokedAsync(scene.App, RecoveryDenials.NoProof);
        (await ProofRequestsAsync(scene.App)).Should().Be(RefreshPolicy.DefaultProofRequestLimit);
        (await scene.App.RefreshRawAsync(scene.LostSecret)).StatusCode.Should().Be(HttpStatusCode.Unauthorized, "a sessão inteira acabou");
    }

    [Fact]
    public async Task Recovery_AskingForChallengesInBetween_DoesNotStretchTheLimit()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        for (var i = 0; i < RefreshPolicy.DefaultProofRequestLimit; i++)
        {
            await scene.App.ChallengeAsync(scene.OldSecret);
            await AskForProofAsync(scene.App, scene.OldSecret, 1);
        }

        await scene.App.ChallengeAsync(scene.OldSecret);
        using var over = await scene.App.RefreshRawAsync(scene.OldSecret);

        over.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await AssertFamilyRevokedAsync(scene.App, RecoveryDenials.NoProof);
    }

    [Fact]
    public async Task Recovery_ProofRequestLimitZero_EndsTheSessionOnTheFirstRequest()
    {
        await using var scene = await LostResponse.StartAsync(
            postgres, new Dictionary<string, string?> { ["Modules:Identity:RefreshProofRequestLimit"] = "0" });

        using var response = await scene.App.RefreshRawAsync(scene.OldSecret);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await AssertFamilyRevokedAsync(scene.App, RecoveryDenials.NoProof);
        (await ProofRequestsAsync(scene.App)).Should().Be(0);
    }

    [Fact]
    public async Task Recovery_ManyRequestsWithoutProofAtOnce_NeverPassTheLimit()
    {
        await using var scene = await LostResponse.StartAsync(postgres);

        var results = await Task.WhenAll(
            Enumerable.Range(0, 8).Select(async _ =>
            {
                using var response = await scene.App.RefreshRawAsync(scene.OldSecret);
                return response.StatusCode;
            }));

        results.Count(s => s == HttpStatusCode.Conflict).Should().Be(RefreshPolicy.DefaultProofRequestLimit);
        results.Where(s => s != HttpStatusCode.Conflict).Should().OnlyContain(s => s == HttpStatusCode.Unauthorized);
        (await ProofRequestsAsync(scene.App)).Should().Be(RefreshPolicy.DefaultProofRequestLimit);
        await using var db = scene.App.Db();
        (await db.RefreshTokens.AsNoTracking().ToListAsync(Ct)).Should().OnlyContain(t => t.RevokedReason == RevokeReasons.Reuse);
    }

    [Fact]
    public async Task Recovery_AValidProof_StartsTheCountAgain()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        await AskForProofAsync(scene.App, scene.OldSecret, RefreshPolicy.DefaultProofRequestLimit);
        (await scene.App.RecoverAsync(scene.OldSecret, scene.Device)).StatusCode.Should().Be(HttpStatusCode.OK);

        // A resposta da recuperação também se perdeu: o aparelho provou a chave, então a conta anterior não pesa mais.
        scene.App.Time.Advance(TimeSpan.FromSeconds(30));
        await AskForProofAsync(scene.App, scene.OldSecret, RefreshPolicy.DefaultProofRequestLimit);
        using var over = await scene.App.RefreshRawAsync(scene.OldSecret);

        over.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await AssertFamilyRevokedAsync(scene.App, RecoveryDenials.NoProof);
    }

    [Fact]
    public async Task Recovery_RequestsAtTheSameInstantAsTheRecovery_DoNotCountAgainstTheNextCycle()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        for (var i = 0; i < RefreshPolicy.DefaultProofRequestLimit; i++)
        {
            (await scene.App.RefreshRawAsync(scene.OldSecret)).StatusCode.Should().Be(HttpStatusCode.Conflict);
        }

        // O relógio não andou: os pedidos e a recuperação gravam o mesmo horário.
        (await scene.App.RecoverAsync(scene.OldSecret, scene.Device)).StatusCode.Should().Be(HttpStatusCode.OK);
        scene.App.Time.Advance(TimeSpan.FromSeconds(30));

        await AskForProofAsync(scene.App, scene.OldSecret, RefreshPolicy.DefaultProofRequestLimit);
    }

    [Fact]
    public async Task Recovery_OnceTheSuccessorIsUsed_TheOldTokenKeepsTheSameCount()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        await AskForProofAsync(scene.App, scene.OldSecret, 1);
        (await scene.App.RefreshRawAsync(scene.LostSecret)).StatusCode.Should().Be(HttpStatusCode.OK);
        scene.App.Time.Advance(TimeSpan.FromSeconds(10));

        await AskForProofAsync(scene.App, scene.OldSecret, RefreshPolicy.DefaultProofRequestLimit - 1);
        using var response = await scene.App.RefreshRawAsync(scene.OldSecret);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await AssertFamilyRevokedAsync(scene.App, RecoveryDenials.SuccessorUsed);
    }
}
