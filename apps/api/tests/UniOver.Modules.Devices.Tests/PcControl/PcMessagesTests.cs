using System.Text.Json;
using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.GetModuleInfo;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

public sealed class PcMessagesTests
{
    private static readonly AgentEnvelopeValidator Validator = new();

    /// <summary>Compara o JSON pelo conteúdo: a ordem das propriedades é a do gerador, não do contrato.</summary>
    private static void SameJson(JsonElement actual, string expected) =>
        System.Text.Json.Nodes.JsonNode.DeepEquals(System.Text.Json.Nodes.JsonNode.Parse(actual.GetRawText()), System.Text.Json.Nodes.JsonNode.Parse(expected))
            .Should().BeTrue($"o corpo devia ser {expected} e foi {actual.GetRawText()}");

    /// <summary>O envelope que o gateway monta em volta do corpo, para provar que o corpo cumpre o esquema do contrato.</summary>
    private static bool IsValidForTheContract(OutboundMessage message)
    {
        var envelope = JsonSerializer.Serialize(new
        {
            v = 1,
            id = Guid.CreateVersion7(),
            type = message.Type,
            source = "api",
            target = "agent:pc-casa",
            ts = "2026-11-01T14:00:00Z",
            correlationId = (Guid?)null,
            body = message.Body,
        });
        return Validator.Validate(System.Text.Encoding.UTF8.GetBytes(envelope)).IsSuccess;
    }

    [Fact]
    public void EveryMessageBuiltHereCarriesTheTypeAndTheBodyOfTheContract()
    {
        var all = new (OutboundMessage Message, string Type)[]
        {
            (PcMessages.Pointer(12, -4, 0, 120), "pc.pointer.v1"),
            (PcMessages.Click(PcClickV1BodyButton.Right, PcClickV1BodyAction.Double), "pc.click.v1"),
            (PcMessages.Key(PcKeyV1BodyKey.C, [PcKeyV1BodyModifiersItem.Ctrl, PcKeyV1BodyModifiersItem.Shift]), "pc.key.v1"),
            (PcMessages.Text("olá, mundo"), "pc.text.v1"),
            (PcMessages.Media(PcMediaV1BodyAction.VolumeUp, 3), "pc.media.v1"),
            (PcMessages.Power(PcPowerV1BodyAction.CancelShutdown), "pc.power.v1"),
            (PcMessages.PowerV2(PcPowerV2BodyAction.Restart), "pc.power.v2"),
            (PcMessages.PowerV2(PcPowerV2BodyAction.Logoff), "pc.power.v2"),
            (PcMessages.PowerV2(PcPowerV2BodyAction.Hibernate), "pc.power.v2"),
            (PcMessages.PowerV2(PcPowerV2BodyAction.MonitorOff), "pc.power.v2"),
            (PcMessages.AppLaunch("navegador"), "pc.app.launch.v1"),
            (PcMessages.MediaQuery(), "pc.media.query.v1"),
            (PcMessages.ClipboardQuery(), "pc.clipboard.query.v1"),
            (PcMessages.ClipboardSet("linha 1\r\nlinha 2\tfim"), "pc.clipboard.set.v1"),
        };

        foreach (var (message, type) in all)
        {
            message.Type.Should().Be(type);
            IsValidForTheContract(message).Should().BeTrue($"o corpo de {type} cumpre o esquema: {message.Body.GetRawText()}");
        }
    }

    [Fact]
    public void EveryMessageBuiltHere_IsDeliveredLive_NeverWaitingForTheAgentToReconnect()
    {
        OutboundMessage[] all =
        [
            PcMessages.Pointer(1, 1, 0, 0),
            PcMessages.Click(PcClickV1BodyButton.Left, PcClickV1BodyAction.Down),
            PcMessages.Key(PcKeyV1BodyKey.Enter, []),
            PcMessages.Text("olá"),
            PcMessages.Media(PcMediaV1BodyAction.VolumeUp, 1),
            PcMessages.Power(PcPowerV1BodyAction.Shutdown),
            PcMessages.PowerV2(PcPowerV2BodyAction.Restart),
            PcMessages.AppLaunch("navegador"),
            PcMessages.MediaQuery(),
            PcMessages.ClipboardQuery(),
            PcMessages.ClipboardSet("x"),
        ];

        all.Should().OnlyContain(m => m.Delivery == AgentDelivery.Immediate);
    }

