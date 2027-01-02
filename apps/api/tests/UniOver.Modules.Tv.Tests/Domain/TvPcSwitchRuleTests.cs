using System.Security.Cryptography;
using System.Text;
using AwesomeAssertions;
using UniOver.Modules.Tv.Features.Tvs;

namespace UniOver.Modules.Tv.Tests.Domain;

public sealed class TvPcSwitchRuleTests
{
    private static string IdOf(string basis) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes("uniover-nearby:" + basis)))[..16];

    [Theory]
    [InlineData("address:android:192.168.0.20", "192.168.0.20", true)]
    [InlineData("android:192.168.0.20", "192.168.0.20", true)]
    [InlineData("address:android:192.168.0.20", "192.168.0.77", true)]
    [InlineData("android:aa:bb:cc:dd:ee:ff", "192.168.0.20", false)]
    [InlineData("android:aa:bb:cc:dd:ee:ff", null, true)]
    [InlineData("android:aa:bb:cc:dd:ee:ff", "tv.local", true)]
    [InlineData("android:aa:bb:cc:dd:ee:ff", "fe80::1", true)]
    public void AnIdMadeFromAnAddress_OrOneThatCannotBeTold_IsNoIdentity(string basis, string? host, bool expected) =>
        TvPcSwitch.MayBeAnAddress(IdOf(basis), "android", host).Should().Be(expected);

    [Theory]
    [InlineData(30, 1, true)]
    [InlineData(3600, 1440, true)]
    [InlineData(29, 10, false)]
    [InlineData(3601, 10, false)]
    [InlineData(120, 0, false)]
    [InlineData(120, 1441, false)]
    public void TheTimesOfTheSwitch_HaveLimits(int lostSeconds, int restMinutes, bool valid) =>
        TvModuleOptions.IsValid(new TvModuleOptions { PcLostSeconds = lostSeconds, PcSwitchRestMinutes = restMinutes }).Should().Be(valid);
}
