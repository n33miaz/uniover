using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.BuildingBlocks.AgentProtocol.Generated;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>As capacidades do <c>hello</c> que o controle do PC exige do agente.</summary>
internal static partial class PcMessages
{
    /// <summary>Capacidade do <c>hello</c> de quem tem o controle do PC ligado.</summary>
    public const string Capability = "pc.control.v1";

    /// <summary>
    /// Capacidade do <c>hello</c> de quem entende <c>pc.key.v2</c> (teclas novas, repetição e segurar modificador). Só o
    /// agente que a declara recebe a v2; a API manda a v1 sempre que o pedido cabe nela.
    /// </summary>
    public const string KeyV2Capability = "pc.key.v2";

    /// <summary>
    /// Capacidade do <c>hello</c> de quem entende <c>pc.text.v2</c> (apagar, digitar e apertar uma tecla numa mensagem só).
    /// </summary>
    public const string TextV2Capability = "pc.text.v2";

    /// <summary>
    /// Capacidade do <c>hello</c> de quem entende <c>pc.text.v3</c> (a edição da v2 com quebra de linha e tabulação dentro do
    /// texto: o texto colado com várias linhas vai inteiro, em ordem, em vez de um pedido por linha).
    /// </summary>
    public const string TextV3Capability = "pc.text.v3";

    /// <summary>
    /// Capacidade do <c>hello</c> de quem entende <c>pc.click.v2</c> (clique com modificadores e com o intervalo do toque anterior).
    /// </summary>
    public const string ClickV2Capability = "pc.click.v2";

    /// <summary>
    /// Capacidade do <c>hello</c> de quem entende <c>pc.pointer.zoom.v1</c> (o zoom da pinça: Ctrl apertado e a roda do mouse). É uma
    /// mensagem nova, sem v1 equivalente: só o agente que a declara a recebe.
    /// </summary>
    public const string ZoomCapability = "pc.pointer.zoom.v1";

    /// <summary>
    /// Capacidade do <c>hello</c> de quem entende <c>pc.volume.v1</c> (volume absoluto, de 0 a 100, e mudo) e manda o nível de agora em
    /// <c>pc.volume.state.v1</c>. Mensagem nova, sem v1 equivalente: só o agente que a declara a recebe.
    /// </summary>
    public const string VolumeCapability = "pc.volume.v1";

    /// <summary>
    /// Capacidade do <c>hello</c> de quem entende <c>pc.power.v2</c> (reiniciar, encerrar a sessão, hibernar e apagar o monitor, além das
    /// quatro ações da v1). A API manda a v1 sempre que a ação cabe nela; só as quatro novas dependem desta capacidade.
    /// </summary>
    public const string PowerV2Capability = "pc.power.v2";

    /// <summary>
    /// Capacidade do <c>hello</c> de quem hiberna: o agente só a declara com a hibernação ligada no PC (e com <see cref="PowerV2Capability"/>).
    /// Sem ela <c>HIBERNATE</c> volta como 409 <c>pc-key-unsupported</c>, sem enviar nada, e o app nem mostra o botão.
    /// </summary>
    public const string HibernateCapability = "pc.power.hibernate.v1";

    /// <summary>
    /// Capacidade de quem aceita o <c>countdownId</c> no cancelamento (<c>pc.power.v1</c>) e só cancela a contagem que o app mostra. Sem ela o
    /// campo nem sai (o corpo de um agente anterior é fechado) e o cancelamento atinge a contagem que estiver em andamento.
    /// </summary>
    public const string PowerCancelCapability = "pc.power.cancel.v1";

    /// <summary>
    /// Capacidade de quem espera a confirmação de cada desfecho de contagem (<c>pc.power.outcome.ack.v1</c>) e o reenvia até ela chegar. Sem ela
    /// a confirmação nem sai (um agente anterior recusaria o tipo).
    /// </summary>
    public const string PowerOutcomeAckCapability = "pc.power.outcome.ack.v1";

    /// <summary>
    /// Capacidade do <c>hello</c> de quem agenda o desligamento (<c>delaySeconds</c> no <c>SHUTDOWN</c> da <c>pc.power.v1</c>) e avisa o que
    /// está esperando. Sem ela nada é enviado (o corpo de um agente anterior é fechado) e o app nem mostra a escolha.
    /// </summary>
    public const string PowerScheduleCapability = "pc.power.schedule.v1";

    /// <summary>
    /// Capacidade do <c>hello</c> de quem lê e troca o que o PC faz ao fechar a tampa (<c>pc.power.lid.v1</c>, respondida por
    /// <c>pc.power.lid.state.v1</c>). O agente só a declara num PC com tampa: sem ela nada é enviado e o app nem mostra a escolha.
    /// </summary>
    public const string LidCapability = "pc.power.lid.v1";