    [Theory]
    [InlineData(PcPowerV2BodyAction.Restart, "pc.power.v2")]
    [InlineData(PcPowerV2BodyAction.Logoff, "pc.power.v2")]
    [InlineData(PcPowerV2BodyAction.MonitorOff, "pc.power.v2")]
    [InlineData(PcPowerV2BodyAction.Hibernate, "pc.power.hibernate.v1")]
    public void Hibernate_NeedsItsOwnCapability_TheOtherNewActionsTheV2(PcPowerV2BodyAction action, string capability) =>
        PcMessages.PowerV2CapabilityFor(action).Should().Be(capability);

    [Fact]
    public void TheApi_ListsTheNewCapabilities_SoTheAgentCanDeclareThem() =>
        GetModuleInfoHandler.AgentFeatures.Should().Contain(["pc.power.v2", "pc.power.hibernate.v1", "pc.media.state.v1", "pc.clipboard.v1"]);

    [Fact]
    public void TheMessagesThatReturnData_GoOnlyFromApiToAgent_AndTheirAnswersOnlyBack()
    {
        AgentMessageDirections.ToAgent.Should().Contain(["pc.media.query.v1", "pc.clipboard.query.v1", "pc.clipboard.set.v1"]);
        AgentMessageDirections.FromAgent.Should().Contain(["pc.media.state.v1", "pc.clipboard.v1"]);
        AgentMessageDirections.FromAgent.Should().NotContain(["pc.media.query.v1", "pc.clipboard.set.v1"]);
    }

    [Fact]
    public void TheFileMessages_GoEachOnlyInItsOwnDirection()
    {
        string[] commands =
        [
            "pc.files.roots.query.v1", "pc.files.list.query.v1", "pc.files.change.v1", "pc.files.put.begin.v1",
            "pc.files.get.begin.v1", "pc.files.cancel.v1",
        ];
        string[] answers = ["pc.files.roots.v1", "pc.files.list.v1", "pc.files.put.ready.v1", "pc.files.get.ready.v1"];

        AgentMessageDirections.ToAgent.Should().Contain(commands).And.NotContain(answers);
        AgentMessageDirections.FromAgent.Should().Contain(answers).And.NotContain(commands);
    }

    [Fact]
    public void AMessageThatDoesNotSayOtherwise_WaitsForTheReconnectionAsTheTvAlwaysDid() =>
        new OutboundMessage("tv.key.v1", JsonDocument.Parse("{}").RootElement.Clone()).Delivery
            .Should().Be(AgentDelivery.WaitForReconnect);

    [Fact]
    public void Pointer_LeavesOutTheScrollThatIsZero()
    {
        PcMessages.Pointer(3, -2, 0, 0).Body.GetRawText().Should().Be("{\"dx\":3,\"dy\":-2}");
        PcMessages.Pointer(0, 0, -240, 120).Body.GetRawText().Should().Be("{\"dx\":0,\"dy\":0,\"scrollX\":-240,\"scrollY\":120}");
    }

    /// <summary>
    /// O corpo do <c>pc.pointer.v1</c> como um agente anterior (0.44) o aceita: o esquema dele é FECHADO, então um campo a
    /// mais (como <c>seq</c>) faria o agente recusar a mensagem inteira e o touchpad ficaria morto até ele atualizar.
    /// </summary>
    private const string PointerBodySchemaOfAgent044 = """
        {"type":"object","additionalProperties":false,"required":["dx","dy"],"properties":{
          "dx":{"type":"integer","minimum":-2000,"maximum":2000},
          "dy":{"type":"integer","minimum":-2000,"maximum":2000},
          "scrollX":{"type":"integer","minimum":-1200,"maximum":1200},
          "scrollY":{"type":"integer","minimum":-1200,"maximum":1200}}}
        """;

