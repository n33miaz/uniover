using AwesomeAssertions;
using UniOver.Modules.Vacuum.Domain;

namespace UniOver.Modules.Vacuum.Tests;

public class VacuumRobotTests
{
    [Fact]
    public void The_module_is_off_by_default() => new VacuumModuleOptions().Enabled.Should().BeFalse();

    [Theory]
    [InlineData("  Robô da Sala ", "Robô da Sala")]
    [InlineData("Faxina 🤖", "Faxina 🤖")]
    [InlineData(null, null)]
    [InlineData(" \t ", null)]
    [InlineData("Sala\nQuarto", null)]
    [InlineData("Sala\u200b", null)]
    [InlineData("\u202eSala", null)]
    [InlineData("Sala\u2028Quarto", null)]
    public void A_name_is_trimmed_and_has_only_what_is_seen(string? raw, string? name) => VacuumRobot.CleanName(raw).Should().Be(name);

    [Fact]
    public void A_name_fits_in_its_column()
    {
        VacuumRobot.CleanName(new string('n', VacuumRobot.NameMaxLength)).Should().NotBeNull();
        VacuumRobot.CleanName(new string('n', VacuumRobot.NameMaxLength + 1)).Should().BeNull();
        VacuumRobot.CleanName("Sala" + '\ud83e').Should().BeNull("metade de um emoji não é texto");
    }

    [Theory]
    [InlineData("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", true)]
    [InlineData("0123456789ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef", false)]
    [InlineData("0123456789abcdef", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void A_hash_is_what_the_app_calculates(string? value, bool valid) => VacuumRobot.IsHash(value).Should().Be(valid);
}
