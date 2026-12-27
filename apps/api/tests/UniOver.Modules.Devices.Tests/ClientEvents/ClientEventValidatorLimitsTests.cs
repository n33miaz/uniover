using AwesomeAssertions;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.ClientEvents;

namespace UniOver.Modules.Devices.Tests.ClientEvents;

/// <summary>Os tamanhos aceitos em cada campo de texto: o maior valor entra e cabe na coluna, um caractere a mais é recusado.</summary>
public sealed class ClientEventValidatorLimitsTests
{
    private static readonly ClientEventItem Item = new(
        Guid.NewGuid(), new DateTimeOffset(2026, 11, 10, 14, 0, 0, TimeSpan.Zero), "http-failure", "tv",
        null, null, null, null, "visible", "/tv", null, null, null);

    [Theory]
    [InlineData("code", ClientEvent.CodeMax)]
    [InlineData("trace", ClientEvent.TraceIdMax)]
    [InlineData("route", ClientEvent.RouteMax)]
    [InlineData("api", ClientEvent.RouteMax)]
    [InlineData("version", ClientEvent.VersionMax)]
    public void TheLongestValueIsAccepted_AndOneMoreCharacterIsRefused(string field, int max)
    {
        ClientEventValidator.Validate(With(field, max)).Should().NotBeNull();
        ClientEventValidator.Validate(With(field, max + 1)).Should().BeNull();
    }

    private static ClientEventItem With(string field, int length)
    {
        var text = new string('a', length);
        var path = "/" + text[1..];
        return field switch
        {
            "code" => Item with { Code = text },
            "trace" => Item with { TraceId = text },
            "route" => Item with { Route = path },
            "api" => Item with { Api = path },
            _ => Item with { Version = text },
        };
    }
}