    [Theory]
    [InlineData(3, -2, 0, 0)]
    [InlineData(0, 0, -240, 120)]
    [InlineData(2000, -2000, 1200, -1200)]
    public void Pointer_BodyIsAcceptedByTheClosedSchemaOfAnOlderAgent(int dx, int dy, int scrollX, int scrollY)
    {
        var schema = Json.Schema.JsonSchema.FromText(PointerBodySchemaOfAgent044);

        var body = PcMessages.Pointer(dx, dy, scrollX, scrollY).Body;

        schema.Evaluate(body).IsValid.Should().BeTrue();
        body.EnumerateObject().Select(p => p.Name).Should().NotContain("seq");
    }

    [Fact]
    public void Pointer_IsStillValidForTheCurrentContract() =>
        IsValidForTheContract(PcMessages.Pointer(12, -4, 0, 120)).Should().BeTrue();

    [Fact]
    public void Media_LeavesOutTheStepsThatAreTheDefault()
    {
        PcMessages.Media(PcMediaV1BodyAction.Mute, 1).Body.GetRawText().Should().Be("{\"action\":\"MUTE\"}");
        PcMessages.Media(PcMediaV1BodyAction.VolumeDown, 2).Body.GetRawText().Should().Contain("\"steps\":2");
    }

    [Fact]
    public void TheWireNamesAreExactlyTheOnesOfTheContract()
    {
        PcMessages.Buttons.Keys.Should().BeEquivalentTo("LEFT", "RIGHT", "MIDDLE");
        PcMessages.ClickActions.Keys.Should().BeEquivalentTo("CLICK", "DOUBLE", "DOWN", "UP");
        PcMessages.Modifiers.Keys.Should().BeEquivalentTo("CTRL", "ALT", "SHIFT", "WIN");
        PcMessages.MediaActions.Keys.Should().BeEquivalentTo(
            "PLAY_PAUSE", "NEXT", "PREVIOUS", "STOP", "VOLUME_UP", "VOLUME_DOWN", "MUTE");
        PcMessages.PowerActions.Keys.Should().BeEquivalentTo("LOCK", "SLEEP", "SHUTDOWN", "CANCEL_SHUTDOWN");
        PcMessages.PowerV2Actions.Keys.Should().BeEquivalentTo(
            "LOCK", "SLEEP", "SHUTDOWN", "CANCEL_SHUTDOWN", "RESTART", "LOGOFF", "HIBERNATE", "MONITOR_OFF");
        // Só ficam sem confirmação o que não perde trabalho nem derruba a conexão: bloquear, cancelar e apagar o monitor.
        PcMessages.ConfirmedPowerActions.Should().BeEquivalentTo("SLEEP", "SHUTDOWN", "RESTART", "LOGOFF", "HIBERNATE");
        PcMessages.Keys.Keys.Should().Contain(["ENTER", "BACKSPACE", "PAGE_UP", "PAGE_DOWN", "F1", "F12", "A", "Z"]);
        PcMessages.Keys.Should().HaveCount(14 + 12 + 26);
    }

    [Fact]
    public void TheContractRefusesWhatTheApiMustNeverBuild()
    {
        var bad = new OutboundMessage(AgentMessageTypes.PcAppLaunchV1, JsonDocument.Parse("{\"appId\":\"C:\\\\Windows\\\\notepad.exe\"}").RootElement.Clone());
        IsValidForTheContract(bad).Should().BeFalse("o corpo nunca leva caminho de programa");
    }

    [Fact]
    public void Capability_IsTheOneTheHelloDeclares() => PcMessages.Capability.Should().Be("pc.control.v1");

    [Fact]
    public void KeyFitsV1_OnlyForV1KeysPressedOnce()
    {
        PcMessages.KeyFitsV1(new PcKeyRequest("C", ["CTRL"])).Should().BeTrue();
        PcMessages.KeyFitsV1(new PcKeyRequest("C", null, 1, "PRESS")).Should().BeTrue();
        PcMessages.KeyFitsV1(new PcKeyRequest("BACKSPACE", null, 2)).Should().BeFalse();
        PcMessages.KeyFitsV1(new PcKeyRequest("D1", null)).Should().BeFalse();
        PcMessages.KeyFitsV1(new PcKeyRequest("ALT", null, null, "DOWN")).Should().BeFalse();
    }

