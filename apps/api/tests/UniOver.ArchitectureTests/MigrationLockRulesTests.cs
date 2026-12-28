using System.Reflection;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using static UniOver.ArchitectureTests.MigrationLockRules;
using static UniOver.ArchitectureTests.ModuleDiscovery;

namespace UniOver.ArchitectureTests;

/// <summary>
/// Migration nova que recria uma restrição a acrescenta com <c>NOT VALID</c> e roda o <c>VALIDATE CONSTRAINT</c> em outra
/// transação, para a conferência das linhas existentes não bloquear a leitura. O jeito de escrever está em
/// <c>apps/api/README.md</c>.
/// </summary>
public class MigrationLockRulesTests
{
    private const string Provider = "Npgsql.EntityFrameworkCore.PostgreSQL";

    /// <summary>
    /// Migrations anteriores à regra, já aplicadas e por isso imutáveis. A lista não cresce.
    /// </summary>
    private static readonly string[] AppliedBeforeTheRule =
    [
        "20261028010130_AddBodyMeasurements",
        "20261031070459_AddPcModulePermission",
        "20261031200000_AddUniOverCatalogSource",
        "20261111232030_AddShoppingModulePermission",
        "20261205055440_MakePcScreenGrantable",
    ];

    private static IEnumerable<IGrouping<Type, (Type Context, MigrationSteps Steps)>> ModuleMigrations() =>
        DiscoveredModules
            .SelectMany(m => m.Interior.GetTypes())
            .Where(t => !t.IsAbstract && typeof(Migration).IsAssignableFrom(t))
            .Select(t =>
            {
                var migration = (Migration)Activator.CreateInstance(t)!;
                migration.ActiveProvider = Provider;
                return (
                    t.GetCustomAttribute<DbContextAttribute>()!.ContextType,
                    new MigrationSteps(t.GetCustomAttribute<MigrationAttribute>()!.Id, migration.UpOperations));
            })
            .GroupBy(m => m.ContextType, m => (m.ContextType, m.Item2));

    [Fact]
    public void TheRuleSeesTheMigrationsOfTheModules()
    {
        var modules = ModuleMigrations().Select(g => g.Key.Name).ToList();

        modules.Should().Contain(["IdentityDbContext", "DevicesDbContext", "TvDbContext", "TrainingDbContext", "ShoppingDbContext", "ClimateDbContext", "VacuumDbContext"]);
    }

    [Fact]
    public void NewMigrations_ThatRecreateAConstraint_ValidateItInASeparateTransaction()
    {
        var offenders = ModuleMigrations()
            .SelectMany(g => Offenders(g.Select(m => m.Steps)))
            .Order(StringComparer.Ordinal)
            .ToList();

        offenders.Should().Equal(
            AppliedBeforeTheRule,
            "recrie a restrição com ADD CONSTRAINT ... NOT VALID e rode VALIDATE CONSTRAINT em outra transação (apps/api/README.md)");
    }

    private const string Drop = "ALTER TABLE s.t DROP CONSTRAINT IF EXISTS ck;";
    private const string AddNotValid = "ALTER TABLE s.t ADD CONSTRAINT ck CHECK (v > 0) NOT VALID;";
    private const string Validate = "ALTER TABLE s.t VALIDATE CONSTRAINT ck;";

    private static MigrationSteps Steps(string id, Action<MigrationBuilder> up)
    {
        var builder = new MigrationBuilder(Provider);
        up(builder);
        return new(id, builder.Operations);
    }

    private static bool Accepts(params Action<MigrationBuilder>[] migrations) =>
        Offenders(migrations.Select((up, i) => Steps($"{i}", up))).Count == 0;

    [Fact]
    public void Accepts_ValidationOutsideTheTransaction_InTheSameMigration() =>
        Accepts(m =>
        {
            m.Sql(Drop + AddNotValid);
            m.Sql(Validate, suppressTransaction: true);
        }).Should().BeTrue();

    [Fact]
    public void Accepts_ValidationInALaterMigration() =>
        Accepts(
            m =>
            {
                m.DropCheckConstraint("ck", "t", "s");
                m.Sql(AddNotValid);
            },
            m => m.Sql(Validate)).Should().BeTrue();

    [Fact]
    public void Accepts_AConstraintThatIsNotARecreation() =>
        Accepts(m => m.AddCheckConstraint("ck", "t", "v > 0", "s")).Should().BeTrue();

    [Fact]
    public void Rejects_TheRecreationThatEfGenerates_ForCheckConstraints() =>
        Accepts(m =>
        {
            m.DropCheckConstraint("ck", "t", "s");
            m.AddCheckConstraint("ck", "t", "v > 0", "s");
        }).Should().BeFalse();

    [Fact]
    public void Rejects_TheRecreationThatEfGenerates_ForForeignKeys() =>
        Accepts(m =>
        {
            m.DropForeignKey("fk", "t", "s");
            m.AddForeignKey("fk", "t", "other_id", "other", "s", principalColumn: "id");
        }).Should().BeFalse();

    [Fact]
    public void Rejects_HandWrittenSql_WithoutNotValid() =>
        Accepts(m => m.Sql(
            """ALTER TABLE "s"."t" DROP CONSTRAINT ck, ADD CONSTRAINT ck CHECK (v IN (1, 2));""")).Should().BeFalse();

    [Fact]
    public void Rejects_AConstraintThatIsNeverValidated() =>
        Accepts(m => m.Sql(Drop + AddNotValid)).Should().BeFalse();

    [Fact]
    public void Rejects_ValidationInTheSameTransaction() =>
        Accepts(m =>
        {
            m.Sql(Drop + AddNotValid);
            m.Sql(Validate);
        }).Should().BeFalse();

    [Fact]
    public void Rejects_ValidationInTheSameCommand_EvenOutsideTheTransaction() =>
        Accepts(m => m.Sql(Drop + AddNotValid + Validate, suppressTransaction: true)).Should().BeFalse();

    [Fact]
    public void Rejects_AMigrationThatCannotRunAgain_AfterAFailedValidation() =>
        Accepts(m =>
        {
            m.DropCheckConstraint("ck", "t", "s");
            m.Sql(AddNotValid);
            m.Sql(Validate, suppressTransaction: true);
        }).Should().BeFalse();
}
