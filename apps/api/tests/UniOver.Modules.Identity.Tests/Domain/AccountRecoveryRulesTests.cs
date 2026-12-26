using AwesomeAssertions;
using UniOver.Modules.Identity.Domain;

namespace UniOver.Modules.Identity.Tests.Domain;

public class AccountRecoveryRulesTests
{
    private static readonly DateTimeOffset Now = new(2026, 11, 3, 12, 0, 0, TimeSpan.Zero);
    private static readonly Guid UserId = Guid.Parse("0192f0c1-0000-7000-8000-000000000001");

    [Fact]
    public void PendingFactorStartsInactiveAndExpiresInTenMinutes()
    {
        var factor = TotpFactor.Pending(UserId, [1, 2, 3], Now);

        factor.UserId.Should().Be(UserId);
        factor.EncryptedSecret.Should().Equal(1, 2, 3);
        factor.CreatedAt.Should().Be(Now);
        factor.ExpiresAt.Should().Be(Now.AddMinutes(10));
        factor.IsActive.Should().BeFalse();
        factor.ActivatedAt.Should().BeNull();
        factor.LastAcceptedStep.Should().BeNull();
    }

    [Theory]
    [InlineData(0, true)]
    [InlineData(TimeSpan.TicksPerMinute * 10 - 1, true)]
    [InlineData(TimeSpan.TicksPerMinute * 10, false)]
    [InlineData(TimeSpan.TicksPerMinute * 10 + 1, false)]
    public void PendingFactorCanBeActivatedOnlyBeforeExpiry(long elapsedTicks, bool expected)
    {
        var factor = TotpFactor.Pending(UserId, [1], Now);

        factor.CanActivate(Now.AddTicks(elapsedTicks)).Should().Be(expected);
    }

    [Fact]
    public void ActivationRecordsTheMomentAndTheAcceptedStep()
    {
        var factor = TotpFactor.Pending(UserId, [1], Now);

        factor.Activate(42, Now.AddMinutes(1));

        factor.IsActive.Should().BeTrue();
        factor.ActivatedAt.Should().Be(Now.AddMinutes(1));
        factor.LastAcceptedStep.Should().Be(42);
        factor.CanActivate(Now.AddMinutes(2)).Should().BeFalse();
    }

    [Fact]
    public void ExpiredFactorRejectsActivationAndStaysPending()
    {
        var factor = TotpFactor.Pending(UserId, [1], Now);

        var activate = () => factor.Activate(42, Now.AddMinutes(10));

        activate.Should().Throw<InvalidOperationException>();
        factor.IsActive.Should().BeFalse();
        factor.LastAcceptedStep.Should().BeNull();
    }

    [Fact]
    public void ActiveFactorRejectsASecondActivationAndKeepsTheFirst()
    {
        var factor = TotpFactor.Pending(UserId, [1], Now);
        factor.Activate(42, Now.AddMinutes(1));

        var activate = () => factor.Activate(43, Now.AddMinutes(2));

        activate.Should().Throw<InvalidOperationException>();
        factor.ActivatedAt.Should().Be(Now.AddMinutes(1));
        factor.LastAcceptedStep.Should().Be(42);
    }

    [Fact]
    public void RecoveryCodeStartsUnusedWithItsOwnId()
    {
        var first = AccountRecoveryCode.Create(UserId, [4, 5], Now);
        var second = AccountRecoveryCode.Create(UserId, [4, 5], Now);

        first.Id.Should().NotBe(Guid.Empty).And.NotBe(second.Id);
        first.UserId.Should().Be(UserId);
        first.CodeHash.Should().Equal(4, 5);
        first.CreatedAt.Should().Be(Now);
        first.UsedAt.Should().BeNull();
    }

    [Fact]
    public void ResetTokenStartsUnusedWithItsOwnIdAndExpiresInTwentyMinutes()
    {
        var first = PasswordResetToken.Create(UserId, [6, 7], Now);
        var second = PasswordResetToken.Create(UserId, [6, 7], Now);

        first.Id.Should().NotBe(Guid.Empty).And.NotBe(second.Id);
        first.UserId.Should().Be(UserId);
        first.TokenHash.Should().Equal(6, 7);
        first.CreatedAt.Should().Be(Now);
        first.ExpiresAt.Should().Be(Now.AddMinutes(20));
        first.UsedAt.Should().BeNull();
    }

    [Theory]
    [InlineData(0, true)]
    [InlineData(TimeSpan.TicksPerMinute * 20 - 1, true)]
    [InlineData(TimeSpan.TicksPerMinute * 20, false)]
    [InlineData(TimeSpan.TicksPerMinute * 20 + 1, false)]
    public void ResetTokenCanBeUsedOnlyBeforeExpiry(long elapsedTicks, bool expected)
    {
        var token = PasswordResetToken.Create(UserId, [1], Now);

        token.CanUse(Now.AddTicks(elapsedTicks)).Should().Be(expected);
    }

    [Fact]
    public void StoredSecretsDoNotChangeWhenTheCallerReusesItsBuffer()
    {
        byte[] buffer = [1, 2, 3];
        var factor = TotpFactor.Pending(UserId, buffer, Now);
        var code = AccountRecoveryCode.Create(UserId, buffer, Now);
        var token = PasswordResetToken.Create(UserId, buffer, Now);

        Array.Clear(buffer);

        factor.EncryptedSecret.Should().Equal(1, 2, 3);
        code.CodeHash.Should().Equal(1, 2, 3);
        token.TokenHash.Should().Equal(1, 2, 3);
    }
}