    [Fact]
    public void KeyFor_BuildsTheV1WhenTheRequestFitsAndTheV2OnlyWhenItNeedsIt()
    {
        var v1 = PcMessages.KeyFor(new PcKeyRequest("C", ["CTRL"], 1, "PRESS"));
        v1.Type.Should().Be(AgentMessageTypes.PcKeyV1);
        SameJson(v1.Body, "{\"key\":\"C\",\"modifiers\":[\"CTRL\"]}");
        IsValidForTheContract(v1).Should().BeTrue();

        var repeated = PcMessages.KeyFor(new PcKeyRequest("BACKSPACE", null, 12));
        repeated.Type.Should().Be(AgentMessageTypes.PcKeyV2);
        SameJson(repeated.Body, "{\"key\":\"BACKSPACE\",\"repeat\":12}");
        IsValidForTheContract(repeated).Should().BeTrue();

        var held = PcMessages.KeyFor(new PcKeyRequest("ALT", null, null, "DOWN"));
        held.Type.Should().Be(AgentMessageTypes.PcKeyV2);
        SameJson(held.Body, "{\"key\":\"ALT\",\"action\":\"DOWN\"}");
        IsValidForTheContract(held).Should().BeTrue();

        var digit = PcMessages.KeyFor(new PcKeyRequest("D0", ["CTRL"]));
        digit.Type.Should().Be(AgentMessageTypes.PcKeyV2);
        SameJson(digit.Body, "{\"key\":\"D0\",\"modifiers\":[\"CTRL\"]}");
        IsValidForTheContract(digit).Should().BeTrue();
    }

    [Fact]
    public void KeyV2Capability_IsTheOneTheHelloDeclares_AndTheApiListsItAsAFeature()
    {
        PcMessages.KeyV2Capability.Should().Be("pc.key.v2");
        GetModuleInfoHandler.AgentFeatures.Should().Contain("pc.key.v2");
    }

    [Fact]
    public void TextAndClickV2Capabilities_AreTheOnesTheHelloDeclares_AndTheApiListsThemAsFeatures()
    {
        PcMessages.TextV2Capability.Should().Be("pc.text.v2");
        PcMessages.ClickV2Capability.Should().Be("pc.click.v2");
        GetModuleInfoHandler.AgentFeatures.Should().Contain(["pc.text.v2", "pc.click.v2"]);
        AgentMessageDirections.ToAgent.Should().Contain([AgentMessageTypes.PcTextV2, AgentMessageTypes.PcClickV2]);
    }

    [Fact]
    public void ZoomAndVolumeCapabilities_AreTheOnesTheHelloDeclares_AndTheApiListsThemAsFeatures()
    {
        PcMessages.ZoomCapability.Should().Be("pc.pointer.zoom.v1");
        PcMessages.VolumeCapability.Should().Be("pc.volume.v1");
        GetModuleInfoHandler.AgentFeatures.Should().Contain(["pc.pointer.zoom.v1", "pc.volume.v1"]);
        AgentMessageDirections.ToAgent.Should().Contain([AgentMessageTypes.PcPointerZoomV1, AgentMessageTypes.PcVolumeV1]);
        AgentMessageDirections.FromAgent.Should().Contain(AgentMessageTypes.PcVolumeStateV1);
        AgentMessageDirections.FromAgent.Should().NotContain([AgentMessageTypes.PcPointerZoomV1, AgentMessageTypes.PcVolumeV1]);
    }

    [Fact]
    public void TheApi_ListsTheBlocksOfTheScreen_BesideTheScreenThatAnAgentOfBeforeDeclares() =>
        GetModuleInfoHandler.AgentFeatures.Should().Contain(["pc.screen.v1", "pc.screen.blocks.v1"]);

    [Fact]
    public void TargetCapability_IsTheOneTheHelloDeclares_AndTheApiListsItAsAFeature()
    {
        PcMessages.TargetCapability.Should().Be("pc.target.v1");
        GetModuleInfoHandler.AgentFeatures.Should().Contain("pc.target.v1");
        PcMessages.Targets.Should().BeEquivalentTo(["browser", "spotify", "vlc"]);
    }

