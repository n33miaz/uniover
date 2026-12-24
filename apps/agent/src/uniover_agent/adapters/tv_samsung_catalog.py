"""Apps conhecidos e teclas do controle das TVs Samsung Tizen: só tabelas, sem estado nem rede."""

# Estes identificadores são publicados só quando o endpoint da própria TV confirma que o app está
# instalado. A Samsung não disponibiliza uma lista confiável de apps em todos os modelos Tizen.
SAMSUNG_APP_IDS = (
    "111299001912",  # YouTube
    "3201907018807",  # Netflix
    "3201910019365",  # Prime Video
    "3201901017640",  # Disney+
    "3201606009684",  # Spotify
    "3201908019022",  # Globoplay
    "3201908019041",  # Apple Music
    "3202301029760",  # Max
    "3201601007230",  # HBO Max
    "3201611010983",  # YouTube Kids
    "3201807016597",  # Apple TV
    "3201808016802",  # Pluto TV
    "3201710014981",  # Paramount+
    "3201608010191",  # Deezer
    "3202203026841",  # Twitch
    "3202010022079",  # Internet
)

# Apps com ícone do próprio produto no app (`KNOWN_ICON_PATHS`), mesmo sem a imagem da TV.
SAMSUNG_DRAWN_APP_IDS = (*SAMSUNG_APP_IDS, "com.samsung.tv.tvPlusDeeplinker")

# Teclas aceitas pelo contrato da API, traduzidas para o nome do controle Samsung.
SAMSUNG_KEYS: dict[str, str] = {
    "UP": "KEY_UP",
    "DOWN": "KEY_DOWN",
    "LEFT": "KEY_LEFT",
    "RIGHT": "KEY_RIGHT",
    "OK": "KEY_ENTER",
    "BACK": "KEY_RETURN",
    "HOME": "KEY_HOME",
    "MENU": "KEY_MENU",
    "VOLUME_UP": "KEY_VOLUP",
    "VOLUME_DOWN": "KEY_VOLDOWN",
    "MUTE": "KEY_MUTE",
    "CHANNEL_UP": "KEY_CHUP",
    "CHANNEL_DOWN": "KEY_CHDOWN",
    "PLAY_PAUSE": "KEY_PLAY_PAUSE",
    "PLAY": "KEY_PLAY",
    "PAUSE": "KEY_PAUSE",
    "STOP": "KEY_STOP",
    "REWIND": "KEY_REWIND",
    "FAST_FORWARD": "KEY_FF",
    "MEDIA_NEXT": "KEY_NEXT",
    "MEDIA_PREVIOUS": "KEY_PREVIOUS",
    "POWER": "KEY_POWER",
    "INFO": "KEY_INFO",
    "INPUT": "KEY_SOURCE",
    "GUIDE": "KEY_GUIDE",
    "TOOLS": "KEY_TOOLS",
    "CHANNEL_LIST": "KEY_CH_LIST",
    "PREVIOUS_CHANNEL": "KEY_PRECH",
    "EXIT": "KEY_EXIT",
    "RED": "KEY_RED",
    "GREEN": "KEY_GREEN",
    "YELLOW": "KEY_YELLOW",
    # No controle Samsung a tecla azul se chama CYAN.
    "BLUE": "KEY_CYAN",
    "SUBTITLE": "KEY_CAPTION",
    "ASPECT": "KEY_PICTURE_SIZE",
    "SLEEP": "KEY_SLEEP",
    "E_MANUAL": "KEY_EMANUAL",
    **{f"NUM_{number}": f"KEY_{number}" for number in range(10)},
}


# Teclas além das básicas que o app oferece como botões extras (o agente declara as que a TV tem).
SAMSUNG_OPTIONAL_KEYS: tuple[str, ...] = (
    "INPUT",
    "INFO",
    "GUIDE",
    "TOOLS",
    "CHANNEL_LIST",
    "PREVIOUS_CHANNEL",
    "EXIT",
    "PLAY",
    "PAUSE",
    "STOP",
    "REWIND",
    "FAST_FORWARD",
    "RED",
    "GREEN",
    "YELLOW",
    "BLUE",
    "SUBTITLE",
    "ASPECT",
    "SLEEP",
    "E_MANUAL",
)
