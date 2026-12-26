using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace UniOver.Modules.Shopping.Persistence.Migrations;

/// <summary>
/// As chaves dos produtos vivos perdem o acento que ficava gravado. A chave gravada já está em minúsculas, sem espaço
/// repetido e sem marca solta: só falta trocar as letras, as mesmas de <c>PlainLetter</c>.
/// </summary>
[DbContext(typeof(ShoppingDbContext))]
[Migration("20261226210000_FoldProductKeys")]
public partial class FoldProductKeys : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);

        // Trava os grupos na ordem das escritas (a do UUID): nenhum produto entra entre a escolha da chave e a gravação.
        // Quando dois produtos chegam à mesma chave, fica com ela quem já a tinha ou, sem ninguém, o mais antigo.
        migrationBuilder.Sql("""
            SELECT 1 FROM shopping.groups ORDER BY id FOR UPDATE;

            UPDATE shopping.products p SET normalized_name = winner.new_key
            FROM (
                SELECT DISTINCT ON (group_id, new_key) id, new_key
                FROM (
                    SELECT id, group_id, created_at, normalized_name, translate(normalized_name,
                        'àáâãäåāăąçćčďèéêëēėęěìíîïīįłñńňòóôõöøōőŕřśšşťùúûüūůűųýÿźżž',
                        'aaaaaaaaacccdeeeeeeeeiiiiiilnnnoooooooorrssstuuuuuuuuyyzzz') AS new_key
                    FROM shopping.products WHERE deleted_at IS NULL) alive
                ORDER BY group_id, new_key, (normalized_name = new_key) DESC, created_at, id) winner
            WHERE p.id = winner.id AND p.normalized_name <> winner.new_key;
            """);
    }

    /// <summary>Não faz nada: a chave com acento não dá para refazer, e a sem acento também serve à versão anterior.</summary>
    protected override void Down(MigrationBuilder migrationBuilder)
    {
    }
}
