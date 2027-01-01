using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using UniOver.IntegrationTests.AgentProtocol;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.PrelogonAccess;

namespace UniOver.IntegrationTests.Devices.PrelogonAccess;

/// <summary>The two HTTP answers the app reads, against the file the page and the PC side are also tested with.</summary>
public sealed class PrelogonPhoneContractTests
{
    /// <summary>The <c>http</c> part of <c>contracts/agent/prelogon/vectors/phone.v1.json</c>.</summary>
    internal static JsonNode Http() => Read("prelogon", "vectors", "phone.v1.json")["http"]!;

    /// <summary>The body of the valid example of a message.</summary>
    internal static JsonNode ExampleBody(string type) => Read("examples", "valid", $"{type}.json")["body"]!;

    private static JsonNode Read(params string[] path) => JsonNode.Parse(
        File.ReadAllText(Path.Combine([OpenApiContractTests.RepositoryRoot(), "contracts", "agent", .. path])))!;

    [Fact]
    public async Task TheAnswers_AreWrittenAsTheSharedFileSays()
    {
        await using var factory = new EdgeFactory();
        var options = factory.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        void Same(object answer, JsonNode expected) =>
            JsonNode.DeepEquals(JsonSerializer.SerializeToNode(answer, options), expected).Should().BeTrue($"the app reads {expected}");

        var (http, offer, answer) = (Http(), ExampleBody("prelogon.offer.v1"), ExampleBody("prelogon.answer.v1"));

        Same(
            new PrelogonSessionResponse(
                answer["sessionId"]!.GetValue<Guid>(), answer["sdp"]!.GetValue<string>(), offer["token"]!.GetValue<string>()),
            http["session"]!);
        Same(new PrelogonApprovalResponse(true, null), http["accepted"]!);
        var refused = http["refused"]!.AsArray();
        refused.Should().NotBeEmpty();
        foreach (var each in refused)
        {
            Same(new PrelogonApprovalResponse(false, each!["reason"]!.GetValue<string>()), each);
        }
    }
}
