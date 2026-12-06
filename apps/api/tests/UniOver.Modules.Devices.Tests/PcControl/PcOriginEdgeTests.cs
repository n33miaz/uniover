using AwesomeAssertions;
using Microsoft.AspNetCore.Http;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>Bordas da origem de um comando do PC: o formato do código da operação, a leitura do pedido e o nome do aparelho.</summary>
public sealed class PcOriginEdgeTests
{
    private sealed class FakeUser(Guid? sessionId) : ICurrentUser
    {
        public bool IsAuthenticated => sessionId is not null;

        public Guid? UserId => null;

        public Guid? SessionId => sessionId;
    }

    private static PcOrigin Read(Action<HttpRequest>? configure, Guid? session = null, bool withContext = true)
    {
        var accessor = new HttpContextAccessor();
        if (withContext)
        {
            var context = new DefaultHttpContext();
            configure?.Invoke(context.Request);
            accessor.HttpContext = context;
        }

        return new PcOriginReader(accessor, new FakeUser(session)).Read();
    }

    [Theory]
    [InlineData(7, false)]
    [InlineData(8, true)]
    [InlineData(9, true)]
    [InlineData(39, true)]
    [InlineData(40, true)]
    [InlineData(41, false)]
    public void TheLengthLimitsAreInclusive(int length, bool valid) =>
        PcOriginReader.IsOperationId(new string('a', length)).Should().Be(valid);

    [Theory]
    [InlineData("        ")]
    [InlineData(" abcdefgh")]
    [InlineData("abcdefgh ")]
    [InlineData("abcdefgh\n")]
    [InlineData("abcd\tefgh")]
    [InlineData("abcdefgh\0")]
    [InlineData("abcd,efgh")]
    [InlineData("abcd.efgh")]
    [InlineData("abcd:efgh")]
    [InlineData("abcd+efgh")]
    [InlineData("abcdéfgh")]
    [InlineData("abcd٣efgh")]
    [InlineData("abcdＡfgh")]
    [InlineData("abcd😀efgh")]
    public void SpacesControlCharactersAndNonAsciiAreRefused(string value) =>
        PcOriginReader.IsOperationId(value).Should().BeFalse();

    [Theory]
    [InlineData("________")]
    [InlineData("--------")]
    [InlineData("00000000")]
    [InlineData("A-b_C-d_")]
    [InlineData("ZZZZZZZZ")]
    public void TheEdgesOfTheAllowedAlphabetAreKept(string value) =>
        PcOriginReader.IsOperationId(value).Should().BeTrue();

    [Fact]
    public void EveryMadeUpOperationHasSixteenCharsInTheContractFormat()
    {
        var ids = Enumerable.Range(0, 200).Select(_ => PcOriginReader.NewOperationId()).ToList();

        ids.Should().OnlyContain(id => id.Length == 16 && PcOriginReader.IsOperationId(id));
    }

    [Fact]
    public void ARequestWithoutAContextStillGetsAnOperationAndAnUnknownDevice()
    {
        var origin = Read(null, withContext: false);

        PcOriginReader.IsOperationId(origin.OperationId).Should().BeTrue();
        origin.DeviceId.Should().BeNull();
        origin.DeviceName.Should().Be(DeviceLabels.Unknown);
    }

    [Fact]
    public void AValidHeaderIsKeptAsSent()
    {
        var origin = Read(r => r.Headers[PcOriginReader.OperationHeader] = "AbC_123-xyz");

        origin.OperationId.Should().Be("AbC_123-xyz");
    }

    [Theory]
    [InlineData("curto")]
    [InlineData("   ")]
    [InlineData("tecla A pressionada")]
    [InlineData("0123456789012345678901234567890123456789x")]
    public void AnInvalidHeaderIsReplacedByAMadeUpCode(string sent)
    {
        var origin = Read(r => r.Headers[PcOriginReader.OperationHeader] = sent);

        origin.OperationId.Should().NotBe(sent);
        PcOriginReader.IsOperationId(origin.OperationId).Should().BeTrue();
    }

    [Fact]
    public void AMissingOrEmptyHeaderGetsAMadeUpCode()
    {
        var missing = Read(null);
        var empty = Read(r => r.Headers[PcOriginReader.OperationHeader] = string.Empty);

        PcOriginReader.IsOperationId(missing.OperationId).Should().BeTrue();
        PcOriginReader.IsOperationId(empty.OperationId).Should().BeTrue();
    }

    [Fact]
    public void RepeatedHeadersAreJoinedWithACommaSoTheyAreDiscarded()
    {
        var origin = Read(r => r.Headers[PcOriginReader.OperationHeader] = new Microsoft.Extensions.Primitives.StringValues(["0192f1e47b3a7c2e", "abcdefgh12"]));

        origin.OperationId.Should().NotBe("0192f1e47b3a7c2e");
        PcOriginReader.IsOperationId(origin.OperationId).Should().BeTrue();
    }

