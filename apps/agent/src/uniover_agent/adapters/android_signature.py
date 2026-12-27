"""A assinatura Authenticode do `adb.exe` baixado da Google."""

import sys
from pathlib import Path
from typing import Final

# A organização (campo O do certificado) que assina o `adb.exe` da Google.
GOOGLE_SIGNER: Final = "Google LLC"


class ProvisionError(Exception):
    """A ferramenta não foi preparada; `reason` é uma linha em pt-BR, sem caminho nem endereço."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


# --- assinatura do Windows (Authenticode) ---------------------------------------------------------


def verify_google_signature(path: Path) -> None:
    """Exige assinatura Authenticode válida, com certificado da Google LLC, no executável.

    Usa o `WinVerifyTrust` do próprio Windows (sem PowerShell: o módulo de segurança dele pode não
    carregar em alguns perfis). Sem checagem de revogação online: nada sai para a rede aqui.
    """
    if sys.platform != "win32":
        raise ProvisionError("a assinatura do adb só pode ser conferida no Windows")
    organization = _authenticode_organization(path)
    if organization != GOOGLE_SIGNER:
        raise ProvisionError("o adb baixado não está assinado pela Google")


def _authenticode_organization(path: Path) -> str | None:  # noqa: PLR0915  # pragma: no cover
    """A organização de quem assinou `path`, se a assinatura é válida; `ProvisionError` se não é."""
    import ctypes  # noqa: PLC0415 - só no Windows
    from ctypes import wintypes  # noqa: PLC0415

    class Guid(ctypes.Structure):
        _fields_ = (
            ("data1", wintypes.DWORD),
            ("data2", wintypes.WORD),
            ("data3", wintypes.WORD),
            ("data4", ctypes.c_ubyte * 8),
        )

    class FileInfo(ctypes.Structure):
        _fields_ = (
            ("cb_struct", wintypes.DWORD),
            ("file_path", wintypes.LPCWSTR),
            ("file", wintypes.HANDLE),
            ("known_subject", ctypes.c_void_p),
        )

    class TrustData(ctypes.Structure):
        _fields_ = (
            ("cb_struct", wintypes.DWORD),
            ("policy_callback_data", ctypes.c_void_p),
            ("sip_client_data", ctypes.c_void_p),
            ("ui_choice", wintypes.DWORD),
            ("revocation_checks", wintypes.DWORD),
            ("union_choice", wintypes.DWORD),
            ("file", ctypes.POINTER(FileInfo)),
            ("state_action", wintypes.DWORD),
            ("state_data", wintypes.HANDLE),
            ("url_reference", wintypes.LPCWSTR),
            ("prov_flags", wintypes.DWORD),
            ("ui_context", wintypes.DWORD),
            ("signature_settings", ctypes.c_void_p),
        )

    class ProviderCert(ctypes.Structure):
        _fields_ = (("cb_struct", wintypes.DWORD), ("cert", ctypes.c_void_p))

    wintrust = ctypes.WinDLL("wintrust")
    crypt32 = ctypes.WinDLL("crypt32")
    verify = wintrust.WinVerifyTrust
    verify.argtypes = (wintypes.HWND, ctypes.POINTER(Guid), ctypes.c_void_p)
    verify.restype = ctypes.c_long
    provider_data = wintrust.WTHelperProvDataFromStateData
    provider_data.argtypes = (wintypes.HANDLE,)
    provider_data.restype = ctypes.c_void_p
    signer_of = wintrust.WTHelperGetProvSignerFromChain
    signer_of.argtypes = (ctypes.c_void_p, wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    signer_of.restype = ctypes.c_void_p
    cert_of = wintrust.WTHelperGetProvCertFromChain
    cert_of.argtypes = (ctypes.c_void_p, wintypes.DWORD)
    cert_of.restype = ctypes.POINTER(ProviderCert)
    name_of = crypt32.CertGetNameStringW
    name_of.argtypes = (
        ctypes.c_void_p,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.c_void_p,
        wintypes.LPWSTR,
        wintypes.DWORD,
    )
    name_of.restype = wintypes.DWORD

    # WINTRUST_ACTION_GENERIC_VERIFY_V2 = {00AAC56B-CD44-11D0-8CC2-00C04FC295EE}
    tail = (ctypes.c_ubyte * 8)(*bytes.fromhex("8CC200C04FC295EE"))
    action = Guid(0x00AAC56B, 0xCD44, 0x11D0, tail)
    file_info = FileInfo(ctypes.sizeof(FileInfo), str(path), None, None)
    data = TrustData()
    data.cb_struct = ctypes.sizeof(TrustData)
    data.ui_choice = 2  # WTD_UI_NONE
    data.revocation_checks = 0  # WTD_REVOKE_NONE
    data.union_choice = 1  # WTD_CHOICE_FILE
    data.file = ctypes.pointer(file_info)
    data.state_action = 1  # WTD_STATEACTION_VERIFY
    data.prov_flags = 0x10  # WTD_REVOCATION_CHECK_NONE
    status = verify(None, ctypes.byref(action), ctypes.byref(data))
    try:
        if status != 0:
            raise ProvisionError(f"assinatura do adb inválida (código 0x{status & 0xFFFFFFFF:08X})")
        provider = provider_data(data.state_data)
        signer = signer_of(provider, 0, False, 0) if provider else None
        cert = cert_of(signer, 0) if signer else None
        if not cert:
            raise ProvisionError("não foi possível ler quem assinou o adb")
        buffer = ctypes.create_unicode_buffer(256)
        oid = ctypes.c_char_p(b"2.5.4.10")  # organizationName
        name_of(cert.contents.cert, 3, 0, oid, buffer, 256)  # CERT_NAME_ATTR_TYPE
        return buffer.value or None
    finally:
        data.state_action = 2  # WTD_STATEACTION_CLOSE
        verify(None, ctypes.byref(action), ctypes.byref(data))