    /// <summary>A capacidade que uma ação da <c>pc.power.v2</c> exige: hibernar pede a sua; as outras, a da v2.</summary>
    public static string PowerV2CapabilityFor(PcPowerV2BodyAction action) =>
        action == PcPowerV2BodyAction.Hibernate ? HibernateCapability : PowerV2Capability;

    /// <summary>
    /// Capacidade do <c>hello</c> de quem entende <c>pc.media.query.v1</c> e responde com <c>pc.media.state.v1</c> (o que o Windows diz estar
    /// tocando). Mensagem nova, sem v1 equivalente: só o agente que a declara a recebe.
    /// </summary>
    public const string MediaStateCapability = "pc.media.state.v1";

    /// <summary>
    /// Capacidade do <c>hello</c> de quem lê (<c>pc.clipboard.query.v1</c>, respondida por <c>pc.clipboard.v1</c>) e troca
    /// (<c>pc.clipboard.set.v1</c>) o texto da área de transferência do PC. Só o agente que a declara recebe essas mensagens.
    /// </summary>
    public const string ClipboardCapability = "pc.clipboard.v1";

    /// <summary>Capacidade do canal direto (WebRTC): o agente só a declara depois de a API a listar em <c>features</c>.</summary>
    public const string RtcCapability = "pc.rtc.v1";

    /// <summary>
    /// Capacidade de quem leva também as teclas e o texto da TV pelo canal direto (o escopo <c>tv</c> da oferta): o agente só a declara com TV
    /// configurada, canal direto do PC e depois de a API a listar em <c>features</c>. Sem ela a oferta nem leva o campo <c>scopes</c> (o esquema
    /// de um agente anterior é fechado) e a TV segue pela nuvem.
    /// </summary>
    public const string TvRtcCapability = "tv.rtc.v1";

    /// <summary>
    /// Capacidade de quem, ao reconectar, avisa os canais diretos que ficaram abertos (<c>pc.rtc.reconcile.v1</c>) para a API reconhecê-los
    /// depois de reiniciar. Só a quem a declara a oferta leva o <c>ticket</c> (o esquema de um agente anterior
    /// é fechado) e só a quem a declara a API aceita <c>pc.rtc.reconcile.v1</c> e manda <c>pc.rtc.reconciled.v1</c>.
    /// </summary>
    public const string RtcReconcileCapability = "pc.rtc.reconcile.v1";

    public const string ScreenRtcCapability = "pc.screen.v1";

    /// <summary>
    /// Capacidade de quem entende <c>pc.files.*</c> e o escopo <c>files</c> do canal direto. O agente só a declara com os arquivos ligados no
    /// PC e depois de a API a listar em <c>features</c> (<see cref="DevicesModuleOptions.PcFiles"/>).
    /// </summary>
    public const string FilesCapability = "pc.files.v1";

    /// <summary>
    /// Capacidade de quem diz se os arquivos estão ativos e os desliga a pedido (<c>pc.files.access.*</c>). O agente a declara com os arquivos
    /// ligados ou desligados no PC; nenhuma mensagem os liga.
    /// </summary>
    public const string FilesAccessCapability = "pc.files.access.v1";

    /// <summary>
    /// Capacidade de quem aceita o <c>operationId</c> no envelope dos comandos do PC (o código do pedido HTTP, para ligar o registro da API ao do
    /// agente). O envelope de um agente anterior é fechado: sem a capacidade o campo nem sai.
    /// </summary>
    public const string OperationCapability = "pc.op.v1";

    /// <summary>
    /// The agent does the same operation only once, and takes it in the scroll too. A move never carries it.
    /// </summary>
    public const string OnceCapability = AgentOperations.OnceCapability;

    /// <summary>
    /// Capacidade de quem aceita <c>deviceId</c> e <c>deviceName</c> no envelope e faz o dono aprovar, no PC, o aparelho novo. Sem ela os campos
    /// nem saem e o agente não pergunta nada.
    /// </summary>
    public const string DeviceCapability = "pc.device.v1";

    /// <summary>
    /// Capacidade de quem aceita o <c>target</c> no corpo de <c>pc.key.*</c> e <c>pc.text.*</c>: o programa que precisa estar em primeiro
    /// plano (o controle do YouTube só aperta tecla com o navegador na frente). Sem ela o campo nunca sai: um pedido com <c>target</c> para um
    /// agente que não confere a janela volta como "atualize o agente", e não como uma tecla sem proteção.
    /// </summary>
    public const string TargetCapability = "pc.target.v1";

    /// <summary>
    /// The agent takes the <c>owner</c> mark in the mouse and keyboard commands and in the offer of the control channel: what goes with it is
    /// from the account that paired the PC. Without the capability the field never leaves (the body of an earlier agent is closed), and an
    /// agent that declared it takes a command without the mark as one from another account.
    /// </summary>
    public const string OwnerCapability = "pc.owner.v1";
}