    [Fact]
    public void TheHeaderNameIsCaseInsensitive()
    {
        var origin = Read(r => r.Headers["x-operation-id"] = "0192f1e47b3a7c2e");

        origin.OperationId.Should().Be("0192f1e47b3a7c2e");
    }

    [Fact]
    public void TheSessionBecomesThirtyTwoLowercaseHexDigitsWithoutDashes()
    {
        var session = Guid.Parse("3FA9C10D-7BE2-465A-8C1D-0123456789AB");

        var origin = Read(null, session);

        origin.DeviceId.Should().Be("3fa9c10d7be2465a8c1d0123456789ab");
        origin.DeviceId.Should().MatchRegex("^[0-9a-f]{32}$");
    }

    [Fact]
    public void AnEmptyGuidSessionIsStillASession()
    {
        Read(null, Guid.Empty).DeviceId.Should().Be(new string('0', 32));
    }

    [Fact]
    public void TheUserAgentOfTheRequestFeedsTheDeviceName()
    {
        var origin = Read(r => r.Headers.UserAgent = "Mozilla/5.0 (iPad; CPU OS 18_0) Version/18.0 Safari/604.1");

        origin.DeviceName.Should().Be("iPad (Safari)");
    }

    [Theory]
    [InlineData("   ")]
    [InlineData("\t\r\n")]
    public void AWhitespaceOnlyUserAgentIsUnknown(string agent) =>
        DeviceLabels.From(agent).Should().Be(DeviceLabels.Unknown);

    [Theory]
    [InlineData("Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36 Edg/130.0", "Windows (Edge)")]
    [InlineData("Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36 OPR/115.0", "Windows (Opera)")]
    [InlineData("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) EdgiOS/130 Safari/605.1", "iPhone (Edge)")]
    [InlineData("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) FxiOS/130 Safari/605.1", "iPhone (Firefox)")]
    [InlineData("Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) Chrome/130.0 Safari/537.36", "Chromebook (Chrome)")]
    [InlineData("Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) Chrome/130.0 Safari/537.36 Linux", "Chromebook (Chrome)")]
    [InlineData("Mozilla/5.0 (Linux; Android 15) Firefox/130.0", "Android (Firefox)")]
    public void TheMoreSpecificMarkerWinsWhenSeveralAppear(string agent, string expected) =>
        DeviceLabels.From(agent).Should().Be(expected);

    [Theory]
    [InlineData("Mozilla/5.0 (iPhone; Android; Windows; Macintosh; Linux)", "iPhone")]
    [InlineData("Mozilla/5.0 (Android; Windows; Linux)", "Android")]
    [InlineData("Mozilla/5.0 (Macintosh; Linux)", "Mac")]
    public void TheSystemMarkerOrderDecidesWhenSeveralAppear(string agent, string expected) =>
        DeviceLabels.From(agent).Should().Be(expected);

    [Theory]
    [InlineData("Chrome/130.0", "Navegador Chrome")]
    [InlineData("Firefox/130.0", "Navegador Firefox")]
    [InlineData("Safari/605.1", "Navegador Safari")]
    [InlineData("Edg/130.0", "Navegador Edge")]
    public void ABrowserWithoutAKnownSystemIsLabelledAsAnyBrowser(string agent, string expected) =>
        DeviceLabels.From(agent).Should().Be(expected);

    [Theory]
    [InlineData("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Windows")]
    [InlineData("Mozilla/5.0 (X11; Linux x86_64)", "Linux")]
    [InlineData("Dalvik/2.1.0 (Linux; U; Android 14)", "Android")]
    public void ASystemWithoutAKnownBrowserIsLabelledAlone(string agent, string expected) =>
        DeviceLabels.From(agent).Should().Be(expected);

    [Theory]
    [InlineData("iphone Safari/604.1", "Navegador Safari")]
    [InlineData("windows chrome/130", "Aparelho desconhecido")]
    [InlineData("(ANDROID) CHROME/1", "Aparelho desconhecido")]
    public void MarkersAreMatchedCaseSensitively(string agent, string expected) =>
        DeviceLabels.From(agent).Should().Be(expected);

    [Fact]
    public void ALongUserAgentNeverLeaksIntoTheLabel()
    {
        var agent = "Mozilla/5.0 (Windows NT 10.0) " + new string('x', 100_000) + " Chrome/130.0 Edg/130.0";

        var label = DeviceLabels.From(agent);

        label.Should().Be("Windows (Edge)");
    }

    [Fact]
    public void ATextThatIsNotAUserAgentIsNotRepeated()
    {
        var label = DeviceLabels.From("<script>alert(1)</script> senha=123");

        label.Should().Be(DeviceLabels.Unknown);
        label.Should().NotContain("script");
    }
}
