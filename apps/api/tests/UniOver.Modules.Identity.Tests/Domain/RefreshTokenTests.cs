using AwesomeAssertions;
using UniOver.Modules.Identity.Domain;

namespace UniOver.Modules.Identity.Tests.Domain;

public class RefreshTokenTests
{
    private static readonly DateTimeOffset Now = new(2026, 10, 18, 12, 0, 0, TimeSpan.Zero);
    private static readonly TimeSpan Grace = TimeSpan.FromSeconds(3);

    private static RefreshToken NewToken(DateTimeOffset? expiresAt = null) =>
        RefreshToken.Create(Guid.NewGuid(), Guid.NewGuid(), [1, 2, 3], Now, expiresAt ?? Now.AddDays(14), "127.0.0.1", "agente");

    [Fact]
    public void Evaluate_FreshToken_IsValid()
    {
        NewToken().Evaluate(Now.AddDays(1), Grace).Should().Be(RefreshDecision.Valid);
    }

    [Fact]
    public void Evaluate_UnusedTokenPastItsExpiry_IsExpired()
    {
        var token = NewToken(Now.AddDays(14));

        token.Evaluate(Now.AddDays(14), Grace).Should().Be(RefreshDecision.Expired);
        token.Evaluate(Now.AddDays(14).AddSeconds(-1), Grace).Should().Be(RefreshDecision.Valid);
    }

    [Fact]
    public void Evaluate_UsedTokenWithinTheTolerance_IsAConflict_NotAReuse()
    {
        var token = NewToken();
        token.MarkRotated(Now, Guid.NewGuid());

        token.Evaluate(Now.AddSeconds(3), Grace).Should().Be(RefreshDecision.Conflict);
    }

    [Fact]
    public void Evaluate_UsedTokenOutsideTheTolerance_IsReuse()
    {
        var token = NewToken();
        token.MarkRotated(Now, Guid.NewGuid());

        token.Evaluate(Now.AddSeconds(3).AddMilliseconds(1), Grace).Should().Be(RefreshDecision.Reuse);
    }

    [Fact]
    public void Evaluate_UsedAndExpiredToken_IsReuseNotExpired()
    {
        var token = NewToken(Now.AddDays(1));
        token.MarkRotated(Now, Guid.NewGuid());

        token.Evaluate(Now.AddDays(5), Grace).Should().Be(RefreshDecision.Reuse);
    }

    [Fact]
    public void Evaluate_RevokedToken_IsAlwaysReuse_EvenInsideTheTolerance()
    {
        var token = NewToken();
        token.Revoke(Now, RevokeReasons.Logout);

        token.Evaluate(Now, Grace).Should().Be(RefreshDecision.Reuse);
    }

    [Fact]
    public void Eligibility_OnlyARotatedUnrevokedTokenInsideTheWindowWithoutARecoveryYet()
    {
        var window = TimeSpan.FromMinutes(10);
        var rotated = NewToken();
        rotated.MarkRotated(Now, Guid.NewGuid());

        rotated.Eligibility(Now.AddMinutes(10), window).Should().Be(RecoveryEligibility.Eligible);
        rotated.Eligibility(Now.AddMinutes(10).AddSeconds(1), window).Should().Be(RecoveryEligibility.OutsideWindow);
        rotated.Eligibility(Now.AddSeconds(1), TimeSpan.Zero).Should().Be(RecoveryEligibility.OutsideWindow, "janela zero desliga a recuperação");
        NewToken().Eligibility(Now, window).Should().Be(RecoveryEligibility.NotRotated, "nunca girou");

        var revoked = NewToken();
        revoked.MarkRotated(Now, Guid.NewGuid());
        revoked.Revoke(Now, RevokeReasons.Logout);
        revoked.Eligibility(Now, window).Should().Be(RecoveryEligibility.NotRotated);

        var recovered = NewToken();
        recovered.MarkRotated(Now, Guid.NewGuid());
        recovered.MarkRecovered(Now.AddSeconds(5));
        recovered.Eligibility(Now.AddSeconds(6), window).Should().Be(RecoveryEligibility.RecoveredBefore, "o apresentado encadeia com prova nova");
        recovered.ConsumedByRecovery.Should().BeFalse();

        var consumed = NewToken();
        consumed.MarkRotated(Now, Guid.NewGuid());
        consumed.MarkRecovered(Now);
        consumed.ConsumedByRecovery.Should().BeTrue();
        consumed.Eligibility(Now.AddSeconds(6), window).Should().Be(RecoveryEligibility.AlreadyRecovered, "o sucessor consumido nunca chegou ao aparelho");
    }

    [Fact]
    public void Revoke_KeepsTheFirstReason()
    {
        var token = NewToken();

        token.Revoke(Now, RevokeReasons.Reuse);
        token.Revoke(Now.AddMinutes(1), RevokeReasons.Logout);

        token.RevokedReason.Should().Be("reuse");
        token.RevokedAt.Should().Be(Now);
    }

    [Fact]
    public void MarkRotated_PointsToTheSuccessor()
    {
        var token = NewToken();
        var next = Guid.NewGuid();

        token.MarkRotated(Now, next);

        token.UsedAt.Should().Be(Now);
        token.ReplacedById.Should().Be(next);
    }

