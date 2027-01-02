using System.Net;
using AwesomeAssertions;

namespace UniOver.IntegrationTests.Devices.RemoteIce;

public sealed partial class RemoteIceTests
{
    // ---- limits ----

    [Theory]
    [InlineData(23, HttpStatusCode.TooManyRequests)]
    [InlineData(25, HttpStatusCode.OK)]
    public async Task TheAccountHasALimitInADay(int hoursAgo, HttpStatusCode expected)
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, ("PerAccountPerDay", "2"));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        await SeedIssuedAsync(app, 2, TimeSpan.FromHours(hoursAgo), await OwnerIdAsync(app));

        using var response = await AskAsync(app);

        response.StatusCode.Should().Be(expected);
        provider.Issues.Count().Should().Be(expected == HttpStatusCode.OK ? 1 : 0);
    }

    [Theory]
    [InlineData(930, HttpStatusCode.OK)]
    [InlineData(929, HttpStatusCode.TooManyRequests)]
    public async Task KeysAliveHaveALimit_AndAnExpiredOneFreesItsPlace(int secondsAgo, HttpStatusCode expected)
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, ("Concurrent", "1"));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        await SeedIssuedAsync(app, 1, TimeSpan.FromSeconds(secondsAgo), await OwnerIdAsync(app));

        using var response = await AskAsync(app);

        response.StatusCode.Should().Be(expected);
    }

    [Fact]
    public async Task ACancelledKeyFreesItsPlace()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, ("Concurrent", "1"));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        var channel = await OpenChannelAsync(app, agent, replacing: true, grant: await GrantAsync(app));
        using (var full = await AskAsync(app))
        {
            await ShouldRefuseAsync(full, HttpStatusCode.TooManyRequests, "remote-ice-quota");
        }

        await CloseAsync(app, agent, channel);
        await WaitForRevokedAsync(app, 1);

        using var next = await AskAsync(app);
        next.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Theory]
    [InlineData("36", 30, HttpStatusCode.OK)]
    [InlineData("35", 30, HttpStatusCode.TooManyRequests)]
    [InlineData("35", 31, HttpStatusCode.OK)]
    [InlineData("0", 31, HttpStatusCode.TooManyRequests)]
    public async Task TheCeilingCountsTheKeysOfEveryAccount_ForThirtyOneDays(string gigabytes, int daysAgo, HttpStatusCode expected)
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, ("MonthlyGigabytes", gigabytes));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        await SeedIssuedAsync(app, 2, TimeSpan.FromDays(daysAgo));

        using var response = await AskAsync(app);

        response.StatusCode.Should().Be(expected);
        provider.Issues.Count().Should().Be(expected == HttpStatusCode.OK ? 1 : 0);
    }

    [Fact]
    public async Task RequestsAtTheSameTime_NeverShareTheLastPlace()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, ("MonthlyGigabytes", "12"));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);

        var responses = await Task.WhenAll(Enumerable.Range(0, 6).Select(_ => AskAsync(app)));

        responses.Count(r => r.StatusCode == HttpStatusCode.OK).Should().Be(1);
        responses.Count(r => r.StatusCode == HttpStatusCode.TooManyRequests).Should().Be(5);
        provider.Issues.Should().ContainSingle();
        foreach (var response in responses)
        {
            response.Dispose();
        }
    }
}
