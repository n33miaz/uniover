using AwesomeAssertions;
using UniOver.Modules.Devices.Domain;

namespace UniOver.Modules.Devices.Tests.Domain;

public sealed class AgentSlugFoldingTests
{
    // Escapado para um editor não trocar uma forma pela outra.
    [Theory]
    [InlineData("Escrit\u00F3rio")]
    [InlineData("Escrito\u0301rio")]
    [InlineData("ESCRIT\u00D3RIO")]
    public void Derive_DropsTheAccent_InBothForms(string name) =>
        AgentSlug.Derive(name).Should().Be("escritorio");
}
