using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Devices.PcSharing;

public sealed partial class PcMemberAccessTests
{
    [Fact]
    public async Task ChangingTheScopes_AsksForTheConfirmationOnlyToGiveMore()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var url = PcSharingApp.PcUrl(alice.Pc.Id, $"members/{member.UserId}");
        var fresh = (await app.App.LoginAsync(alice.Session)).AccessToken;

        using (var wider = await app.SendAsync(HttpMethod.Put, url, fresh, PcSharingApp.Scopes("power", "screen")))
        {
            await wider.ShouldBeProblemAsync(HttpStatusCode.Forbidden, "step-up-required");
        }

        using (var narrower = await app.SendAsync(HttpMethod.Put, url, fresh, PcSharingApp.Scopes()))
        {
            narrower.StatusCode.Should().Be(HttpStatusCode.OK);
            (await DevicesApp.JsonAsync(narrower)).Texts("scopes").Should().Equal("control");
        }

        using (var confirmed = await app.SendAsync(HttpMethod.Put, url, alice.Bearer, PcSharingApp.Scopes("screen")))
        {
            confirmed.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using (var invalid = await app.SendAsync(HttpMethod.Put, url, alice.Bearer, PcSharingApp.Scopes("files")))
        {
            invalid.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        }

        using var stranger = await app.SendAsync(
            HttpMethod.Put, PcSharingApp.PcUrl(alice.Pc.Id, $"members/{Guid.NewGuid()}"), alice.Bearer, PcSharingApp.Scopes("screen"));
        stranger.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await app.ItemsAsync(alice.Bearer, alice.Pc.Id, "members")).Should().ContainSingle().Which.Texts("scopes").Should().Equal("control", "screen");
    }

    [Fact]
    public async Task TheOwnerSeesTheMembers_AndWhatEachOneDid()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var since = app.App.Time.GetUtcNow();
        var before = (await app.ItemsAsync(alice.Bearer, alice.Pc.Id, "members")).Should().ContainSingle().Subject;
        before.GetProperty("userId").GetGuid().Should().Be(member.UserId);
        before.GetProperty("displayName").GetString().Should().NotBeNullOrEmpty();
        before.GetProperty("since").GetDateTimeOffset().Should().Be(since);
        before.GetProperty("lastUsedAt").ValueKind.Should().Be(JsonValueKind.Null);

        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        await app.RunAsync(alice.Agent, "power", new { action = "LOCK" }, member.Login.AccessToken);
        (await app.ItemsAsync(alice.Bearer, alice.Pc.Id, "members")).Single()
            .GetProperty("lastUsedAt").GetDateTimeOffset().Should().Be(since.AddSeconds(1));

        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        using (var narrowed = await EndAsync(app, alice, member, "narrow"))
        {
            // From power to screen: it gives something, and Alice confirmed when she paired the PC.
            narrowed.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        using (await EndAsync(app, alice, member, "remove"))
        {
        }

        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        await app.ShareAsync(alice, member.Login.AccessToken);
        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        using (await EndAsync(app, alice, member, "leave"))
        {
        }

        var history = await app.ItemsAsync(alice.Bearer, alice.Pc.Id, "history");
        history.Select(h => h.GetProperty("action").GetString()).Should().ContainInOrder(
            "pc_member_left", "pc_share_accepted", "pc_member_removed", "pc_member_changed", "pc_lock", "pc_share_accepted");
        var lockLine = history.Single(h => h.GetProperty("action").GetString() == "pc_lock");
        lockLine.GetProperty("userId").GetGuid().Should().Be(member.UserId);
        lockLine.GetProperty("displayName").GetString().Should().Be(before.GetProperty("displayName").GetString());
        var removal = history.Single(h => h.GetProperty("action").GetString() == "pc_member_removed");
        removal.GetProperty("userId").GetGuid().Should().Be(alice.Session.UserId);
        removal.GetProperty("memberId").GetGuid().Should().Be(member.UserId);
        history.Should().OnlyContain(h => !h.GetRawText().Contains("secret"));
    }
}
