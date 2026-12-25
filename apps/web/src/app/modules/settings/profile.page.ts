import {
  Component,
  afterRenderEffect,
  computed,
  inject,
  linkedSignal,
  signal,
  viewChild,
  ElementRef,
} from '@angular/core';
import { AuthService } from '../../core/auth/auth.service';
import {
  DISPLAY_NAME_INPUT_LIMIT,
  DisplayNameFailure,
  MAX_DISPLAY_NAME,
  describeDisplayNameFailure,
  displayNameCounterText,
  displayNameIssue,
  displayNameIssueText,
  displayNameLength,
  normalizeDisplayName,
} from '../../core/auth/display-name';
import { registerUnsavedWork } from '../../core/pwa/unsaved-work';
import { DeviceData, ERASE_BY_DEFAULT, type LossCounts } from '../../core/session/device-data';
import { SessionState } from '../../core/session/session-state';
import { closeDialog, leaveDialog, onDialogBackdropClick } from '../../shared/ui/dialog-motion';
import { MyUsageSection } from './my-usage-section';
import { revealFragment } from './reveal-fragment';
import { SettingsGlyph } from './settings-glyph';
import { permissionLabels, roleLabel } from './settings-titles';
import { SettingsPageSkeleton } from './settings-page-skeleton';

/**
 * Perfil: quem a pessoa é para o app. O nome pode ser trocado a qualquer hora (campo, "Salvar" e o resultado ali mesmo,
 * sem navegar); o e-mail é só leitura; o papel aparece como "Administrador" ou "Convidado" e, para o convidado, a lista do
 * que ele pode fazer, lida das permissões que a API devolveu. Aqui também está o estado da sessão e o "Sair", com a escolha de apagar o que este aparelho guarda da
 * conta; se isso perderia algo que só existe aqui (fotos, avaliações, vídeos ou alterações não enviadas), uma folha diz o quê antes.
 *
 * Serve a todos os papéis e só usa a conta da própria pessoa (`/me`): nenhuma chamada a rota de administrador.
 */
@Component({
  selector: 'app-profile-page',
  imports: [MyUsageSection, SettingsGlyph, SettingsPageSkeleton],
  templateUrl: './profile.page.html',
  styleUrls: ['./settings-shared.css', './profile.page.css'],
})
export class ProfilePage {
  private readonly auth = inject(AuthService);
  private readonly session = inject(SessionState);
  private readonly deviceData = inject(DeviceData);

  private readonly nameInput = viewChild<ElementRef<HTMLInputElement>>('nameInput');
  private readonly leaveButton = viewChild<ElementRef<HTMLButtonElement>>('leaveButton');
  private readonly lossSheet = viewChild<ElementRef<HTMLDialogElement>>('lossSheet');

  protected readonly user = this.session.user;
  protected readonly status = this.session.status;
  protected readonly role = this.session.role;
  protected readonly roleText = computed(() => roleLabel(this.role()));
  protected readonly isGuest = this.session.isGuest;
  protected readonly abilities = computed(() => permissionLabels(this.session.permissions()));

  protected readonly inputLimit = DISPLAY_NAME_INPUT_LIMIT;

  private readonly savedName = computed(() => this.user()?.displayName ?? '');

  /** O texto do campo: recomeça no nome da conta sempre que ele muda (ao carregar e depois de salvar). */
  protected readonly name = linkedSignal(() => this.savedName());
  protected readonly saving = signal(false);
  protected readonly saved = signal(false);
  protected readonly failure = signal<DisplayNameFailure | null>(null);
  protected readonly submitted = signal(false);
  protected readonly touched = signal(false);

  protected readonly loggingOut = signal(false);
  /** Apagar também os dados do aparelho: começa pelo papel da conta e a pessoa muda antes de sair. */
  protected readonly erase = linkedSignal(() => {
    const role = this.role();
    return role !== null && ERASE_BY_DEFAULT[role];
  });
  /** O que a pessoa perderia ao apagar; enquanto há texto, a folha está aberta. */
  protected readonly lossText = signal<string | null>(null);

  protected readonly counter = computed(() => displayNameCounterText(this.name()));
  protected readonly overLimit = computed(() => displayNameLength(this.name()) > MAX_DISPLAY_NAME);
  protected readonly dirty = computed(() => normalizeDisplayName(this.name()) !== this.savedName());

  constructor() {
    revealFragment();
    // Nome mudado e ainda não salvo: a recarga automática de atualização espera, e o toque no aviso pergunta.
    registerUnsavedWork(() => this.dirty());
    afterRenderEffect(() => {
      const dialog = this.lossSheet()?.nativeElement;
      if (!dialog || dialog.open) return;
      dialog.showModal();
      onDialogBackdropClick(dialog, () => this.stay());
    });
  }