    [Fact]
    public void WithOwner_NeedsTheOwner_TheCapabilityAndTheHelloOfThisSession()
    {
        PcMessages.OwnerCapability.Should().Be("pc.owner.v1");
        GetModuleInfoHandler.AgentFeatures.Should().Contain("pc.owner.v1");
        var key = PcMessages.KeyFor(new PcKeyRequest("W", ["CTRL"]));
        var hello = DateTimeOffset.UnixEpoch;
        string[] declared = [PcMessages.OwnerCapability];

        var marked = PcMessages.WithOwner(key, true, hello, declared);

        marked.Body.GetProperty("owner").GetBoolean().Should().BeTrue();
        IsValidForTheContract(marked).Should().BeTrue();
        PcMessages.WithOwner(key, false, hello, declared).Should().BeSameAs(key, "another account sends it");
        PcMessages.WithOwner(key, true, null, declared).Should().BeSameAs(key, "what was declared is not of this session");
        PcMessages.WithOwner(key, true, hello, []).Should().BeSameAs(key, "the body of an earlier agent is closed");
    }

    [Fact]
    public void WithTarget_AddsTheProgramToTheBody_AndTheKeyAndTextMessagesStillMeetTheContract()
    {
        var messages = new[]
        {
            PcMessages.KeyFor(new PcKeyRequest("W", ["CTRL"])),
            PcMessages.KeyFor(new PcKeyRequest("COMMA", ["SHIFT"])),
            PcMessages.TextFor(new PcTextRequest("+")),
            PcMessages.TextFor(new PcTextRequest("abc", Key: "ENTER")),
        };
        foreach (var message in messages)
        {
            var focused = PcMessages.WithTarget(message, "browser");
            focused.Body.GetProperty("target").GetString().Should().Be("browser");
            IsValidForTheContract(focused).Should().BeTrue($"{message.Type} com target cumpre o esquema: {focused.Body.GetRawText()}");
        }

        var outside = PcMessages.WithTarget(PcMessages.KeyFor(new PcKeyRequest("K", null)), "youtube");
        IsValidForTheContract(outside).Should().BeFalse("o contrato só conhece browser, spotify e vlc");
    }

    [Theory]
    [InlineData(null, true)]
    [InlineData("browser", true)]
    [InlineData("spotify", true)]
    [InlineData("vlc", true)]
    [InlineData("youtube", false)]
    [InlineData("Browser", false)]
    [InlineData("", false)]
    public void KeyAndText_AcceptOnlyAKnownProgram(string? target, bool valid)
    {
        PcValidator.Key(new PcKeyRequest("K", null, Target: target)).ContainsKey("target").Should().Be(!valid);
        PcValidator.Text(new PcTextRequest("+", Target: target)).ContainsKey("target").Should().Be(!valid);
    }

    [Fact]
    public void Zoom_IsAMessageOfItsOwn_WithTheStepsAsTheContractSaysAndNothingElse()
    {
        var zoomIn = PcMessages.Zoom(3);
        zoomIn.Type.Should().Be(AgentMessageTypes.PcPointerZoomV1);
        SameJson(zoomIn.Body, "{\"steps\":3}");
        IsValidForTheContract(zoomIn).Should().BeTrue();

        var zoomOut = PcMessages.Zoom(-12);
        SameJson(zoomOut.Body, "{\"steps\":-12}");
        IsValidForTheContract(zoomOut).Should().BeTrue();
    }

    [Fact]
    public void Volume_CarriesOnlyWhatTheRequestHas()
    {
        var level = PcMessages.Volume(40, null);
        level.Type.Should().Be(AgentMessageTypes.PcVolumeV1);
        SameJson(level.Body, "{\"level\":40}");
        IsValidForTheContract(level).Should().BeTrue();

        var muted = PcMessages.Volume(null, true);
        SameJson(muted.Body, "{\"muted\":true}");
        IsValidForTheContract(muted).Should().BeTrue();

        var both = PcMessages.Volume(0, false);
        SameJson(both.Body, "{\"level\":0,\"muted\":false}");
        IsValidForTheContract(both).Should().BeTrue();
    }

