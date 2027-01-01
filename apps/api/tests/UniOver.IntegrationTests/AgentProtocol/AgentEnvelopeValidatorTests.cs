using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.SharedKernel;

namespace UniOver.IntegrationTests.AgentProtocol;

/// <summary>Paridade do validador C# com os exemplos de <c>contracts/agent</c> (os mesmos que o ajv confere).</summary>
public class AgentEnvelopeValidatorTests
{
    private static readonly AgentEnvelopeValidator Validator = new();

    private static string ExamplesDirectory(string kind) =>
        Path.Combine(OpenApiContractTests.RepositoryRoot(), "contracts", "agent", "examples", kind);

    public static TheoryData<string> ValidExamples() => Examples("valid");

    public static TheoryData<string> InvalidExamples() => Examples("invalid");

    private static TheoryData<string> Examples(string kind)
    {
        var data = new TheoryData<string>();
        foreach (var file in Directory.GetFiles(ExamplesDirectory(kind), "*.json").Order(StringComparer.Ordinal))
        {
            data.Add(Path.GetFileName(file));
        }

        return data;
    }

    private static byte[] Read(string kind, string file) => File.ReadAllBytes(Path.Combine(ExamplesDirectory(kind), file));

    private static byte[] Valid(string type = "tv.key.v1") => Read("valid", $"{type}.json");

    /// <summary>Altera o exemplo válido e devolve o JSON resultante.</summary>
    private static byte[] Mutate(string type, Action<JsonObject> change)
    {
        var node = JsonNode.Parse(Valid(type))!.AsObject();
        change(node);
        return Encoding.UTF8.GetBytes(node.ToJsonString());
    }

    [Theory]
    [MemberData(nameof(ValidExamples))]
    public void Accepts_EveryValidExample(string file)
    {
        var result = Validator.Validate(Read("valid", file));

        result.IsSuccess.Should().BeTrue(result.IsFailure ? result.Error.Message : string.Empty);
        // Mais de um exemplo do mesmo tipo: <type>--<caso>.json.
        result.Value.Type.Should().Be(Path.GetFileNameWithoutExtension(file).Split("--")[0]);
    }

    [Theory]
    [MemberData(nameof(InvalidExamples))]
    public void Rejects_EveryInvalidExample(string file)
    {
        var result = Validator.Validate(Read("invalid", file));

        result.IsFailure.Should().BeTrue();
    }

    [Fact]
    public void Accepts_ReturnsTheTypedEnvelopeFields()
    {
        var result = Validator.Validate(Valid("command.result.v1"));

        var envelope = result.Value;
        envelope.Source.Should().Be("agent:pc-casa");
        envelope.Target.Should().Be("api");
        envelope.CorrelationId.Should().NotBeNull();
        envelope.Timestamp.Offset.Should().Be(TimeSpan.Zero);
        envelope.Body.GetProperty("ok").GetBoolean().Should().BeFalse();
    }

    [Fact]
    public void Accepts_OptionalKeepaliveLoopLag()
    {
        var json = Mutate("agent.keepalive.v1", n => n["body"]!["loopLagMs"] = 42);

        var result = Validator.Validate(json);

        result.IsSuccess.Should().BeTrue();
        result.Value.Body.GetProperty("loopLagMs").GetInt32().Should().Be(42);
    }

    [Theory]
    [InlineData(-1)]
    [InlineData(600001)]
    public void Rejects_KeepaliveLoopLagOutsideTheContract(int loopLagMs)
    {
        var json = Mutate("agent.keepalive.v1", n => n["body"]!["loopLagMs"] = loopLagMs);

        Validator.Validate(json).Error.Code.Should().Be(AgentEnvelopeValidator.SchemaViolation);
    }

    [Theory]
    [InlineData(-1L)]
    [InlineData(315360001L)]
    public void Rejects_HelloUptimeOutsideTheContract(long uptimeSeconds)
    {
        var json = Mutate("agent.hello.v1", n => n["body"]!["uptimeSeconds"] = uptimeSeconds);

        Validator.Validate(json).Error.Code.Should().Be(AgentEnvelopeValidator.SchemaViolation);
    }

    [Fact]
    public void Accepts_HelloWithoutUptime_FromAnAgentThatDoesNotSendIt()
    {
        var json = Mutate("agent.hello.v1", n => n["body"]!.AsObject().Remove("uptimeSeconds"));

        Validator.Validate(json).IsSuccess.Should().BeTrue();
    }

