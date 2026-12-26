using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.Modules.Identity.Security;

internal static class DeviceKeyRegistration
{
    /// <summary>
    /// Grava a chave do aparelho numa família sem chave: a que acabou de nascer (login, convite aceito, entrada por QR) ou a que
    /// girou num refresh comum. Só se o cliente mandou uma chave P-256 válida; entra no <c>SaveChanges</c> de quem chama. Uma família
    /// nunca troca de chave, e a chave de uma conta nunca vale para outra: a pública não é segredo, e quem a copiasse poderia pôr a
    /// própria sessão no lugar da do aparelho. Devolve se a chave foi aceita.
    /// </summary>
    public static async Task<bool> AddAsync(
        IdentityDbContext db, Guid familyId, Guid userId, ClientInfo client, DateTimeOffset now, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(client);

        if (DeviceProof.NormalizeKey(client.DeviceKey) is not { } key
            || await db.RefreshDeviceKeys.AnyAsync(
                k => k.FamilyId == familyId || (k.PublicKey == key && k.UserId != userId), cancellationToken))
        {
            return false;
        }

        db.RefreshDeviceKeys.Add(RefreshDeviceKey.Create(familyId, userId, key, now));
        return true;
    }
}
