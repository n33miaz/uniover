using System.Globalization;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Tvs;

namespace UniOver.IntegrationTests.Tv;

/// <summary>What a TV keeps in <c>tv.shortcuts</c> is bounded, in rows and in icon bytes, whatever its PC reports.</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvShortcutsLimitTests(PostgresFixture postgres)
{
    private const int IconBytes = 120;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static byte[] Png()
    {
        var data = new byte[IconBytes];
        new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A }.CopyTo(data, 0);
        return data;
    }

    private static Task<TvApp> StartAsync(PostgresFixture postgres, string setting, int value) => TvApp.StartAsync(
        postgres,
        new TvAppOptions
        {
            Settings = new Dictionary<string, string?> { [$"Modules:Tv:{setting}"] = value.ToString(CultureInfo.InvariantCulture) },
        });

    private static async Task ReportAsync(TvApp app, FakeAgent agent, Guid tvId, params string[] packages)
    {
        var apps = new JsonArray([.. packages.Select(package => (JsonNode)new JsonObject
        {
            ["package"] = package,
            ["label"] = "Filmes",
            ["icon"] = new JsonObject { ["mime"] = "image/png", ["data"] = Convert.ToBase64String(Png()) },
        })]);
        await agent.SendTextAsync(agent.Envelope("tv.apps.v2", new JsonObject { ["apps"] = apps, ["at"] = "2026-10-20T12:00:00Z" }));
        await TvApp.WaitUntilAsync(
            async () =>
            {
                await using var db = app.Db();
                return await db.Shortcuts.CountAsync(s => s.TvId == tvId && packages.Contains(s.Package), Ct) == packages.Length;
            },
            packages[0]);
    }

    private static async Task<List<Shortcut>> StoredAsync(TvApp app, Guid tvId)
    {
        await using var db = app.Db();
        return await db.Shortcuts.AsNoTracking().Where(s => s.TvId == tvId).OrderBy(s => s.Package).ToListAsync(Ct);
    }

    [Theory]
    [InlineData("ShortcutsPerTv", 4)]
    [InlineData("ShortcutIconBytesPerTv", 4 * IconBytes)]
    public async Task ReportsOfNewPackages_DropWhatLeftTheTv_ButNeverWhatThePersonChose(string setting, int value)
    {
        await using var app = await StartAsync(postgres, setting, value);
        await using var agent = await app.ConnectAndWaitAsync();
        var house = await TvRouteOwnership.HouseTvAsync(app);
        await ReportAsync(app, agent, house, "com.exemplo.a", "com.exemplo.b");
        await using (var db = app.Db())
        {
            var chosen = await db.Shortcuts.Where(s => s.TvId == house).OrderBy(s => s.Package).ToListAsync(Ct);
            chosen[0].SetCustomLabel("Cinema", app.Time.GetUtcNow());
            chosen[1].SetEnabled(false, app.Time.GetUtcNow());
            await db.SaveChangesAsync(Ct);
        }

        await ReportAsync(app, agent, house, "com.exemplo.c", "com.exemplo.d");
        await ReportAsync(app, agent, house, "com.exemplo.e", "com.exemplo.f");

        (await StoredAsync(app, house)).Select(s => s.Package)
            .Should().Equal("com.exemplo.a", "com.exemplo.b", "com.exemplo.e", "com.exemplo.f");
    }

    [Fact]
    public async Task KeepingIconsWithoutATransaction_FailsClearly()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions());
        await using var scope = app.Services.CreateAsyncScope();
        var icons = scope.ServiceProvider.GetRequiredService<TvAppIcons>();

        var keepNew = () => icons.KeepNewAsync(Guid.NewGuid(), Guid.NewGuid(), ["com.exemplo.a"], Ct);
        var keepLacking = () => icons.KeepLackingAsync(Guid.NewGuid(), Guid.NewGuid(), Ct);

        await keepNew.Should().ThrowAsync<InvalidOperationException>().WithMessage("*transaction*");
        await keepLacking.Should().ThrowAsync<InvalidOperationException>().WithMessage("*transaction*");
    }
}
