import { Component, computed, input, model, signal } from '@angular/core';
import {
  CLIMATE_MODULE,
  OFFERED,
  PermissionModel,
  PC_FILES,
  PC_MODULE,
  PC_SCREEN,
  SHOPPING_MODULE,
  TRAINING_MODULE,
  TV_PICKER_ACTIONS,
  TV_MODULE,
  VACUUM_MODULE,
  applyModel,
  giveable,
  mayGive,
  modelFits,
  modelLabel,
  modelOf,
  permissionOptionLabel,
  togglePermission,
} from './people-permissions';
import { SettingsGlyph } from './settings-glyph';

/** Cada seletor na tela tem os próprios nomes de grupo: o do convite e o da folha de edição podem estar abertos juntos. */
let nextPicker = 0;

/**
 * Seletor do que uma pessoa poderá ver e fazer: modelos prontos em cima e, embaixo, um interruptor por permissão,
 * agrupados em TV, Ar, Aspirador, Treino, Compras e Controle do PC. Serve à edição das permissões de quem já entrou.
 *
 * O toque no interruptor nunca é recusado: a escolha da pessoa vale primeiro e as dependências se acertam depois (ligar
 * uma ação da TV liga "Ver a TV"; desligar "Ver a TV" desliga as ações). Lista sem módulo nenhum não é impedida aqui:
 * quem o hospeda mostra o resumo, avisa e não deixa salvar.
 */
@Component({
  selector: 'app-people-permission-picker',
  imports: [SettingsGlyph],
  templateUrl: './people-permission-picker.html',
  styleUrls: ['./settings-shared.css', './people-permission-picker.css'],
})
export class PeoplePermissionPicker {
  /** A lista escolhida, em duas vias: quem hospeda a lê e recebe de volta cada mudança, já normalizada. */
  readonly permissions = model.required<readonly string[]>();
  /** O que quem edita pode liberar; `null`: tudo. O resto aparece apagado, com o motivo. */
  readonly allowed = input<readonly string[] | null>(null);

  protected readonly reasonId = `people-picker-${nextPicker}-reason`;
  /** Algum interruptor da tela está fora do alcance de quem edita: é quando o motivo precisa estar escrito. */
  protected readonly limited = computed(() =>
    OFFERED.some((permission) => !mayGive(permission, this.allowed())),
  );
  protected readonly modelGroup = `people-picker-${nextPicker++}-model`;
  protected readonly models: readonly PermissionModel[] = [
    'complete',
    'tv-control',
    'training',
    'custom',
  ];
  protected readonly tvModule = TV_MODULE;
  protected readonly climateModule = CLIMATE_MODULE;
  protected readonly vacuumModule = VACUUM_MODULE;
  protected readonly trainingModule = TRAINING_MODULE;
  protected readonly shoppingModule = SHOPPING_MODULE;
  protected readonly pcModule = PC_MODULE;
  protected readonly pcScreen = PC_SCREEN;
  protected readonly pcFiles = PC_FILES;
  protected readonly tvOptions: readonly string[] = [TV_MODULE, ...TV_PICKER_ACTIONS];

  /**
   * "Personalizado" escolhido de propósito enquanto a lista ainda bate com um modelo: sem isto o botão pareceria não
   * fazer nada. Qualquer interruptor mexido devolve a decisão à lista.
   */
  private readonly pickedCustom = signal(false);

  protected readonly mode = computed<PermissionModel>(() =>
    this.pickedCustom() ? 'custom' : modelOf(this.permissions()),
  );

  protected has(permission: string): boolean {
    return this.permissions().includes(permission);
  }

  /** Apagado: não dá para ligar o que quem edita não tem. O que já está ligado sempre pode sair. */
  protected locked(permission: string): boolean {
    return !this.has(permission) && !mayGive(permission, this.allowed());
  }

  protected modelLocked(model: PermissionModel): boolean {
    return !modelFits(model, this.allowed());
  }

  protected optionText(permission: string): string {
    return permissionOptionLabel(permission);
  }

  protected modelText(model: PermissionModel): string {
    return modelLabel(model);
  }

  protected pickModel(model: PermissionModel): void {
    if (model === 'custom') {
      this.pickedCustom.set(true);
      return;
    }
    this.pickedCustom.set(false);
    this.permissions.set(giveable(applyModel(this.permissions(), model), this.allowed()));
  }

  protected toggle(permission: string, event: Event): void {
    this.pickedCustom.set(false);
    this.permissions.set(
      togglePermission(this.permissions(), permission, (event.target as HTMLInputElement).checked),
    );
  }
}
