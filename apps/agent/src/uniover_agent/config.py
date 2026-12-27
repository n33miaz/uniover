"""Configuração do agente: variáveis `UNIOVER_*` e o arquivo local fora do repositório.

Nenhum segredo passa por aqui: o token de dispositivo vive só no cofre do sistema.
"""

import ipaddress
import logging
import os
import re
from pathlib import Path
from typing import Annotated, Any, Literal, Self
from urllib.parse import urlsplit

from pydantic import Field, field_validator, model_validator
from pydantic_settings import (
    BaseSettings,
    NoDecode,
    PydanticBaseSettingsSource,
    SettingsConfigDict,
    TomlConfigSettingsSource,
)

from uniover_agent.adapters import current_pointer
from uniover_agent.adapters.installation import installation_base
from uniover_agent.adapters.tv_adb_parsing import is_valid_package
from uniover_agent.adapters.update_basics import CHANNELS, DEFAULT_CHANNEL
from uniover_agent.core.pc.lan import ExtraRanges, parse_extra_range

CONFIG_FILE_ENV = "UNIOVER_CONFIG_FILE"
# A pasta do código que o supervisor pôs para rodar: vale mais que o ponteiro, que só muda depois
# de uma passagem sem queda (a versão nova já roda e o ponteiro ainda aponta para a antiga).
APP_DIR_ENV = "UNIOVER_APP_DIR"
# Quantos IDs Tizen extras a lista `tv_samsung_apps` aceita.
MAX_SAMSUNG_EXTRA_APPS = 32
_EXTRA_RANGE_REFUSED = (
    "pc_direct_extra_ranges aceita só CIDR estrito de casa ou CGNAT (IPv4, até /10) ou ULA "
    "(IPv6); uma das faixas não é"
)

_log = logging.getLogger(__name__)


class ConfigError(Exception):
    """Configuração ausente ou insegura; a mensagem já é para o usuário."""


def default_config_path() -> Path:
    """Arquivo de configuração na pasta organizada da instalação."""
    return installation_base() / "config" / "agent.toml"


def connection_page_path() -> Path:
    """Página local do QR do pareamento: ao lado do arquivo de configuração em uso."""
    config = config_path()
    if config.parent.name == "config":
        return config.parent.parent / "web" / "conectar.html"
    # Overrides de desenvolvimento e wrappers antigos continuam tendo a página ao lado do TOML.
    return config.parent / "conectar.html"


def tv_cert_dir(tv_name: str) -> Path:
    """Pasta do par certificado/chave da TV: fora do repositório, por usuário e por TV."""
    safe = re.sub(r"[^A-Za-z0-9._-]", "-", tv_name).strip(".-")[:40] or "tv"
    return installation_base() / "tv" / safe


def adb_key_backup_dir() -> Path:
    """Cópia da chave do `adb` do usuário: fica na pasta de instalação, que atualização não toca.

    O nome começa com ponto, que `tv_cert_dir` nunca produz (ele tira os pontos das pontas): não
    colide com a pasta de nenhuma TV.
    """
    return installation_base() / "tv" / ".adb-key"


def agent_source_dir() -> Path:
    r"""A pasta do código do agente em uso: a que o supervisor passou, a do ponteiro
    (`runtime\current.json`) ou, sem nenhum dos dois, a `app` do instalador."""
    chosen = os.environ.get(APP_DIR_ENV)
    if chosen and Path(chosen).is_absolute():
        return Path(chosen)
    return current_pointer.current_app(installation_base())


