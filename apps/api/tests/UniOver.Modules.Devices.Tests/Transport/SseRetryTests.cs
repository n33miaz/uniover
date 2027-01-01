using AwesomeAssertions;
using Microsoft.AspNetCore.Http;
using UniOver.BuildingBlocks.Web;

namespace UniOver.Modules.Devices.Tests.Transport;

public sealed class SseRetryTests
{
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(5);

    /// <summary>Response body that reports when a whole event was flushed, so the stream is only stopped after it.</summary>
    private sealed class EventSignalBody : MemoryStream
    {
        private readonly TaskCompletionSource _eventFlushed = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public Task EventFlushed => _eventFlushed.Task;

        public string Text => System.Text.Encoding.UTF8.GetString(ToArray());

        public override Task FlushAsync(CancellationToken cancellationToken)
        {
            var text = Text;
            if (text.Contains("data: ", StringComparison.Ordinal) && text.EndsWith("\n\n", StringComparison.Ordinal))
            {
                _eventFlushed.TrySetResult();
            }

            return base.FlushAsync(cancellationToken);
        }
    }

    private static async Task<string> RunAsync(SseStreamOptions options, int publish)
    {
        var broadcaster = new SseBroadcaster<int>(options);
        using var subscription = broadcaster.Subscribe("dono");
        var context = new DefaultHttpContext();
        using var body = new EventSignalBody();
        context.Response.Body = body;
        using var stopping = new CancellationTokenSource();

        var streaming = SseResults.Stream(subscription, options, TimeProvider.System, stopping.Token).ExecuteAsync(context);
        broadcaster.Publish(new SseMessage<int>("teste", publish));

        await body.EventFlushed.WaitAsync(Patience, TestContext.Current.CancellationToken);
        await stopping.CancelAsync();
        await streaming.WaitAsync(Patience, TestContext.Current.CancellationToken);
        return body.Text;
    }

    [Fact]
    public async Task TheStreamTellsTheBrowserHowSoonToReopen_BeforeAnyEvent()
    {
        var text = await RunAsync(new SseStreamOptions(), publish: 7);

        text.Should().StartWith("retry: 1000\n\n").And.Contain("event: teste\ndata: 7\n\n");
    }

    [Fact]
    public async Task ZeroRetry_SendsNoRetryField()
    {
        var text = await RunAsync(new SseStreamOptions { RetryMilliseconds = 0 }, publish: 7);

        text.Should().NotContain("retry:").And.StartWith("event: teste");
    }

    [Fact]
    public void TheRetryDefaultIsShort_AndANegativeValueIsRefused()
    {
        new SseStreamOptions().RetryMilliseconds.Should().Be(1000);
        new SseStreamOptions { RetryMilliseconds = -1 }.IsValid().Should().BeFalse();
    }
}
