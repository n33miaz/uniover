using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.PhoneAccess;
using UniOver.Modules.Tv.Ports;

namespace UniOver.IntegrationTests.Tv;

/// <summary>A PC that is connected but silent gets nothing, so the delivery is not used up (ADR 0062).</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvPhoneAccessStalledTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Put_ThatAMutePcDidNotReceive_CanBeSentAgainWhenItRecovers()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await TvSharedPc.ConnectAsync(app, scene.Pc, [.. TvPhoneAccessScene.Capable, "transport.keepalive.v1"]);
        var transfer = await scene.OpenAsync(agent);
        app.Time.Advance(TimeSpan.FromSeconds(36));

        await TvPhoneAccessScene.StatusAsync(scene.PutAsync(transfer), "offline");
        (await scene.RowsAsync()).Should().ContainSingle().Which.Should()
            .Match<TvPhoneAccess>(a => a.TransferId == transfer && !a.MayHold);

        await agent.SendTextAsync(agent.Envelope("agent.keepalive.v1", new JsonObject()));
        var health = app.Services.GetRequiredService<UniOver.Modules.Devices.Features.Agents.AgentHealth>();
        await TvApp.WaitUntilAsync(() => !health.IsUnresponsive(scene.Pc.Slug), "the PC is heard again");
        var request = scene.PutAsync(transfer);
        var put = await TvPhoneAccessScene.ReceiveAsync(agent, "tv.access.put.v1");
        put.GetProperty("body").GetProperty("transferId").GetGuid().Should().Be(transfer);
        await TvApp.ReplyAsync(agent, put);

        await TvPhoneAccessScene.StatusAsync(request, "ok");
        (await scene.RowsAsync()).Should().ContainSingle().Which.Should()
            .Match<TvPhoneAccess>(a => a.TransferId == null && a.MayHold && a.ProvenAt != null);
    }

    [Fact]
    public async Task Put_ThatStalled_IsNotGivenBack_WhenAnotherDeliveryBegan()
    {
        var sender = new StallingSender();
        await using var app = await StartAsync(sender);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await scene.ConnectAsync();
        var transfer = await scene.OpenAsync(agent);
        TvPhoneAccess? newer = null;
        sender.Meanwhile = async () =>
        {
            app.Time.Advance(TimeSpan.FromSeconds(1));
            newer = await scene.AddRowAsync(mayHold: false);
        };

        await TvPhoneAccessScene.StatusAsync(scene.PutAsync(transfer), "offline");

        (await scene.RowsAsync()).Should().ContainSingle().Which.Id.Should().Be(newer!.Id);
    }

    [Fact]
    public async Task Put_ThatStalled_IsNotGivenBack_WhenThePermissionHasToBeDropped()
    {
        var sender = new StallingSender();
        await using var app = await StartAsync(sender);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await scene.ConnectAsync();
        var transfer = await scene.OpenAsync(agent);
        sender.Meanwhile = async () =>
        {
            await using var db = app.Db();
            await PhoneAccessRows.QueueDropAsync(db.TvPhoneAccess, app.Time.GetUtcNow(), Ct);
        };

        await TvPhoneAccessScene.StatusAsync(scene.PutAsync(transfer), "offline");

        (await scene.RowsAsync()).Should().ContainSingle().Which.Should()
            .Match<TvPhoneAccess>(a => a.TransferId == null && a.MayHold && a.DropAt != null);
    }

    [Fact]
    public async Task Put_ThatStalled_IsNotGivenBack_WhenTheTimeOfTheDeliveryEnded()
    {
        var sender = new StallingSender();
        await using var app = await StartAsync(sender);
        var scene = await TvPhoneAccessScene.SetAsync(app);
        await using var agent = await scene.ConnectAsync();
        var transfer = await scene.OpenAsync(agent);
        sender.Meanwhile = () =>
        {
            app.Time.Advance(BeginPhoneAccessHandler.Abandoned + TimeSpan.FromSeconds(1));
            return Task.CompletedTask;
        };

        await TvPhoneAccessScene.StatusAsync(scene.PutAsync(transfer), "offline");

        (await scene.RowsAsync()).Should().BeEmpty();
    }

    private Task<TvApp> StartAsync(StallingSender sender) => TvApp.StartAsync(postgres, new TvAppOptions
    {
        ConfigureServices = services => services.AddSingleton<ITvCommandSender>(provider =>
        {
            sender.Inner = ActivatorUtilities.CreateInstance<DevicesGatewayCommandSender>(provider);
            return sender;
        }),
    });

    /// <summary>Answers the <c>put</c> as the gateway does for a mute PC, after what happens meanwhile.</summary>
    private sealed class StallingSender : ITvCommandSender
    {
        public DevicesGatewayCommandSender? Inner { get; set; }

        public Func<Task>? Meanwhile { get; set; }

        public async Task<TvSendOutcome> RequestAsync(string agentId, TvMessage message, TimeSpan timeout, CancellationToken cancellationToken)
        {
            if (message.Type != "tv.access.put.v1")
            {
                return await Inner!.RequestAsync(agentId, message, timeout, cancellationToken);
            }

            await Meanwhile!();
            return TvSendOutcome.Failed(TvSendStatus.AgentOffline, AgentErrors.StalledCode);
        }

        public Task<TvSendOutcome> PostAsync(string agentId, TvMessage message, CancellationToken cancellationToken) =>
            Inner!.PostAsync(agentId, message, cancellationToken);
    }
}