def config_path() -> Path:
    override = os.environ.get(CONFIG_FILE_ENV)
    return Path(override) if override else default_config_path()


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="UNIOVER_", extra="ignore", hide_input_in_errors=True
    )

    api_url: str | None = None
    agent_id: str | None = None
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"
    allow_insecure: bool = False
    # Arquivo de registro com rodízio. O instalador aponta para
    # `%LOCALAPPDATA%\UniOver\logs\agent.log`,
    # pois a tarefa roda sem janela). Vazio: só o terminal.
    log_file: str | None = None
    # TV. O IP não é garantidamente fixo, por isso vem de configuração.
    tv_kind: Literal["android", "samsung", "roku"] = "android"
    tv_host: str | None = None
    # Identificador estável da TV (Samsung: `duid` ou MAC Wi-Fi; Android: MAC). Serve para
    # reencontrá-la na rede se o IP mudar; o `tv-find` grava.
    tv_id_hint: str | None = None
    # MAC da TV (Wi-Fi). Reencontra a TV pela tabela ARP quando o IP muda e serve ao
    # Wake-on-LAN. Gravado pelo `tv-find`, pelo pareamento e na primeira conexão.
    tv_mac: str | None = None
    # Nome do agente que aparece na TV durante o pareamento.
    tv_client_name: str = "UniOver"
    # Nome da pasta do certificado desta TV, em `%LOCALAPPDATA%\UniOver\tv\<nome>`.
    tv_name: str = "tv"
    # Apps Tizen extras a consultar no endpoint REST da Samsung; a TV só publica os instalados.
    tv_samsung_apps: Annotated[list[str], NoDecode] = Field(default_factory=list)
    # The saved Samsung token is only sent to a TV that shows the recorded certificate.
    tv_samsung_cert_check: bool = True
    # Reads the inputs of a Samsung TV by name on a channel Samsung does not document (ADR 0049).
    # Off until it is proved on a real TV: nothing is opened, sent, declared or stored.
    tv_samsung_inputs: bool = False
    # Depois do uso pelo UniOver, quanto a Samsung deve ficar ociosa antes da manutenção automática.
    # Cada agente controla uma TV, então este ajuste é naturalmente por TV.
    tv_samsung_maintenance_idle_seconds: int = Field(default=15 * 60, ge=60, le=60 * 60)
    # Sem comando e sem aviso de "app aberto" por este tempo, a sessão com a TV hiberna.
    tv_hibernate_seconds: int = Field(default=300, ge=1)
    # Desligar com leitura (`tv.power.off.v1`): quanto esperar a leitura de energia antes da tecla e
    # a confirmação depois dela. Sem leitura ou sem confirmação a tecla não é repetida (uma segunda
    # tecla pode religar a TV). Valores iniciais, a ajustar depois de medir na TV real.
    tv_power_off_read_timeout_seconds: float = Field(default=2.0, gt=0, le=30)
    tv_power_off_confirmation_timeout_seconds: float = Field(default=5.0, gt=0, le=30)
    # Digitação: o acréscimo feito só de letras minúsculas, dígitos, espaço e `. , - /` vai por
    # teclas do controle remoto (um pacote por caractere, sem o processo `adb` de cada trecho).
    # A opção `tv_text_key_pause_ms` põe
    # uma pausa entre as teclas, para o caso de a TV perder letras quando elas chegam coladas.
    tv_text_by_keys: bool = True
    tv_text_key_pause_ms: int = Field(default=0, ge=0, le=500)
    # Digitação pelo ADB: tamanho máximo de um grupo (um `input text`; uma falha custa um grupo) e
    # quanto o primeiro grupo espera depois de um envio pelo Remote v2, que só prova que o pacote
    # entrou no socket (evita o ADB digitar antes do que o Remote ainda não entregou).
    tv_text_adb_group_chars: int = Field(default=80, ge=1, le=200)
    tv_text_remote_settle_ms: int = Field(default=150, ge=0, le=2000)
    # Cursor do lote IME do Remote v2. `library` repete o formato da biblioteca até a medição na
    # TV escolher outro; os demais modos existem para o roteiro de diagnóstico.
    tv_text_cursor: Literal["library", "chunk_end", "field_end"] = "library"
    # Contadores do lote IME. `library` usa os que a biblioteca guarda (comportamento anterior, o
    # padrão e o caminho de volta); `echo` usa os que a TV empurra no último eco ou lote.
    tv_text_counters: Literal["library", "echo"] = "library"
    # Linhas por eco/lote do texto da TV (contadores, tamanho, cursor). Desligado, vão para DEBUG:
    # no INFO encheriam o registro durante a digitação e revelariam o tamanho de uma senha.
    # Ligar para a medição acompanhada pelo dono. O texto digitado nunca entra no registro.
    tv_text_trace: bool = False
    # Vigia do serviço do controle da Android TV: religa por ADB quando as portas 6466/6467 fecham.
    # Só age com `adb` neste PC; desligue se outra coisa (o vigia antigo do PC) já faz isso.
    tv_watchdog: bool = True
    # Roku que não é TV e diz não ter volume pelo HDMI-CEC: as teclas de volume são recusadas (o
    # aparelho responderia "ok" sem mudar nada). `0` envia mesmo assim, para uma leitura errada.
    tv_roku_refuse_volume_without_cec: bool = True
    # Prazos do reparo do controle. Permanecem no arquivo local para permitir ajuste sem publicar
    # outro agente se uma TV demorar mais para subir o serviço remoto.
    tv_watchdog_probe_seconds: float = Field(default=3.0, gt=0, le=30)
    tv_watchdog_restart_seconds: float = Field(default=15.0, gt=0, le=120)
    tv_watchdog_budget_seconds: float = Field(default=240.0, gt=0, le=900)
    tv_watchdog_cooldown_first_seconds: float = Field(default=60.0, gt=0, le=600)
    tv_watchdog_cooldown_second_seconds: float = Field(default=120.0, gt=0, le=600)
    tv_watchdog_cooldown_third_seconds: float = Field(default=300.0, gt=0, le=600)
    tv_watchdog_cooldown_max_seconds: float = Field(default=600.0, gt=0, le=600)
    tv_watchdog_adb_cooldown_seconds: float = Field(default=3600.0, gt=0, le=7200)
    tv_session_warm_timeout_seconds: float = Field(default=20.0, gt=0, le=120)
    tv_session_disconnect_timeout_seconds: float = Field(default=5.0, gt=0, le=30)
    tv_command_timeout_seconds: float = Field(default=45.0, gt=0, le=120)
    # Recusa de certificado da TV: só vira "não pareada" depois de se repetir, com este intervalo.
    # Reencontro da TV: depois de tantas buscas caras seguidas sem achá-la, só uma por intervalo.
    tv_locator_empty_searches: int = Field(default=6, ge=1, le=100)
    tv_locator_slow_search_seconds: float = Field(default=1800.0, ge=60, le=86400)
    tv_certificate_refusals_needed: int = Field(default=3, ge=1, le=10)
    tv_certificate_refusal_gap_seconds: float = Field(default=30.0, ge=0, le=600)
    # ADB: caminho do `adb` (padrão: procura no PATH e no Android SDK), porta e tempo por comando.
    adb_path: str | None = None
    tv_adb_port: int = Field(default=5555, ge=1, le=65535)
    adb_timeout_seconds: float = Field(default=5.0, gt=0)
    # O servidor do `adb` é compartilhado pelo PC (emulador, outros projetos): derrubá-lo é opt-in.
    adb_kill_server: bool = False
    # Espaço mínimo entre dois `kill-server`; 0 desliga o descanso.
    adb_kill_server_cooldown_seconds: float = Field(default=600.0, ge=0, le=3600)
    # Tempo para copiar um APK da TV (bem maior que o de um comando curto).
    adb_pull_timeout_seconds: float = Field(default=120.0, gt=0)
    # Ícones dos apps: `aapt2` do Android SDK (padrão: o mais novo em `build-tools`; sem ele, sem
    # ícones) e a pasta do cache (padrão: `%LOCALAPPDATA%\UniOver\icons`).
    aapt_path: str | None = None
    icons_dir: str | None = None
    # Sem `adb` ou `aapt2` (e sem caminho configurado), o agente baixa os dois da Google para a
    # pasta de instalação, em segundo plano. `false` desliga o download (a procura continua).
    android_tools_download: bool = True
    # Quanto tempo, no máximo, uma concessão da tela de espera do celular vale sem ser renovada
    # (`tv.permission.lease.v1`): é o que deixa a TV mostrar um aviso. O app renova antes de vencer.
    tv_permission_lease_max_seconds: float = Field(default=30.0, gt=0, le=120)
    # De que ramo do repositório o agente se atualiza (`develop` hoje; `main` quando a publicação
    # voltar).
    update_channel: str = DEFAULT_CHANNEL
    # A atualização é aplicada logo (sem esperar ociosidade), mas a troca por reinício derruba o
    # agente por uns 5 a 15 s: com a TV, o PC ou uma sessão direta em uso ela espera
    # `update_tv_idle_seconds` sem uso (0 desliga a espera) e, no máximo, `update_max_defer_seconds`
    # desde que começou a esperar (depois disso troca mesmo assim).
    update_tv_idle_seconds: int = Field(default=60, ge=0, le=3600)
    update_max_defer_seconds: int = Field(default=10 * 60, ge=0, le=7 * 24 * 3600)
    # Intervalo mínimo entre duas trocas automáticas de versão (0 desliga a espera). "Atualizar
    # Agora", uma atualização que falhou ou voltou e o commit de `update_now` não esperam.
    update_min_interval_seconds: int = Field(default=24 * 3600, ge=0, le=7 * 24 * 3600)
    # Passagem sem queda na atualização: o supervisor sobe a versão nova ao lado da atual e a API
    # passa a conexão. DESLIGADA por padrão: sem ela a troca é a de reserva (versão preparada em
    # segundo plano, ponteiro e reinício). Ligada, o agente também declara `agent.handover.v1`. O
    # supervisor lê a mesma chave (agent.toml ou a variável `UNIOVER_UPDATE_HANDOVER`).
    update_handover: bool = False
    # Alarme de espaço em disco da pasta do agente (diagnóstico uma vez por episódio): aviso abaixo
    # de `disk_warn_mb`, crítico abaixo de `disk_critical_mb` (o mínimo para atualizar; o
    # supervisor usa o mesmo, 600 MB). Uma versão devolvida por falta de espaço só volta a poder
    # ser instalada com `disk_warn_mb` livres.
    disk_warn_mb: int = Field(default=2048, ge=1, le=1_000_000)
    disk_critical_mb: int = Field(default=600, ge=1, le=1_000_000)
    # Auto-diagnóstico periódico com reparo seguro e envio das ocorrências à API. Desligue só para
    # depurar.
    self_care: bool = True
    # TV Livre (launcher próprio da TV Android): sempre opt-in por comando do dono; esta chave só
    # decide se o agente oferece o módulo. O APK vem da publicação, conferido pelo hash e pela
    # assinatura Android v2/v3 fixada no agente.
    tv_livre: bool = True
    tv_livre_apk_url: str = "https://github.com/n33miaz/uniover/releases/latest/download"
    # Limpeza da TV: pacotes que nunca são fechados, além dos protegidos de fábrica. Na variável de
    # ambiente, separados por vírgula; no arquivo, uma lista TOML ou o mesmo texto. Sem `NoDecode` o
    # pydantic-settings exigiria JSON na variável.
    tv_cleanup_keep: Annotated[list[str], NoDecode] = Field(default_factory=list)
    # Controle do PC pelo app (mouse, teclado, mídia, energia). Ligado por padrão (pedido do
    # dono): quem usa ainda precisa da permissão do módulo e só controla o próprio PC. Desliga
    # neste PC com `uniover-agent pc-control off`; desligado, nem declara a capacidade.
    pc_control: bool = True
    # Tela de bloqueio, UAC e Ctrl+Alt+Del (ADR 0036): com o serviço `UniOverDesktop` instalado,
    # a entrada e a tela que o Windows recusa ao agente passam pelo ajudante do serviço. Sem o
    # serviço, nada muda. Desligado, este usuário nunca fala com o ajudante.
    secure_desktop_helper: bool = True
    # Acordar outro aparelho da rede local a pedido da API (`net.wake.v1`): só difusão local, com
    # teto de envios por hora para todos os MACs. Desligado, nem declara a capacidade.
    net_wake: bool = True
    net_wake_per_hour: int = Field(default=6, ge=1, le=60)
    # Favoritos que o app pode abrir: `Nome=destino` (programa, documento ou endereço). Só o nome e
    # um identificador viajam; o destino fica neste PC. Na variável de ambiente, separados por `;`.
    pc_apps: Annotated[list[str], NoDecode] = Field(default_factory=list)
    # Contagem do desligamento (o Windows avisa na tela durante ela); o app pode cancelar antes.
    pc_shutdown_delay_seconds: int = Field(default=30, ge=10, le=300)
    pc_clipboard_read: bool = False
    # Hotspot móvel do Windows para a TV seguir com internet pelo PC (ADR 0032). Desligado por
    # padrão; nesta fase só habilita a consulta do que o Windows permite, nunca liga o hotspot.
    pc_hotspot: bool = False
    # Canal direto (WebRTC) entre o app e este PC: um acelerador opcional, com a nuvem como reserva.
    # Só vale com o controle do PC ligado e a biblioteca instalada. Desligado, a capacidade nem é
    # declarada. O prazo é o do app abrir o canal e autenticar; sem mensagens por `idle`, fecha.
    pc_direct: bool = True
    pc_direct_connect_timeout_seconds: float = Field(default=15.0, ge=3, le=60)
    pc_direct_idle_seconds: float = Field(default=20.0, ge=5, le=300)
    # Vida máxima de um canal (a API pede menos: o que resta do token de acesso): o app abre outro.
    pc_direct_max_lifetime_seconds: float = Field(default=900.0, ge=60, le=3600)
    # Quanto o canal direto sobrevive à queda da conexão do agente com a API (publicação, troca de
    # rede): ele não depende da nuvem para andar. Passado o prazo sem a API voltar, fecha. A
    # revogação (a API manda fechar) fecha na hora, qualquer que seja o prazo.
    pc_direct_api_grace_seconds: float = Field(default=30.0, ge=0, le=300)
    # Depois de reconectar, quanto a API tem para reconhecer o canal direto que o agente segurou
    # (ela pode ter reiniciado e perdido o registro dele): sem a confirmação nesse prazo, o canal
    # fecha.
    pc_direct_reconcile_seconds: float = Field(default=10.0, ge=2, le=60)
    # Faixas extras (CIDR) para aceitar pares e acrescentar os endereços locais delas aos da rede
    # local na resposta SDP, para uma VPN roteada (por exemplo o CGNAT 100.64.0.0/10). Vazio por
    # padrão: sem isto, nada muda. Só vale para a conexão direta do PC (controle e tela); não alarga
    # a descoberta da TV, a varredura nem o Wake-on-LAN. Cada faixa é validada na leitura
    # (`parse_extra_range`): valor inválido, público ou amplo demais impede a inicialização, com o
    # nome do campo e sem o valor recebido. Na variável de ambiente, separadas por vírgula; no
    # arquivo, uma lista TOML ou o mesmo texto.
    pc_direct_extra_ranges: Annotated[list[str], NoDecode] = Field(default_factory=list)
    # O canal direto também leva as teclas e o texto da TV (a oferta traz o escopo `tv`): o mesmo
    # caminho das teclas da nuvem, só sem passar por ela. Desligado, a capacidade `tv.rtc.v1` nem é
    # declarada e a TV segue só pela nuvem. Só vale com `pc_direct` ligado.
    tv_direct: bool = True
    # A entrada do PC (mouse, teclado, mídia, zoom, volume e o canal direto) roda num laço de
    # eventos próprio, numa thread com prioridade acima do normal: o resto do agente (TV, rede,
    # diagnóstico) não a atrasa. Desligar a devolve ao laço principal (só para isolar um defeito).
    pc_input_thread: bool = True
    # A sessão com a TV (Remote v2, ADB, Samsung) e a fila ordenada das teclas rodam num laço de
    # eventos próprio, numa thread: uma parada do laço principal não atrasa as teclas que já
    # entraram nem as do canal direto (que nem passam por ele e só esperam uma tecla da nuvem que
    # chegou antes, ver `cloud_link_thread`). Desligado por padrão até ser medido na TV real; ligue
    # com `tv_lane_thread = true` ou `UNIOVER_TV_LANE_THREAD=1`.
    tv_lane_thread: bool = False
    # A conexão com a API é lida numa thread própria, para as teclas da TV que chegam por ela e pelo
    # canal direto executarem na ordem de chegada mesmo com o laço principal parado. Só vale com
    # `tv_direct` em uso. Desligar a devolve ao laço principal (só para isolar um defeito).
    cloud_link_thread: bool = True
    # Diagnóstico das paradas curtas do laço da entrada (0,3 a 4 s, algumas vezes por hora): se o
    # laço fica 0,4 s sem responder, a pilha de todas as threads vai para `logs\stalls.log` (no
    # máximo 1 a cada 10 min, 20 por dia, 2 MB). Só vale com a entrada isolada. Não muda o
    # comportamento do agente; desligue só se o custo (um re-arme a cada 100 ms) incomodar.
    stall_dump: bool = True
    # Aprovação por aparelho do app: cada aparelho que pede controle, tela ou energia fica
    # registrado em `runtime\pc-devices.json` e anunciado à API. Só vale com uma API que a oferece.
    # Desligar tira a camada inteira (vale só a permissão da API).
    pc_device_approval: bool = True
    # Com a aprovação ligada, perguntar no PC ("Permitir que <nome> controle este PC?") antes do
    # primeiro uso de cada aparelho. Desligado (padrão): a permissão veio da instalação (issue
    # #1044) e o aparelho é aprovado na hora; ligue com `pc_device_prompt = true` ou
    # `UNIOVER_PC_DEVICE_PROMPT=1` para voltar à pergunta.
    pc_device_prompt: bool = False
    # Arquivos entre o celular e este PC (`pc.files.v1`): ligados por padrão, mas cada aparelho só
    # passa depois de o dono permitir numa janela deste PC, qualquer que seja o `pc_device_prompt`.
    # Só valem com o canal direto; desligue com `uniover-agent pc-files off`.
    pc_files: bool = True
    # O gerenciador: as pastas da pessoa (Documentos, Imagens...) além da pasta de entrada, e as
    # mudanças (criar, renomear, copiar, mover e a Lixeira). Só vale com `pc_files`, e cada aparelho
    # passa por uma segunda pergunta, só dele. Desligue com `uniover-agent pc-files manager off`.
    pc_files_manager: bool = True
    # O maior arquivo, nos dois sentidos, e quanto do disco fica sempre livre.
    pc_files_max_bytes: int = Field(default=2 * 1024**3, ge=1, le=2**53 - 1)
    pc_files_keep_free_bytes: int = Field(default=1024**3, ge=0, le=2**53 - 1)
    # Itens por página da lista (o contrato aceita até 100) e o caminho inteiro mais longo (acima
    # de 240 alguns programas não abrem o arquivo).
    pc_files_page_items: int = Field(default=100, ge=1, le=100)
    pc_files_max_path: int = Field(default=240, ge=40, le=240)
    # A parte de um envio cortado, sem mexer por tanto tempo, é apagada.
    pc_files_part_hours: float = Field(default=24.0, gt=0, le=720)
    # Quantas partes de envios cortados cada pasta guarda; um envio novo tira antes a mais antiga.
    pc_files_max_parts: int = Field(default=32, ge=1, le=1000)
    # Quanto o processo dos arquivos fica de pé sem nada chegar do celular, e quanto uma troca já
    # aceita guarda a vez à espera do canal.
    pc_files_idle_seconds: float = Field(default=40.0, ge=5, le=300)
    pc_files_pick_up_seconds: float = Field(default=30.0, ge=5, le=300)
    # Um salto grande do ponteiro (acima de `pc_pointer_spread_min_px` no maior eixo) sai em 2 a 4
    # passos curtos espalhados em `pc_pointer_spread_ms`, para o cursor andar em vez de pular; 0
    # desliga. Só quando nada mais espera na fila.
    pc_pointer_spread_ms: int = Field(default=16, ge=0, le=50)
    pc_pointer_spread_min_px: int = Field(default=12, ge=2, le=200)
    # Conjunto de trabalho mínimo (MB) que o agente pede ao Windows para não ser cortado sob pouca
    # memória (só vale com a entrada isolada); 0 desliga o pedido. Sem administrador; se o Windows
    # recusar, o agente segue sem a proteção e registra.
    pc_working_set_min_mb: int = Field(default=64, ge=0, le=512)

    @model_validator(mode="after")
    def _command_timeout_covers_two_openings(self) -> Self:
        # Um comando pode abrir a sessão, perder o canal e abrir de novo: o teto do comando tem de
        # caber nas duas aberturas (mais uma folga para o envio), senão cortaria uma recuperação
        # que ainda estava dentro do prazo.
        needed = 2 * self.tv_session_warm_timeout_seconds + 5
        if self.tv_command_timeout_seconds < needed:
            raise ValueError(
                "tv_command_timeout_seconds precisa ser pelo menos "
                f"2 x tv_session_warm_timeout_seconds + 5 ({needed:g} s)"
            )
        return self

    @field_validator("pc_apps", mode="before")
    @classmethod
    def _split_pc_apps(cls, value: Any) -> Any:
        if isinstance(value, str):
            return [part.strip() for part in value.split(";") if part.strip()]
        return value

    @field_validator("pc_direct_extra_ranges", mode="before")
    @classmethod
    def _split_pc_direct_extra_ranges(cls, value: Any) -> Any:
        if isinstance(value, str):
            return [part.strip() for part in value.split(",") if part.strip()]
        return value

    @field_validator("pc_direct_extra_ranges")
    @classmethod
    def _validate_pc_direct_extra_ranges(cls, value: list[str]) -> list[str]:
        # A mensagem não leva o valor: a faixa recusada não aparece no erro nem no registro.
        if any(parse_extra_range(text) is None for text in value):
            raise ValueError(_EXTRA_RANGE_REFUSED)
        return value

    @field_validator("update_channel")
    @classmethod
    def _validate_update_channel(cls, value: str) -> str:
        channel = value.strip().lower()
        if channel not in CHANNELS:
            raise ValueError("update_channel precisa ser main, develop ou homolog")
        return channel

    @field_validator("tv_cleanup_keep", mode="before")
    @classmethod
    def _split_cleanup_keep(cls, value: Any) -> Any:
        if isinstance(value, str):
            return [part.strip() for part in value.split(",") if part.strip()]
        return value

    @field_validator("tv_samsung_apps", mode="before")
    @classmethod
    def _split_samsung_apps(cls, value: Any) -> Any:
        if isinstance(value, str):
            return [part.strip() for part in value.split(",") if part.strip()]
        return value

    @field_validator("tv_samsung_apps")
    @classmethod
    def _validate_samsung_apps(cls, value: list[str]) -> list[str]:
        if any(not re.fullmatch(r"[A-Za-z0-9._-]{1,100}", app_id) for app_id in value):
            raise ValueError("tv_samsung_apps precisa conter IDs Tizen separados por vírgula")
        unique = list(dict.fromkeys(value))
        # A manutenção da Samsung lê cada ID a cada passada: um teto evita uma lista enorme esticar
        # a passada e a carga na TV. O catálogo de fábrica já cobre os apps comuns.
        if len(unique) > MAX_SAMSUNG_EXTRA_APPS:
            raise ValueError(f"tv_samsung_apps aceita no máximo {MAX_SAMSUNG_EXTRA_APPS} IDs")
        return unique

    @classmethod
    def settings_customise_sources(
        cls,
        settings_cls: type[BaseSettings],
        init_settings: PydanticBaseSettingsSource,
        env_settings: PydanticBaseSettingsSource,
        dotenv_settings: PydanticBaseSettingsSource,
        file_secret_settings: PydanticBaseSettingsSource,
    ) -> tuple[PydanticBaseSettingsSource, ...]:
        # Ordem de precedência: argumentos > variáveis de ambiente > arquivo local do usuário.
        return (init_settings, env_settings, TomlConfigSettingsSource(settings_cls, config_path()))


