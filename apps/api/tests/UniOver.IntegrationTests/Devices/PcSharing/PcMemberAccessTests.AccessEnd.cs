using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Devices.PcSharing;

public sealed partial class PcMemberAccessTests
{
    private static readonly string[] OnlyTheTv = ["module:tv"];

    [Theory]
    [InlineData("remove")]
    [InlineData("leave")]
    [InlineData("pause")]
    [InlineData("narrow")]
    [InlineData("time")]
    public async Task WhenTheAccessEnds_TheChannelClosesAndWhatWasHeldIsReleased(string how)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "screen", "power");
        await app.RunAsync(alice.Agent, "key", new { key = "ALT", action = "DOWN" }, member.Login.AccessToken);
        await app.RunAsync(alice.Agent, "click", new { button = "LEFT", action = "DOWN" }, member.Login.AccessToken);
        var (control, _) = await app.OpenChannelAsync(alice, member.Login.AccessToken);
        var (screen, _) = await app.OpenChannelAsync(alice, member.Login.AccessToken, control);

        using (var ended = await EndAsync(app, alice, member, how))
        {
            ended.IsSuccessStatusCode.Should().BeTrue();
        }

        var arrived = new[] { await alice.Agent.NextAsync(), await alice.Agent.NextAsync(), await alice.Agent.NextAsync(), await alice.Agent.NextAsync() };
        arrived.Where(m => TypeOf(m) == "pc.rtc.close.v1").Select(m => m.GetProperty("body").GetProperty("sessionId").GetGuid())
            .Should().BeEquivalentTo([control, screen]);
        arrived.Where(m => TypeOf(m) == "pc.key.v2").Should().ContainSingle()
            .Which.GetProperty("body").GetRawText().Should().Contain("ALT").And.Contain("UP");
        arrived.Where(m => TypeOf(m) == "pc.click.v1").Should().ContainSingle()
            .Which.GetProperty("body").GetRawText().Should().Contain("LEFT").And.Contain("UP");
        using var after = await app.SendAsync(
            HttpMethod.Post, $"/api/v1/pc/power?pcId={alice.Pc.Id}", member.Login.AccessToken, new { action = "LOCK" });
        after.IsSuccessStatusCode.Should().BeFalse();
        await app.NothingReachedAsync(alice);
    }

    [Theory]
    [InlineData("key", "pc.key.v2", "ALT")]
    [InlineData("click", "pc.click.v1", "LEFT")]
    public async Task AReleaseThePcNeverConfirmed_IsSentAgainWhenTheAccessEnds(string path, string type, string input)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "control");
        object Body(string action) => path == "key" ? new { key = input, action } : new { button = input, action };
        await app.RunAsync(alice.Agent, path, Body("DOWN"), member.Login.AccessToken);

        var releasing = app.App.SendAsync(HttpMethod.Post, $"{PcSharingApp.Prefix}/{path}", Body("UP"), member.Login.AccessToken);
        await alice.Agent.AnswerAsync("failed");
        using var released = await releasing.WaitAsync(FakeAgent.Patience, Ct);
        released.IsSuccessStatusCode.Should().BeFalse();

        using (var ended = await EndAsync(app, alice, member, "remove"))
        {
            ended.IsSuccessStatusCode.Should().BeTrue();
        }

        var again = await alice.Agent.NextAsync();
        TypeOf(again).Should().Be(type);
        again.GetProperty("body").GetRawText().Should().Contain(input).And.Contain("UP");
        await app.NothingReachedAsync(alice);
    }

    private static Task<HttpResponseMessage> EndAsync(
        TransportApp app, PcOwner owner, Identity.Guests.GuestSession member, string how) => how switch
        {
            "remove" => app.SendAsync(HttpMethod.Delete, PcSharingApp.PcUrl(owner.Pc.Id, $"members/{member.UserId}"), owner.Bearer),
            "leave" => app.SendAsync(HttpMethod.Delete, PcSharingApp.PcUrl(owner.Pc.Id, "membership"), member.Login.AccessToken),
            "narrow" => app.SendAsync(
                HttpMethod.Put, PcSharingApp.PcUrl(owner.Pc.Id, $"members/{member.UserId}"), owner.Bearer, PcSharingApp.Scopes("screen")),
            "pause" => app.SendAsync(HttpMethod.Post, $"/api/v1/identity/guests/{member.UserId}/pause", app.Login.AccessToken),
            "revoke" => app.SendAsync(HttpMethod.Post, $"/api/v1/identity/guests/{member.UserId}/revoke", app.Login.AccessToken),
            "module" => TakeTheModuleAsync(app, member),
            "time" => CloseTheHoursAsync(app, member),
            "pc" => app.SendAsync(HttpMethod.Post, $"/api/v1/devices/agents/{owner.Pc.Id}/revoke-own", owner.Bearer, new { }),
            _ => throw new ArgumentOutOfRangeException(nameof(how)),
        };

    /// <summary>The administrator takes the PC module from the account, with the passkey confirmation of a moment ago.</summary>
    internal static async Task<HttpResponseMessage> TakeTheModuleAsync(
        TransportApp app, Identity.Guests.GuestSession member, params string[] left)
    {
        var token = new JsonWebTokenHandler().ReadJsonWebToken(app.Login.AccessToken);
        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<IdentityDbContext>();
            db.StepUpConfirmations.Add(StepUpConfirmation.Create(
                Guid.Parse(token.Subject), Guid.Parse(token.GetClaim("sid").Value), StepUpActions.PermissionsChange,
                app.App.Time.GetUtcNow(), TimeSpan.FromMinutes(5)));
            await db.SaveChangesAsync(Ct);
        }

        return await app.SendAsync(
            HttpMethod.Put, $"/api/v1/identity/guests/{member.UserId}/permissions", app.Login.AccessToken,
            new { permissions = left.Length == 0 ? OnlyTheTv : left });
    }

    /// <summary>The person runs out of time: the hours of the PC, every day, are far from the hour it is now (ADR 0051).</summary>
    private static Task<HttpResponseMessage> CloseTheHoursAsync(TransportApp app, Identity.Guests.GuestSession member)
    {
        var hours = app.App.Time.GetUtcNow().Hour < 12 ? new { from = "20:00", to = "21:00" } : new { from = "02:00", to = "03:00" };
        var days = Enum.GetNames<DayOfWeek>().Select(day => new { day = day.ToLowerInvariant(), hours = new[] { hours } });
        return app.SendAsync(
            HttpMethod.Put, $"/api/v1/identity/guests/{member.UserId}/limits", app.Login.AccessToken,
            new { timeZone = "Etc/UTC", modules = new[] { new { module = "module:pc", days } } });
    }

    [Fact]
    public async Task RemovingThePc_ClosesTheChannelOfTheMemberBeforeTheConnection()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken);
        await app.RunAsync(alice.Agent, "key", new { key = "ALT", action = "DOWN" }, member.Login.AccessToken);
        var (control, _) = await app.OpenChannelAsync(alice, member.Login.AccessToken);

        using (var removed = await app.SendAsync(
            HttpMethod.Post, $"/api/v1/devices/agents/{alice.Pc.Id}/revoke-own", alice.Bearer, new { }))
        {
            removed.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        var arrived = new[] { await alice.Agent.NextAsync(), await alice.Agent.NextAsync() };
        arrived.Select(TypeOf).Should().BeEquivalentTo("pc.rtc.close.v1", "pc.key.v2");
        arrived.Single(m => TypeOf(m) == "pc.rtc.close.v1").GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(control);
        using var after = await app.SendAsync(
            HttpMethod.Post, $"/api/v1/pc/key?pcId={alice.Pc.Id}", member.Login.AccessToken, new { key = "ENTER" });
        after.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await app.StatusAsync(member.Login.AccessToken)).GetProperty("available").GetBoolean().Should().BeFalse();
    }

    [Theory]
    [InlineData("remove")]
    [InlineData("pause")]
    public async Task AKeyPressedWhileTheAccessEnds_IsReleased_AlsoWhenTheAppDropsTheRequest(string how)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken);
        using var dropped = new CancellationTokenSource();
        var pressing = app.App.SendAsync(
            HttpMethod.Post, $"{PcSharingApp.Prefix}/key?pcId={alice.Pc.Id}", new { key = "ALT", action = "DOWN" },
            member.Login.AccessToken, abandon: dropped.Token);
        TypeOf(await alice.Agent.NextAsync()).Should().Be("pc.key.v2");

        using (var ended = await EndAsync(app, alice, member, how))
        {
            ended.IsSuccessStatusCode.Should().BeTrue();
        }

        ShouldRelease(await alice.Agent.NextAsync());

        // The key may still be on its way when that release goes: the request that pressed it, on ending, releases it after.
        await dropped.CancelAsync();
        await FluentActions.Awaiting(() => pressing).Should().ThrowAsync<OperationCanceledException>();
        ShouldRelease(await alice.Agent.NextAsync());

        static void ShouldRelease(JsonElement message)
        {
            TypeOf(message).Should().Be("pc.key.v2");
            message.GetProperty("body").GetRawText().Should().Contain("ALT").And.Contain("UP");
        }
    }
}
