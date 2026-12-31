"""O que conta como falha de permissão da TV Samsung, e qual foi o motivo dela."""

from samsungtvws import exceptions as samsung_exceptions

from uniover_agent.adapters.tv_samsung_channel import SamsungAwaitingPermission
from uniover_agent.adapters.tv_samsung_pin import SamsungCertificateMismatch
from uniover_agent.adapters.tv_samsung_reopen import PermissionReason

# Evento com que a TV desiste do aviso que ninguém respondeu.
MS_CHANNEL_TIMEOUT = "ms.channel.timeOut"


def is_permission_failure(exc: BaseException) -> bool:
    """A TV recusou ou deixou pendente a permissão do UniOver (e não: está fora do ar ou lenta)."""
    if isinstance(exc, SamsungAwaitingPermission | samsung_exceptions.UnauthorizedError):
        return True
    if isinstance(exc, samsung_exceptions.ConnectionFailure):
        payload = exc.args[0] if exc.args else None
        return isinstance(payload, dict) and payload.get("event") == MS_CHANNEL_TIMEOUT
    return False


def permission_reason(exc: BaseException) -> PermissionReason | None:
    """O que a TV disse: recusa explícita, silêncio ou a desistência dela; `None` se é da rede."""
    if not is_permission_failure(exc):
        return None
    if isinstance(exc, SamsungAwaitingPermission):
        return "timeout"
    if isinstance(exc, SamsungCertificateMismatch):
        return "certificate"
    if isinstance(exc, samsung_exceptions.UnauthorizedError):
        return "refused"
    return "ms.channel.timeOut"
