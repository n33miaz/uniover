using AwesomeAssertions;
using UniOver.Modules.Shopping.Domain;

namespace UniOver.Modules.Shopping.Tests.Domain;

public sealed class ShoppingEntitiesTests
{
    private static readonly DateTimeOffset Expiry = new(2026, 3, 10, 12, 0, 0, TimeSpan.Zero);

    [Theory]
    [InlineData(-1, true)]
    [InlineData(0, false)]
    [InlineData(1, false)]
    public void Invite_IsPendingOnlyBeforeTheExpiryInstant(long ticksFromExpiry, bool expected)
    {
        var invite = new ShoppingGroupInvite { ExpiresAt = Expiry };

        invite.IsPendingAt(Expiry.AddTicks(ticksFromExpiry)).Should().Be(expected);
    }

    [Fact]
    public void Invite_ComparesInstantsAcrossOffsets()
    {
        var invite = new ShoppingGroupInvite { ExpiresAt = Expiry };
        var oneMinuteBefore = Expiry.AddMinutes(-1).ToOffset(TimeSpan.FromHours(3));
        var oneMinuteAfter = Expiry.AddMinutes(1).ToOffset(TimeSpan.FromHours(-3));

        invite.IsPendingAt(oneMinuteBefore).Should().BeTrue();
        invite.IsPendingAt(oneMinuteAfter).Should().BeFalse();
    }

    [Fact]
    public void Invite_AlreadyUsed_IsNotPending()
    {
        var invite = new ShoppingGroupInvite { ExpiresAt = Expiry, UsedAt = Expiry.AddDays(-1) };

        invite.IsPendingAt(Expiry.AddHours(-1)).Should().BeFalse();
    }

    [Fact]
    public void Invite_Revoked_IsNotPending()
    {
        var invite = new ShoppingGroupInvite { ExpiresAt = Expiry, RevokedAt = Expiry.AddDays(-1) };

        invite.IsPendingAt(Expiry.AddHours(-1)).Should().BeFalse();
    }

    [Fact]
    public void Invite_WithoutAnExpiry_IsNotPending()
    {
        var invite = new ShoppingGroupInvite();

        invite.IsPendingAt(Expiry).Should().BeFalse();
    }

    [Fact]
    public void Purchase_StartsOpenFromTheHouseListAndNotYetPaid()
    {
        var purchase = new ShoppingPurchase();

        purchase.Status.Should().Be(ShoppingPurchase.Open);
        purchase.FromList.Should().BeTrue();
        purchase.TotalPaid.Should().BeNull();
        purchase.ClosedAt.Should().BeNull();
        purchase.DeletedAt.Should().BeNull();
    }

    [Fact]
    public void PurchaseStatuses_KeepTheirStoredValues()
    {
        ShoppingPurchase.Open.Should().Be("open");
        ShoppingPurchase.Closed.Should().Be("closed");
    }
}
