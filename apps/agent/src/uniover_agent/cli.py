"""Command-line parser for the agent entry point."""

import argparse
from pathlib import Path


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="uniover-agent", description="Agente local do UniOver.")
    sub = parser.add_subparsers(dest="command")
    run_parser = sub.add_parser("run", help="conecta à API e roda em primeiro plano (padrão)")
    run_parser.add_argument(
        "--handover",
        action="store_true",
        help="chamado pelo supervisor: conecta com a versão anterior ainda servindo e a substitui",
    )
    pair_parser = sub.add_parser("pair", help="pareia este PC com um código curto")
    pair_parser.add_argument("--name", help="nome do agente (padrão: nome do computador)")
    pair_parser.add_argument(
        "--if-needed", action="store_true", help="não pareia de novo se este PC já está pareado"
    )
    pair_parser.add_argument(
        "--installing",
        action="store_true",
        help="chamado pelo instalador: a página segue em andamento depois do pareamento",
    )
    pair_parser.add_argument(
        "--no-browser", action="store_true", help="não abre a página local do QR no navegador"
    )
    sub.add_parser("status", help="mostra se há token e se a API responde")
    sub.add_parser(
        "restart",
        help="pede ao supervisor que reinicie o agente (a bandeja continua; sem matar processo)",
    )
    pair_parser.add_argument(
        "--no-site",
        action="store_true",
        help="na instalação, só o QR: não abre a página de conectar no navegador",
    )
    tv_parser = sub.add_parser("tv-pair", help="pareia o agente com a TV (código mostrado na tela)")
    tv_parser.add_argument("--kind", choices=("android", "samsung", "roku"), help="tipo da TV")
    tv_parser.add_argument("--host", help="endereço IP da TV (padrão: UNIOVER_TV_HOST)")
    tv_parser.add_argument("--name", help="nome da pasta do certificado (padrão: UNIOVER_TV_NAME)")
    tv_parser.add_argument(
        "--installing",
        action="store_true",
        help="chamado pelo instalador (sem console): o código da TV é pedido numa janela",
    )
    tv_parser.add_argument(
        "--code-on-phone",
        action="store_true",
        help="Android TV sem pareamento: não pede o código no PC (o app do celular pede depois)",
    )
    tv_parser.add_argument(
        "--if-needed", action="store_true", help="não pareia de novo uma TV que já está pareada"
    )
    find_parser = sub.add_parser(
        "tv-find", help="procura a TV na rede local e grava o endereço no agent.toml"
    )
    find_parser.add_argument(
        "--kind", choices=("android", "samsung", "roku"), help="só este tipo de TV"
    )
    update_parser = sub.add_parser(
        "self-update", help="atualiza o agente instalado se a versão pública mudou"
    )
    update_parser.add_argument(
        "--no-sync", action="store_true", help="não roda `uv sync` depois (o instalador faz)"
    )
    update_parser.add_argument(
        "--apply",
        action="store_true",
        help="troca para a versão já preparada (espera a TV e o PC ficarem parados)",
    )
    diagnose_parser = sub.add_parser(
        "diagnose", help="confere a saúde deste agente (pasta, início automático, API, TV)"
    )
    diagnose_parser.add_argument(
        "--repair", action="store_true", help="também aplica os reparos seguros que existirem"
    )
    sub.add_parser(
        "tv-volume", help="mostra por quais caminhos o agente consegue ler o volume da TV (só lê)"
    )
    pc_parser = sub.add_parser(
        "pc-control", help="liga ou desliga o controle deste PC pelo app (mouse, teclado, mídia)"
    )
    pc_parser.add_argument(
        "state", choices=("on", "off", "status"), help="`on` liga, `off` desliga, `status` mostra"
    )
    files_parser = sub.add_parser(
        "pc-files", help="liga ou desliga a troca de arquivos deste PC com o celular"
    )
    files_states = files_parser.add_subparsers(dest="state", required=True)
    # `grant` é só do instalador: a permissão que a pessoa acabou de aceitar na janela dele.
    for state, text in {
        "on": "liga",
        "off": "desliga",
        "status": "mostra",
        "grant": argparse.SUPPRESS,
    }.items():
        files_states.add_parser(state, help=text)
    manager_parser = files_states.add_parser(
        "manager", help="o mesmo para o gerenciador (as pastas do usuário e as mudanças)"
    )
    manager_parser.add_argument(
        "manager_state",
        choices=("on", "off", "status"),
        help="`on` liga, `off` desliga, `status` mostra",
    )
    hotspot_parser = sub.add_parser(
        "pc-hotspot", help="consulta o hotspot móvel do Windows (só leitura, ADR 0032)"
    )
    hotspot_parser.add_argument(
        "action", choices=("status",), help="`status` mostra o que o Windows permite e o estado"
    )
    presence_parser = sub.add_parser(
        "presence",
        help="instala ou tira o serviço que mostra no app o PC ligado mesmo sem sessão (pede UAC)",
    )
    presence_parser.add_argument(
        "action",
        choices=("install", "uninstall", "status", "plan"),
        help="`install` instala, `uninstall` tira, `status` mostra; `plan` é só do instalador",
    )
    secure_parser = sub.add_parser(
        "secure-desktop",
        help="instala ou tira o serviço que leva o controle à tela de bloqueio e ao UAC (pede UAC)",
    )
    secure_parser.add_argument(
        "action",
        choices=(
            *("install", "uninstall", "status", "lock-on", "lock-off"),
            *("prelogon-on", "prelogon-off"),
        ),
        help="`install` instala, `uninstall` tira, `status` mostra; `lock-on` liga ou atualiza e "
        "`lock-off` desliga a trava da tela de bloqueio; `prelogon-on` liga e `prelogon-off` "
        "desliga o acesso antes de entrar no Windows",
    )
    secure_parser.add_argument(
        "--extra-range",
        action="append",
        default=[],
        metavar="FAIXA",
        help="só com `prelogon-on`: faixa de uma VPN roteada (CIDR); repita ou separe por vírgula",
    )
    desktop_service = sub.add_parser("desktop-service", help=argparse.SUPPRESS)
    desktop_service.add_argument("--console", action="store_true", help=argparse.SUPPRESS)
    desktop_helper = sub.add_parser("desktop-helper", help=argparse.SUPPRESS)
    desktop_helper.add_argument("--session", type=int, required=True, help=argparse.SUPPRESS)
    desktop_helper.add_argument("--user-sid", required=True, help=argparse.SUPPRESS)
    sub.add_parser("tray", help=argparse.SUPPRESS)
    service_parser = sub.add_parser("presence-service", help=argparse.SUPPRESS)
    service_parser.add_argument("--console", action="store_true", help=argparse.SUPPRESS)
    service_parser.add_argument("--data-dir", type=Path, default=None, help=argparse.SUPPRESS)
    return parser
