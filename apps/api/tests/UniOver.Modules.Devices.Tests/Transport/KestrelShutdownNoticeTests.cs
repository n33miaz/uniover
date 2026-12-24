using System.Diagnostics;
using System.Net.WebSockets;
using System.Security.Claims;
using AwesomeAssertions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Transport.WebSocket;

namespace UniOver.Modules.Devices.Tests.Transport;

/// <summary>
/// O desligamento inteiro, na ordem do host de verdade (Kestrel, soquete real): o quadro de fechamento chega ao agente antes de a
/// conexão cair, com folga dentro do prazo do host. O que não chega a ele numa troca de instância se perdeu no caminho até lá.
/// </summary>
public sealed class KestrelShutdownNoticeTests
{
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(20);

    [Theory]
    [InlineData("transport.restart.v1", 4411, "server-restart")]
    [InlineData("transport.keepalive.v1", 1012, "service_restart")]
    public async Task StoppingTheHost_SendsTheCloseFrame_BeforeTheConnectionGoes(string capability, int status, string reason)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        timeout.CancelAfter(Patience);
        var rig = new RestartRig();
        await using var app = Build(rig);
        await app.StartAsync(timeout.Token);
        using var agent = new ClientWebSocket();
        await agent.ConnectAsync(AddressOf(app), timeout.Token);
        while (!rig.Connections.TryGet("pc-casa", out _))
        {
            await Task.Delay(10, timeout.Token);
        }

        rig.Connections.TryGet("pc-casa", out var session).Should().BeTrue();
        rig.Connections.RecordHello(session, "1.0.0", [capability], rig.Time.GetUtcNow());

        var clock = Stopwatch.StartNew();
        var stopping = app.StopAsync(timeout.Token);
        var received = await agent.ReceiveAsync(new byte[1024], timeout.Token);

        received.MessageType.Should().Be(WebSocketMessageType.Close);
        ((int)received.CloseStatus!.Value).Should().Be(status);
        received.CloseStatusDescription.Should().Be(reason);
        clock.Elapsed.Should().BeLessThan(TimeSpan.FromSeconds(5), "o aviso sai na hora, não no fim do prazo do host");
        await agent.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "ok", timeout.Token);
        await stopping;
    }

    private static WebApplication Build(RestartRig rig)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Services.AddSingleton(rig.Options);
        builder.Services.AddSingleton<WebSocketAgentTransport>();
        builder.Services.AddSingleton<IHostedService>(services => new AgentTransportListener(
            [services.GetRequiredService<WebSocketAgentTransport>()],
            rig.Hub,
            services.GetRequiredService<IHostApplicationLifetime>(),
            NullLogger<AgentTransportListener>.Instance));
        var app = builder.Build();
        app.UseWebSockets();
        app.Run(context =>
        {
            context.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(DeviceAuth.SlugClaim, "pc-casa")], "teste"));
            return app.Services.GetRequiredService<WebSocketAgentTransport>().HandleAsync(context);
        });
        return app;
    }

    private static Uri AddressOf(WebApplication app)
    {
        var address = new Uri(app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.First());
        return new Uri($"ws://{address.Host}:{address.Port}/");
    }
}
