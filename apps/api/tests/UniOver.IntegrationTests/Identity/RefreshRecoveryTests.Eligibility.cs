using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.Refresh;

namespace UniOver.IntegrationTests.Identity;

public sealed partial class RefreshRecoveryTests
{
    [Fact]
    public async Task Challenge_AfterTheRecoveryWindow_RevokesTheFamily()
    {
        await using var scene = await LostResponse.StartAsync(postgres, SessionLifetimes.Pinned().Extra);
        scene.App.Time.Advance(TimeSpan.FromMinutes(11));

        await AskForProofAsync(scene.App, scene.OldSecret, RefreshPolicy.DefaultProofRequestLimit);
        using var response = await scene.App.ChallengeRawAsync(scene.OldSecret);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        IdentityApp.Cookies(response).Should().ContainSingle(c => c.Name == "uo_rt" && c.IsDeletion);
        await AssertFamilyRevokedAsync(scene.App, RecoveryDenials.Window);
    }

    [Fact]
    public async Task Recovery_JustInsideTheWindow_StillWorks()
    {
        await using var scene = await LostResponse.StartAsync(postgres, SessionLifetimes.Pinned().Extra);
        scene.App.Time.Advance(TimeSpan.FromMinutes(9));

        using var response = await scene.App.RecoverAsync(scene.OldSecret, scene.Device);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Recovery_TurnedOffByConfiguration_FallsBackToTheStrictRule()
    {
        await using var scene = await LostResponse.StartAsync(
            postgres, new Dictionary<string, string?> { ["Modules:Identity:RefreshRecoverySeconds"] = "0" });

        using var response = await scene.App.ChallengeRawAsync(scene.OldSecret);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await AssertFamilyRevokedAsync(scene.App, RecoveryDenials.Window);
    }

    [Fact]
    public async Task Recovery_ForAFamilyWithoutADeviceKey_FallsBackToTheStrictRule()
    {
        await using var scene = await LostResponse.StartAsync(postgres, withKey: false);

        using var response = await scene.App.ChallengeRawAsync(scene.OldSecret);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await AssertFamilyRevokedAsync(scene.App, RecoveryDenials.NoKey);
        await using var db = scene.App.Db();
        (await db.RefreshRecoveryChallenges.CountAsync(Ct)).Should().Be(0);
    }

    [Fact]
    public async Task Recovery_WhenTheSuccessorWasAlreadyUsed_RevokesTheFamily()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        // Alguém além do aparelho tinha o cookie novo e o usou.
        (await scene.App.RefreshRawAsync(scene.LostSecret)).Dispose();
        scene.App.Time.Advance(TimeSpan.FromSeconds(10));

        await AskForProofAsync(scene.App, scene.OldSecret, RefreshPolicy.DefaultProofRequestLimit);
        using var response = await scene.App.ChallengeRawAsync(scene.OldSecret);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await AssertFamilyRevokedAsync(scene.App, RecoveryDenials.SuccessorUsed);
    }
}