  protected readonly nameError = computed(() => {
    const issue = displayNameIssue(this.name());
    if (issue && (issue === 'too-long' || this.touched() || this.submitted())) {
      return displayNameIssueText(issue);
    }
    const failure = this.failure();
    return failure?.kind === 'field' ? failure.field : null;
  });

  protected readonly banner = computed(() => {
    const failure = this.failure();
    return failure && failure.kind !== 'field' ? failure : null;
  });

  protected readonly sessionText = computed(() => {
    switch (this.status()) {
      case 'authenticated':
        return $localize`:@@settings.session.active:Acesso ativo.`;
      case 'pending':
        return $localize`:@@settings.session.pending:Acesso a confirmar: sem conexão. Nada foi apagado e o app confirma sozinho quando a conexão voltar.`;
      case 'anonymous':
        return $localize`:@@settings.session.anonymous:Sem acesso.`;
      default:
        return $localize`:@@settings.session.unknown:Verificando o acesso…`;
    }
  });

  /** Letra do avatar: a primeira do nome (ou do e-mail, se o nome vier vazio). */
  protected readonly initial = computed(() => {
    const user = this.user();
    return (user?.displayName.trim() || user?.email || '?').charAt(0).toLocaleUpperCase('pt-BR');
  });

  protected edit(value: string): void {
    this.name.set(value);
    this.saved.set(false);
    this.failure.set(null);
  }

  protected async save(event: Event): Promise<void> {
    event.preventDefault();
    if (this.saving()) return;
    this.submitted.set(true);
    this.saved.set(false);
    this.failure.set(null);
    if (displayNameIssue(this.name())) {
      this.nameInput()?.nativeElement.focus();
      return;
    }

    this.saving.set(true);
    try {
      await this.auth.updateDisplayName(normalizeDisplayName(this.name()));
      this.submitted.set(false);
      this.touched.set(false);
      this.saved.set(true);
    } catch (error) {
      const failure = describeDisplayNameFailure(error);
      this.failure.set(failure);
      if (failure.kind === 'field') this.nameInput()?.nativeElement.focus();
    } finally {
      this.saving.set(false);
    }
  }

  protected async logout(): Promise<void> {
    const accountId = this.session.accountId();
    if (!this.erase() || accountId === null) return this.leave(false);
    this.loggingOut.set(true);
    const losses = await this.deviceData.lossCounts(accountId);
    this.loggingOut.set(false);
    if (losses && Object.values(losses).every((count) => count === 0)) return this.leave(true);
    this.lossText.set(lossTextOf(losses));
  }

  protected async leave(eraseDeviceData: boolean): Promise<void> {
    if (this.loggingOut()) return;
    this.loggingOut.set(true);
    this.closeSheet();
    try {
      await this.auth.logout({ eraseDeviceData });
    } finally {
      this.loggingOut.set(false);
    }
  }

  /** Desistiu de sair: a folha desce e o foco volta para o "Sair". */
  protected stay(event?: Event): void {
    event?.preventDefault(); // quem tira a folha do DOM é a página; evita o fechamento duplo do navegador
    this.closeSheet(() => this.leaveButton()?.nativeElement.focus());
  }

  private closeSheet(then?: () => void): void {
    const dialog = this.lossSheet()?.nativeElement;
    if (!dialog) return;
    leaveDialog(dialog, () => {
      closeDialog(dialog);
      this.lossText.set(null);
      then?.();
    });
  }
}

function lossTextOf(losses: LossCounts | null): string {
  if (losses === null) {
    return $localize`:@@settings.profile.loss-unknown:Não deu para conferir o que existe só neste aparelho. Pode haver fotos, avaliações, vídeos salvos ou alterações não enviadas. Se você apagar, não dá para recuperar.`;
  }
  const { photos, assessments, videos, unsent } = losses;
  const parts = [
    photos === 1
      ? $localize`:@@settings.profile.loss-photos-one:1 foto`
      : photos > 1 && $localize`:@@settings.profile.loss-photos-many:${photos}:count: fotos`,
    assessments === 1
      ? $localize`:@@settings.profile.loss-assessments-one:1 avaliação`
      : assessments > 1 &&
        $localize`:@@settings.profile.loss-assessments-many:${assessments}:count: avaliações`,
    videos === 1
      ? $localize`:@@settings.profile.loss-videos-one:1 vídeo salvo`
      : videos > 1 &&
        $localize`:@@settings.profile.loss-videos-many:${videos}:count: vídeos salvos`,
    unsent === 1
      ? $localize`:@@settings.profile.loss-unsent-one:1 alteração não enviada`
      : unsent > 1 &&
        $localize`:@@settings.profile.loss-unsent-many:${unsent}:count: alterações não enviadas`,
  ].filter((part) => part !== false);
  const list = new Intl.ListFormat('pt-BR').format(parts);
  return $localize`:@@settings.profile.loss-text:Só neste aparelho: ${list}:list:. Se você apagar, não dá para recuperar.`;
}