_HOSTNAME_PATTERN = re.compile(r"^[A-Za-z0-9._-]+$")


def require_tv_host(host: str | None) -> str:
    """Endereço da TV (IP ou nome), sem esquema, porta ou espaços."""
    if not host:
        raise ConfigError("defina UNIOVER_TV_HOST (endereço IP da TV)")
    try:
        ipaddress.ip_address(host)
    except ValueError:
        if not _HOSTNAME_PATTERN.fullmatch(host):
            raise ConfigError(
                "UNIOVER_TV_HOST precisa ser só o IP ou o nome da TV, sem http:// nem porta"
            ) from None
    return host


def require_cleanup_keep(settings: Settings) -> frozenset[str]:
    """Pacotes que o dono pediu para a limpeza da TV nunca fechar, já validados."""
    for package in settings.tv_cleanup_keep:
        if not is_valid_package(package):
            raise ConfigError(
                "UNIOVER_TV_CLEANUP_KEEP precisa ser uma lista de nomes de pacote do Android "
                "separados por vírgula (por exemplo com.exemplo.app); um dos itens não é"
            )
    return frozenset(settings.tv_cleanup_keep)


def require_pc_direct_extra_ranges(settings: Settings) -> ExtraRanges:
    """As faixas extras do canal direto do PC, já validadas.

    Cada faixa precisa ser um CIDR estrito, de casa ou CGNAT (IPv4) ou ULA (IPv6), nunca mais ampla
    que o /10 do CGNAT. Uma faixa recusada impede a montagem (`ConfigError`, sem o valor); a
    leitura de `Settings` já recusa o mesmo antes, na inicialização. Sem nenhuma faixa configurada,
    o resultado é vazio (nada muda).
    """
    ranges: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
    for text in settings.pc_direct_extra_ranges:
        network = parse_extra_range(text)
        if network is None:
            raise ConfigError(_EXTRA_RANGE_REFUSED)
        ranges.append(network)
    return tuple(ranges)