    [Fact]
    public void Create_TruncatesTheClientTextToTheColumnLimits()
    {
        var token = RefreshToken.Create(Guid.NewGuid(), Guid.NewGuid(), [1], Now, Now.AddDays(1), new string('1', 200), new string('a', 600));

        token.Ip.Should().HaveLength(AuditText.IpMax);
        token.UserAgent.Should().HaveLength(AuditText.UserAgentMax);
    }
}

public class RefreshPolicyTests
{
    private static readonly DateTimeOffset Start = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);

    /// <summary>Política fixa (14 dias deslizantes, teto de 90) para testar o mecanismo sem depender dos padrões.</summary>
    private static readonly RefreshPolicy Policy = new(TimeSpan.FromDays(14), TimeSpan.FromDays(90), TimeSpan.FromSeconds(3));

    [Fact]
    public void Default_KeepsThePhoneSignedInAlmostForever()
    {
        var policy = RefreshPolicy.Default;

        policy.SlidingWindow.Should().Be(TimeSpan.FromDays(60));
        policy.AbsoluteLifetime.Should().Be(TimeSpan.FromDays(365));
        policy.ReuseGrace.Should().Be(TimeSpan.FromSeconds(3));
        policy.RecoveryWindow.Should().Be(TimeSpan.FromDays(7));
        policy.ChallengeLifetime.Should().Be(TimeSpan.FromMinutes(2));
    }

    [Fact]
    public void Default_APhoneLeftUnusedForAMonth_IsStillSignedIn()
    {
        var policy = RefreshPolicy.Default;
        var lastUse = Start.AddDays(5);

        policy.ExpiryFor(lastUse, Start).Should().BeAfter(lastUse.AddDays(30));
    }

    [Fact]
    public void Default_SomeoneWhoOpensTheAppEveryWeek_IsStillSignedInAfterAQuarter()
    {
        var policy = RefreshPolicy.Default;

        for (var day = 7; day <= 120; day += 7)
        {
            policy.FamilyExpired(Start.AddDays(day), Start).Should().BeFalse($"dia {day}");
        }

        policy.ExpiryFor(Start.AddDays(120), Start).Should().BeAfter(Start.AddDays(127));
    }

    [Fact]
    public void Default_ALostRenewalFoundHoursLater_CanStillBeRecovered()
    {
        var rotated = RefreshToken.Create(Guid.NewGuid(), Guid.NewGuid(), [1], Start, Start.AddDays(60), "127.0.0.1", "iphone");
        rotated.MarkRotated(Start, Guid.NewGuid());

        rotated.Eligibility(Start.AddHours(9), RefreshPolicy.Default.RecoveryWindow).Should().Be(RecoveryEligibility.Eligible);
    }

    [Fact]
    public void ExpiryFor_SlidesBy14Days()
    {
        Policy.ExpiryFor(Start.AddDays(10), Start).Should().Be(Start.AddDays(24));
    }

    [Fact]
    public void ExpiryFor_NeverPassesTheAbsoluteCeilingOfTheFamily()
    {
        Policy.ExpiryFor(Start.AddDays(80), Start).Should().Be(Start.AddDays(90));
    }

    [Fact]
    public void FamilyExpired_FlipsExactlyAtNinetyDays()
    {
        Policy.FamilyExpired(Start.AddDays(90).AddTicks(-1), Start).Should().BeFalse();
        Policy.FamilyExpired(Start.AddDays(90), Start).Should().BeTrue();
    }

    [Theory]
    [InlineData(-1, false)]
    [InlineData(0, true)]
    [InlineData(20, true)]
    [InlineData(21, false)]
    public void TheLimitOfProofRequests_GoesFromZeroToTwenty(int limit, bool valid)
    {
        var options = new IdentityModuleOptions { RefreshProofRequestLimit = limit };

        IdentityModuleOptions.IsValid(options).Should().Be(valid);
        options.Refresh.ProofRequestLimit.Should().Be(limit);
        new IdentityModuleOptions().Refresh.ProofRequestLimit.Should().Be(3);
    }
}

public class LoginAuditEntryTests
{
    [Fact]
    public void Create_TruncatesUserAgentAndDetail_AndAcceptsAnUnknownUser()
    {
        var entry = LoginAuditEntry.Create(
            null, AuditEvents.LoginFailed, DateTimeOffset.UnixEpoch, "203.0.113.1", new string('u', 1000), new string('d', 1000));

        entry.UserId.Should().BeNull();
        entry.UserAgent.Should().HaveLength(AuditText.UserAgentMax);
        entry.Detail.Should().HaveLength(AuditText.DetailMax);
        entry.Event.Should().Be("login_failed");
    }

    [Fact]
    public void AuditEvents_HaveTheStableNames()
    {
        new[]
        {
            AuditEvents.LoginSucceeded, AuditEvents.LoginFailed, AuditEvents.LoginLocked, AuditEvents.RefreshSucceeded,
            AuditEvents.RefreshReuseDetected, AuditEvents.Logout, AuditEvents.OwnerCreated,
        }.Should().Equal(
            "login_succeeded", "login_failed", "login_locked", "refresh_succeeded", "refresh_reuse_detected", "logout", "owner_created");
    }
}
