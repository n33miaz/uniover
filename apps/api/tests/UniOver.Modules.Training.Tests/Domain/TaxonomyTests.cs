using AwesomeAssertions;
using UniOver.Modules.Training.Domain;

namespace UniOver.Modules.Training.Tests.Domain;

public class TaxonomyTests
{
    [Fact]
    public void MuscleIds_AreStableSnakeCase()
    {
        foreach (var id in Muscle.All)
        {
            id.All(c => c is (>= 'a' and <= 'z') or '_').Should().BeTrue(id);
        }

        Muscle.All.Should().OnlyHaveUniqueItems();
        Muscle.IsValid("lower_back").Should().BeTrue();
        Muscle.IsValid("lower back").Should().BeFalse();
        Muscle.IsValid(null).Should().BeFalse();
    }
}