def is_loopback_host(host: str | None) -> bool:
    """`localhost` ou um endereço de loopback (127.0.0.0/8, ::1): a API neste mesmo PC."""
    if not host:
        return False
    if host.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def require_api_url(settings: Settings) -> str:
    """Devolve a URL base: `https://` sempre; `http://` só com `UNIOVER_ALLOW_INSECURE=1` e com a
    API neste PC (o token de dispositivo nunca sai em texto claro pela rede)."""
    url = settings.api_url
    if not url:
        raise ConfigError("defina UNIOVER_API_URL (endereço https da API)")
    parts = urlsplit(url)
    if parts.scheme not in {"http", "https"} or not parts.hostname:
        raise ConfigError("UNIOVER_API_URL precisa ser um endereço http(s) completo")
    if parts.scheme == "http":
        if not settings.allow_insecure:
            raise ConfigError(
                "UNIOVER_API_URL precisa ser https (http só em desenvolvimento, "
                "com UNIOVER_ALLOW_INSECURE=1)"
            )
        if not is_loopback_host(parts.hostname):
            raise ConfigError(
                "UNIOVER_API_URL com http só vale para a API local (localhost, 127.x ou ::1)"
            )
        _log.warning(
            "conexão sem criptografia liberada por UNIOVER_ALLOW_INSECURE; só para desenvolvimento"
        )
    return url.rstrip("/")
