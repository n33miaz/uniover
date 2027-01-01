using System.Text.Json;
using AwesomeAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Agents;

namespace UniOver.Modules.Devices.Tests.Transport;

/// <summary>
/// The id of a touch reaches the agent that does it once, whichever instance carries the command. The instance that replaces another
/// does not know yet what the agent declares: it asks the <c>hello</c> of the new session, and never guesses.
/// </summary>
public sealed class OneTouchDeliveryTests
{
    private const string Agent = "pc-casa";
    private const string Operation = "0192f1e47b3a7c2e";
    private const string Once = "command.once.v1";

    private static OutboundMessage Key(string? operation = Operation) =>
        new("tv.key.v2", JsonSerializer.SerializeToElement(new { key = "VOLUME_UP" }), OperationId: operation) { OperationCapability = Once };

    private static AgentGateway Gateway(RestartRig rig) => new(
        rig.Connections, rig.Factory, rig.Correlator, rig.Options, rig.Time, NullLogger<AgentGateway>.Instance);

    private static JsonElement Only(RecordingSession session) =>
        JsonDocument.Parse(session.Sent.Should().ContainSingle().Subject).RootElement;

    private static async Task AnswerAsync(RestartRig rig, Task<UniOver.SharedKernel.Result<AgentReply>> request, JsonElement sent)
    {
        var id = sent.GetProperty("id").GetGuid();
        rig.Correlator.TryComplete(Agent, id, new AgentReply(id, true, null)).Should().BeTrue();
        (await request.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken)).IsSuccess.Should().BeTrue();
    }

    [Theory]
    [InlineData(Once, Operation, Operation)]
    [InlineData("tv.remote", Operation, null)]
    [InlineData(Once, null, null)]
    public async Task TheIdGoesOnlyWhenThereIsOne_AndTheAgentDeclaresIt(string declared, string? operation, string? expected)
    {
        var rig = new RestartRig();
        var session = rig.Connect(Agent, declared);

        var request = Gateway(rig).RequestAsync(Agent, Key(operation), TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        await RestartRig.SettleAsync();

        var sent = Only(session);
        (sent.TryGetProperty("operationId", out var id) ? id.GetString() : null).Should().Be(expected, "an older agent refuses a field it does not know");
        await AnswerAsync(rig, request, sent);
    }

    [Fact]
    public async Task TheSameTouchThroughTwoInstances_CarriesTheSameIdInTwoCommands()
    {
        var (before, after) = (new RestartRig(), new RestartRig());
        var (first, second) = (before.Connect(Agent, Once), after.Connect(Agent, Once));

        var one = Gateway(before).RequestAsync(Agent, Key(), TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        var two = Gateway(after).RequestAsync(Agent, Key(), TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        await RestartRig.SettleAsync();

        var (a, b) = (Only(first), Only(second));
        b.GetProperty("operationId").GetString().Should().Be(a.GetProperty("operationId").GetString());
        b.GetProperty("id").GetGuid().Should().NotBe(a.GetProperty("id").GetGuid(), "each one waits for its own answer");
        await AnswerAsync(before, one, a);
        await AnswerAsync(after, two, b);
    }

    [Fact]
    public async Task OnTheNextInstance_TheCommandWaitsForTheHelloToKnowIfTheIdMayGo()
    {
        var rig = new RestartRig();
        var request = Gateway(rig).RequestAsync(Agent, Key(), TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        await RestartRig.SettleAsync();
        var session = new RecordingSession(Agent);
        rig.Connections.Attach(session, rig.Time.GetUtcNow());
        await RestartRig.SettleAsync();
        session.Sent.Should().BeEmpty("without the hello nobody knows whether the agent takes the id");

        rig.Connections.RecordHello(session, "1.0.0", [Once], rig.Time.GetUtcNow());
        rig.Time.Advance(AgentConnections.HelloPoll);
        await RestartRig.SettleAsync();

        var sent = Only(session);
        sent.GetProperty("operationId").GetString().Should().Be(Operation);
        sent.GetProperty("ts").GetDateTimeOffset().Should().Be(rig.Time.GetUtcNow(), "the age of the key counts from when it leaves");
        await AnswerAsync(rig, request, sent);
    }

    [Fact]
    public async Task AnAgentThatSaysNothing_StillGetsTheCommand_WithoutTheId()
    {
        var rig = new RestartRig();
        var session = new RecordingSession(Agent);
        rig.Connections.Attach(session, rig.Time.GetUtcNow());
        var request = Gateway(rig).RequestAsync(Agent, Key(), TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        for (var waited = TimeSpan.Zero; waited <= AgentGateway.HelloWait; waited += AgentConnections.HelloPoll)
        {
            await RestartRig.SettleAsync();
            rig.Time.Advance(AgentConnections.HelloPoll);
        }

        await RestartRig.SettleAsync();
        var sent = Only(session);
        sent.TryGetProperty("operationId", out _).Should().BeFalse();
        await AnswerAsync(rig, request, sent);
    }

    [Fact]
    public async Task ACommandWithoutAnId_NeverWaitsForTheHello()
    {
        var rig = new RestartRig();
        var session = new RecordingSession(Agent);
        rig.Connections.Attach(session, rig.Time.GetUtcNow());

        var request = Gateway(rig).RequestAsync(Agent, Key(operation: null), TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        await RestartRig.SettleAsync();

        await AnswerAsync(rig, request, Only(session));
    }
}
