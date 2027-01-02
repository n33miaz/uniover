import type { UniOverTvRef } from '../../../core/native/native-plugins';
import type { AddTvKind } from './tv-add-api';
import type { PhoneTvAccount } from './transport/phone-tv-account';
import { PhoneTvs, isDeviceTv, phoneTvId } from './transport/phone-tvs';
import type { TvLinkQuestion } from './transport/tv-link-question';
import type { TvSummary } from './tv-types';

/**
 * A TV que aceitou este celular no passo a passo "Conectar nova TV": guardada no aparelho assim que aceita, e fora da
 * conta enquanto a pessoa ainda pode dizer qual TV é (`release`). Vive tanto quanto o passo a passo que a criou.
 */
export class TvAddAccepted {
  private accepted: UniOverTvRef | null = null;
  /** Enquanto a pessoa ainda pode dizer qual TV é, ela não entra na conta. */
  private letGo: () => void = () => undefined;

  constructor(
    private readonly phones: PhoneTvs,
    private readonly account: PhoneTvAccount,
    private readonly askLink: TvLinkQuestion,
    private readonly tvs: () => readonly TvSummary[] | null,
  ) {}

  /** A TV que aceitou este celular neste passo a passo. */
  get tv(): UniOverTvRef | null {
    return this.accepted;
  }

  /** Guardada já aqui: sair antes de "Concluir" não perde a TV que aceitou. */
  async keep(tv: UniOverTvRef): Promise<void> {
    this.accepted = tv;
    this.release();
    this.letGo = this.account.hold(tv.id);
    await this.phones.keep(tv, null);
  }

  /** A TV já pode entrar na conta. */
  release(): void {
    this.letGo();
  }

  /**
   * A TV pode já ser da conta, por um PC: só a pessoa sabe, e só entre as que podem ser ela. Devolve o id da TV na lista da
   * conta.
   */
  async link(tv: UniOverTvRef, kind: AddTvKind | undefined): Promise<string> {
    const own = phoneTvId(tv.id);
    // Pareada de novo, ela segue sendo a TV que já era.
    if (!this.phones.find(own)) return this.phones.linkedTo(tv.id) ?? own;
    // Among the TVs without a PC of the account itself, the server knows which one it is.
    const told = (await this.phones.accountHash(tv.id)) !== null;
    const choices = (this.tvs() ?? []).filter(
      (item) =>
        !isDeviceTv(item.id) &&
        !(told && item.appOnly && item.isOwner) &&
        this.phones.find(item.id) === null &&
        (item.kind === null || item.kind === kind),
    );
    const chosen = choices.length > 0 ? await this.askLink(choices) : null;
    // The person just said it is this TV, which confirms a saved pairing of it may be replaced.
    if (chosen) await this.phones.keep(tv, chosen, () => Promise.resolve(true));
    return chosen ?? own;
  }
}