    [Theory]
    [InlineData("none", true)]
    [InlineData("pin", true)]
    [InlineData("password", true)]
    [InlineData("usb", true)]
    [InlineData("unknown", true)]
    [InlineData("111111-222222-333333", false)]
    [InlineData("", false)]
    public void HelloStartupProtector_IsOneOfTheListedValues(string value, bool valid)
    {
        var json = Mutate("agent.hello.v1", n => n["body"]!["startupProtector"] = value);

        Validator.Validate(json).IsSuccess.Should().Be(valid);
    }

    [Fact]
    public void Rejects_UnknownType_WithItsOwnCode()
    {
        var json = Mutate("tv.key.v1", n => n["type"] = "tv.dance.v1");

        var result = Validator.Validate(json);

        result.Error.Code.Should().Be(AgentEnvelopeValidator.UnknownType);
    }

    [Theory]
    [InlineData(2)]
    [InlineData(0)]
    public void Rejects_UnsupportedEnvelopeVersion(int version)
    {
        var json = Mutate("tv.key.v1", n => n["v"] = version);

        var result = Validator.Validate(json);

        result.Error.Code.Should().Be(AgentEnvelopeValidator.UnsupportedVersion);
    }

    [Fact]
    public void Rejects_ExtraEnvelopeField()
    {
        var json = Mutate("tv.key.v1", n => n["extra"] = true);

        Validator.Validate(json).Error.Code.Should().Be(AgentEnvelopeValidator.SchemaViolation);
    }

    [Theory]
    [InlineData("pc.key.v1", "browser")]
    [InlineData("pc.key.v2", "spotify")]
    [InlineData("pc.text.v1", "vlc")]
    [InlineData("pc.text.v2", "browser")]
    public void Accepts_TheProgramThatMustBeInFront_OnKeyAndText(string type, string target)
    {
        var json = Mutate(type, n => n["body"]!["target"] = target);

        Validator.Validate(json).IsSuccess.Should().BeTrue();
    }

    [Theory]
    [InlineData("pc.key.v1", "youtube")]
    [InlineData("pc.text.v2", "")]
    [InlineData("pc.media.v1", "spotify")]
    [InlineData("pc.click.v1", "browser")]
    public void Rejects_AProgramOutsideTheList_OrOnAMessageThatHasNoProgram(string type, string target)
    {
        var json = Mutate(type, n => n["body"]!["target"] = target);

        Validator.Validate(json).Error.Code.Should().Be(AgentEnvelopeValidator.SchemaViolation);
    }

    [Theory]
    [InlineData("tv.discovery.v1")]
    [InlineData("tv.select.v1")]
    [InlineData("tv.pair.v1")]
    [InlineData("tv.permission.request.v1")]
    public void Rejects_ATvIdThatEndsWithALineBreak(string type)
    {
        var json = Mutate(type, n =>
        {
            if (type == "tv.discovery.v1")
            {
                n["body"]!["tvs"]![0]!["id"] = "a1b2c3d4e5f60718\n";
            }
            else
            {
                n["body"]!["tvId"] = "a1b2c3d4e5f60718\n";
            }
        });

        Validator.Validate(json).Error.Code.Should().Be(AgentEnvelopeValidator.SchemaViolation);
    }

    [Fact]
    public void Rejects_ExtraBodyField()
    {
        var json = Mutate("tv.key.v1", n => n["body"]!["extra"] = 1);

        Validator.Validate(json).Error.Code.Should().Be(AgentEnvelopeValidator.SchemaViolation);
    }

    [Theory]
    [InlineData("ontem")]
    [InlineData("2026-10-18T14:00:00")]
    [InlineData("2026-10-18T14:00:00-03:00")]
    [InlineData("2026-13-45T14:00:00Z")]
    public void Rejects_InvalidTimestamp(string ts)
    {
        var json = Mutate("tv.key.v1", n => n["ts"] = ts);

        Validator.Validate(json).Error.Code.Should().Be(AgentEnvelopeValidator.SchemaViolation);
    }

    [Fact]
    public void Rejects_MalformedJson_WithItsOwnCode()
    {
        var result = Validator.Validate("{ nao e json"u8);

        result.Error.Code.Should().Be(AgentEnvelopeValidator.InvalidJson);
    }

    [Theory]
    [InlineData("[]")]
    [InlineData("42")]
    [InlineData("null")]
    public void Rejects_NonObjectRoot(string json)
    {
        Validator.Validate(Encoding.UTF8.GetBytes(json)).Error.Code.Should().Be(AgentEnvelopeValidator.SchemaViolation);
    }