    [Fact]
    public void WithSeq_NumbersTheZoomAndTheVolume_LikeEveryOtherInput()
    {
        const string page = "3fa9c10d7be2465a";
        var zoom = PcMessages.WithSeq(PcMessages.Zoom(2), 7, page);
        SameJson(zoom.Body, "{\"steps\":2,\"seq\":7,\"epoch\":\"3fa9c10d7be2465a\"}");
        IsValidForTheContract(zoom).Should().BeTrue();
        var volume = PcMessages.WithSeq(PcMessages.Volume(10, null), 8, page);
        SameJson(volume.Body, "{\"level\":10,\"seq\":8,\"epoch\":\"3fa9c10d7be2465a\"}");
        IsValidForTheContract(volume).Should().BeTrue();
    }

    [Fact]
    public void TextFitsV1_OnlyForPlainText()
    {
        PcMessages.TextFitsV1(new PcTextRequest("olá")).Should().BeTrue();
        PcMessages.TextFitsV1(new PcTextRequest("olá", null, null, 0, null)).Should().BeTrue();
        PcMessages.TextFitsV1(new PcTextRequest("olá", null, null, 2, null)).Should().BeFalse();
        PcMessages.TextFitsV1(new PcTextRequest("olá", null, null, null, "ENTER")).Should().BeFalse();
        PcMessages.TextFitsV1(new PcTextRequest(null, null, null, 2, null)).Should().BeFalse();
    }

    [Fact]
    public void TextFor_BuildsTheV1ForPlainTextAndTheV2OnlyWhenItNeedsIt()
    {
        var plain = PcMessages.TextFor(new PcTextRequest("olá", null, null, 0, null));
        plain.Type.Should().Be(AgentMessageTypes.PcTextV1);
        SameJson(plain.Body, "{\"text\":\"olá\"}");
        IsValidForTheContract(plain).Should().BeTrue();

        var edit = PcMessages.TextFor(new PcTextRequest("olá", null, null, 3, "ENTER"));
        edit.Type.Should().Be(AgentMessageTypes.PcTextV2);
        SameJson(edit.Body, "{\"erase\":3,\"text\":\"olá\",\"key\":\"ENTER\"}");
        IsValidForTheContract(edit).Should().BeTrue();

        var eraseOnly = PcMessages.TextFor(new PcTextRequest(null, null, null, 5, null));
        SameJson(eraseOnly.Body, "{\"erase\":5}");
        IsValidForTheContract(eraseOnly).Should().BeTrue();

        var keyOnly = PcMessages.TextFor(new PcTextRequest("", null, null, null, "TAB"));
        SameJson(keyOnly.Body, "{\"key\":\"TAB\"}");
        IsValidForTheContract(keyOnly).Should().BeTrue();
    }

    [Fact]
    public void TextFor_TakesLinesAndTabsInsideTheTextOnlyThroughTheV3()
    {
        // O texto colado com várias linhas vai inteiro: a quebra de linha e a tabulação ficam no texto, em ordem.
        var pasted = new PcTextRequest("- item 1\n\tdetalhe\n- item 2", null, null, 2, "ENTER");
        PcMessages.TextFitsV1(pasted).Should().BeFalse();
        PcMessages.TextCapability(pasted).Should().Be(PcMessages.TextV3Capability);
        var message = PcMessages.TextFor(pasted);
        message.Type.Should().Be(AgentMessageTypes.PcTextV3);
        SameJson(message.Body, "{\"erase\":2,\"text\":\"- item 1\\n\\tdetalhe\\n- item 2\",\"key\":\"ENTER\"}");
        IsValidForTheContract(message).Should().BeTrue();
        // Cada quebra e tabulação vira uma tecla no PC: conta no limite de teclas como o apagar e a tecla do fim.
        PcMessages.TextPresses(pasted).Should().Be(2 + 1 + 3);

        // Sem quebra de linha nada muda: a v1 para o texto puro e a v2 para apagar ou apertar a tecla do fim.
        PcMessages.TextCapability(new PcTextRequest("olá")).Should().BeNull();
        PcMessages.TextCapability(new PcTextRequest("olá", null, null, 1, null)).Should().Be(PcMessages.TextV2Capability);
        PcMessages.TextFor(new PcTextRequest("a\tb")).Type.Should().Be(AgentMessageTypes.PcTextV3);
        PcMessages.TextV3Capability.Should().Be("pc.text.v3");
        GetModuleInfoHandler.AgentFeatures.Should().Contain("pc.text.v3");
        AgentMessageDirections.ToAgent.Should().Contain(AgentMessageTypes.PcTextV3);
    }

