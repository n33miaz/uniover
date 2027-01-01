using System.Net;
using AwesomeAssertions;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.Refresh;

namespace UniOver.IntegrationTests.Identity;

public sealed partial class RefreshRecoveryTests
{
    [Fact]
    public async Task Recovery_ChainLimitZero_KeepsTheSingleRecoveryRule()
    {
        await using var scene = await LostResponse.StartAsync(
            postgres, new Dictionary<string, string?> { ["Modules:Identity:RefreshRecoveryChainLimit"] = "0" });
        var app = scene.App;
        using var first = await app.RecoverAsync(scene.OldSecret, scene.Device);
        first.StatusCode.Should().Be(HttpStatusCode.OK);

        app.Time.Advance(TimeSpan.FromSeconds(30));
        await AskForProofAsync(app, scene.OldSecret, RefreshPolicy.DefaultProofRequestLimit);
        using var again = await app.ChallengeRawAsync(scene.OldSecret);

        again.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        IdentityApp.Cookies(again).Should().ContainSingle(c => c.Name == "uo_rt" && c.IsDeletion);
        await AssertFamilyRevokedAsync(app, RecoveryDenials.Chained);
    }

    [Fact]
    public async Task Recovery_ChainLimitTwo_AllowsTwoChainedRecoveriesAndRevokesOnTheNext()
    {
        await using var scene = await LostResponse.StartAsync(
            postgres, new Dictionary<string, string?> { ["Modules:Identity:RefreshRecoveryChainLimit"] = "2" });
        var app = scene.App;

        // Uma recuperação inicial e duas encadeadas (o limite), cada uma com a resposta perdida.
        for (var i = 0; i < 3; i++)
        {
            using var ok = await app.RecoverAsync(scene.OldSecret, scene.Device);
            ok.StatusCode.Should().Be(HttpStatusCode.OK, $"a recuperação {i + 1} cabe no limite");
            app.Time.Advance(TimeSpan.FromSeconds(30));
        }

        await AskForProofAsync(app, scene.OldSecret, RefreshPolicy.DefaultProofRequestLimit);
        using var over = await app.ChallengeRawAsync(scene.OldSecret);

        over.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await AssertFamilyRevokedAsync(app, RecoveryDenials.Chained);
    }

    [Fact]
    public async Task Recovery_AfterTheSessionWasUsedNormally_AnOldRecoveredTokenStillRevokes()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        var app = scene.App;
        using var first = await app.RecoverAsync(scene.OldSecret, scene.Device);
        var received = IdentityApp.Cookies(first).Single(c => c.Name == "uo_rt").Value;

        // Desta vez a resposta chegou e a sessão girou normalmente: o cookie antigo não recupera mais nada sozinho.
        app.Time.Advance(TimeSpan.FromMinutes(1));
        (await app.RefreshRawAsync(received)).StatusCode.Should().Be(HttpStatusCode.OK);
        app.Time.Advance(TimeSpan.FromMinutes(1));
        await AskForProofAsync(app, scene.OldSecret, RefreshPolicy.DefaultProofRequestLimit);
        using var stale = await app.ChallengeRawAsync(scene.OldSecret);

        stale.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await AssertFamilyRevokedAsync(app, RecoveryDenials.SuccessorUsed);
    }

    [Fact]
    public async Task Recovery_ReplayOfTheChallengeAndProofAlreadySpent_IsRejectedAndRevokes()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        var app = scene.App;
        var (challenge, family) = await app.ChallengeAsync(scene.OldSecret);
        var proof = scene.Device.Sign(family, challenge);
        using var first = await app.RefreshWithProofAsync(scene.OldSecret, challenge, proof);
        first.StatusCode.Should().Be(HttpStatusCode.OK);

        using var replay = await app.RefreshWithProofAsync(scene.OldSecret, challenge, proof);

        replay.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await AssertFamilyRevokedAsync(app, RecoveryDenials.ChallengeReplayed);
    }

    [Fact]
    public async Task Recovery_TwoRequestsWithTheSameChallengeAndProofAtOnce_HaveASingleWinner()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        var app = scene.App;
        var (challenge, family) = await app.ChallengeAsync(scene.OldSecret);
        var proof = scene.Device.Sign(family, challenge);

        var results = await Task.WhenAll(
            Enumerable.Range(0, 4).Select(async _ =>
            {
                using var response = await app.RefreshWithProofAsync(scene.OldSecret, challenge, proof);
                return response.StatusCode;
            }));

        results.Count(s => s == HttpStatusCode.OK).Should().Be(1, "o desafio vale uma vez");
        results.Where(s => s != HttpStatusCode.OK).Should().OnlyContain(s => s == HttpStatusCode.Unauthorized);
    }
}