    [Fact]
    public void Failure_DoesNotEchoTheReceivedContent()
    {
        const string secret = "valor-secreto-que-nao-pode-vazar";
        var json = Mutate("agent.hello.v1", n =>
        {
            n["body"]!["agentVersion"] = secret;
            n["body"]!["capabilities"] = new JsonArray(secret);
        });

        var result = Validator.Validate(json);

        result.IsFailure.Should().BeTrue();
        result.Error.Message.Should().NotContain(secret);
        result.Error.Message.Should().Contain("/body");
    }

    [Fact]
    public void KnownTypes_MatchTheSchemaFilesAndTheGeneratedConstants()
    {
        var schemas = Directory
            .GetFiles(Path.Combine(OpenApiContractTests.RepositoryRoot(), "contracts", "agent", "messages"), "*.schema.json")
            .Select(f => Path.GetFileName(f)[..^".schema.json".Length])
            .Order(StringComparer.Ordinal);

        Validator.KnownTypes.Should().Equal(schemas);
        AgentMessageTypes.All.Should().Equal(Validator.KnownTypes);
    }

    [Fact]
    public void GeneratedTypes_ReadAndWriteTheExamples()
    {
        var hello = AgentHelloV1Message.FromJson(Encoding.UTF8.GetString(Valid("agent.hello.v1")));
        hello!.Body.AgentVersion.Should().NotBeNullOrEmpty();
        hello.Type.Should().Be(AgentMessageTypes.AgentHelloV1);

        var state = TvStateV1Message.FromJson(Encoding.UTF8.GetString(Valid("tv.state.v1")));
        state!.Body.Connection.Should().Be(TvStateV1BodyConnection.Hot);
        state.ToJson().Should().Contain("\"connection\":\"hot\"");
    }

    [Fact]
    public void OutboundFactory_EmitsEnvelopesTheValidatorAccepts()
    {
        var clock = new FixedClock(new DateTimeOffset(2026, 10, 18, 14, 0, 0, 123, TimeSpan.Zero));
        var factory = new OutboundEnvelopeFactory(Validator, clock);
        using var body = JsonDocument.Parse("""{"key":"POWER"}""");
        var correlation = IdGenerator.NewId();

        var result = factory.Create(AgentMessageTypes.TvKeyV1, "pc-casa", correlation, body.RootElement);

        result.IsSuccess.Should().BeTrue();
        var accepted = Validator.Validate(result.Value.Json).Value;
        accepted.Id.Should().Be(result.Value.Id);
        accepted.Id.Version.Should().Be(7);
        accepted.Source.Should().Be("api");
        accepted.Target.Should().Be("agent:pc-casa");
        accepted.CorrelationId.Should().Be(correlation);
        accepted.Timestamp.Should().Be(clock.UtcNow);
    }

    [Fact]
    public void OutboundFactory_RestampsTheSameCommand_KeepingItsId()
    {
        var first = new FixedClock(new DateTimeOffset(2026, 11, 12, 14, 0, 0, TimeSpan.Zero));
        var later = new FixedClock(first.UtcNow.AddSeconds(6));
        using var body = JsonDocument.Parse("""{"key":"RIGHT"}""");
        var original = new OutboundEnvelopeFactory(Validator, first).Create(AgentMessageTypes.TvKeyV1, "pc-casa", null, body.RootElement).Value;

        var again = new OutboundEnvelopeFactory(Validator, later)
            .Create(AgentMessageTypes.TvKeyV1, "pc-casa", null, body.RootElement, id: original.Id).Value;

        again.Id.Should().Be(original.Id);
        Validator.Validate(again.Json).Value.Timestamp.Should().Be(later.UtcNow);
    }

    [Fact]
    public void OutboundFactory_RefusesABodyTheContractDoesNotAllow()
    {
        var factory = new OutboundEnvelopeFactory(Validator, new FixedClock(DateTimeOffset.UtcNow));
        using var body = JsonDocument.Parse("""{"key":"TELEPORT"}""");

        var result = factory.Create(AgentMessageTypes.TvKeyV1, "pc-casa", null, body.RootElement);

        result.IsFailure.Should().BeTrue();
        result.Error.Code.Should().Be(AgentEnvelopeValidator.SchemaViolation);
    }

    [Fact]
    public void OutboundFactory_RefusesAnUnknownType()
    {
        var factory = new OutboundEnvelopeFactory(Validator, new FixedClock(DateTimeOffset.UtcNow));
        using var body = JsonDocument.Parse("{}");

        var result = factory.Create("tv.dance.v1", "pc-casa", null, body.RootElement);

        result.Error.Code.Should().Be(AgentEnvelopeValidator.UnknownType);
    }

    private sealed class FixedClock(DateTimeOffset now) : IClock
    {
        public DateTimeOffset UtcNow => now;
    }
}