    [Fact]
    public void TextPresses_CountsEveryBackspaceAndTheKeyAtTheEnd()
    {
        PcMessages.TextPresses(new PcTextRequest("abc")).Should().Be(0);
        PcMessages.TextPresses(new PcTextRequest("abc", null, null, 4, null)).Should().Be(4);
        PcMessages.TextPresses(new PcTextRequest("abc", null, null, 4, "ENTER")).Should().Be(5);
        PcMessages.TextPresses(new PcTextRequest(null, null, null, null, "TAB")).Should().Be(1);
    }

    [Fact]
    public void ClickFitsV1_OnlyWithoutModifiersAndWithoutAGap()
    {
        PcMessages.ClickFitsV1(new PcClickRequest("LEFT", null)).Should().BeTrue();
        PcMessages.ClickFitsV1(new PcClickRequest("LEFT", "DOUBLE", null, null, [], 0)).Should().BeTrue();
        PcMessages.ClickFitsV1(new PcClickRequest("LEFT", null, null, null, ["CTRL"], null)).Should().BeFalse();
        PcMessages.ClickFitsV1(new PcClickRequest("LEFT", null, null, null, null, 120)).Should().BeFalse();
    }

    [Fact]
    public void ClickFor_BuildsTheV1WhenTheRequestFitsAndTheV2OnlyWhenItNeedsIt()
    {
        var plain = PcMessages.ClickFor(new PcClickRequest("RIGHT", "DOUBLE"));
        plain.Type.Should().Be(AgentMessageTypes.PcClickV1);
        SameJson(plain.Body, "{\"button\":\"RIGHT\",\"action\":\"DOUBLE\"}");
        IsValidForTheContract(plain).Should().BeTrue();

        var withModifiers = PcMessages.ClickFor(new PcClickRequest("LEFT", null, null, null, ["CTRL", "SHIFT"], null));
        withModifiers.Type.Should().Be(AgentMessageTypes.PcClickV2);
        SameJson(withModifiers.Body, "{\"button\":\"LEFT\",\"modifiers\":[\"CTRL\",\"SHIFT\"]}");
        IsValidForTheContract(withModifiers).Should().BeTrue();

        var withGap = PcMessages.ClickFor(new PcClickRequest("LEFT", "CLICK", null, null, null, 140));
        withGap.Type.Should().Be(AgentMessageTypes.PcClickV2);
        SameJson(withGap.Body, "{\"button\":\"LEFT\",\"gapMs\":140}");
        IsValidForTheContract(withGap).Should().BeTrue();

        var both = PcMessages.ClickFor(new PcClickRequest("MIDDLE", "DOUBLE", null, null, ["ALT"], 90));
        SameJson(both.Body, "{\"button\":\"MIDDLE\",\"action\":\"DOUBLE\",\"modifiers\":[\"ALT\"],\"gapMs\":90}");
        IsValidForTheContract(both).Should().BeTrue();
    }

    [Fact]
    public void TheV2BodiesCarryTheSequenceAndEpochTheDirectChannelNeeds()
    {
        const string page = "3fa9c10d7be2465a";
        var text = PcMessages.WithSeq(PcMessages.TextFor(new PcTextRequest("a", null, null, 2, null)), 7, page);
        var click = PcMessages.WithSeq(PcMessages.ClickFor(new PcClickRequest("LEFT", null, null, null, ["CTRL"], null)), 8, page);

        SameJson(text.Body, "{\"erase\":2,\"text\":\"a\",\"seq\":7,\"epoch\":\"3fa9c10d7be2465a\"}");
        SameJson(click.Body, "{\"button\":\"LEFT\",\"modifiers\":[\"CTRL\"],\"seq\":8,\"epoch\":\"3fa9c10d7be2465a\"}");
        IsValidForTheContract(text).Should().BeTrue("o esquema fechado da v2 aceita o número e a época");
        IsValidForTheContract(click).Should().BeTrue("o esquema fechado da v2 aceita o número e a época");
    }
}
