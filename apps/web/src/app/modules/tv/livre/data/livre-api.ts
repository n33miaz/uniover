import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, Injector, inject } from '@angular/core';
import { APP_CONFIG } from '../../../../core/config/app-config';
import type { UniOverTvLivreRequest } from '../../../../core/native/native-plugins';
import { SessionState } from '../../../../core/session/session-state';
import { phoneCommandFailure, phoneErrorCode } from '../../data/transport/phone-errors';
import { PhoneTools } from '../../data/transport/phone-tools';
import { type PhoneTv, isPhoneTv } from '../../data/transport/phone-tvs';
import { TvJoined } from '../../data/tv-joined';
import { TvSelection } from '../../data/tv-selection';
import {
  LivrePhoneStore,
  base64ToBlob,
  blobToBase64,
  phoneLivreFailure,
  phoneNotice,
} from './livre-phone';
import { LivreConfig, TvLivreView, parseLivreView } from './livre-types';

const BASE = `${APP_CONFIG.apiBase}/v1/tv/livre`;

/** The phone takes the request: the TV, and what the server or this device keeps of it (settings, photo, revision). */
interface PhoneRoute {
  readonly tv: PhoneTv;
  readonly kept: TvLivreView;
}

/**
 * Cliente das rotas do TV Livre (`/v1/tv/livre`). Segue o `TvApi`: o `HttpClient` é buscado só na hora da chamada, a
 * TV em uso vai em `?tvId=` quando já é conhecida (lida no instante da chamada) e nada passa pela fila offline, porque
 * instalar, aplicar e voltar ao original são ações sobre uma TV real, em tempo real: um pedido velho executado depois
 * seria pior do que nenhum. Quase tudo devolve o estado inteiro (`TvLivreView`), que a tela adota como está.
 *
 * No app, sem o PC da TV, quem faz é o celular (`route`): a tela não sabe por onde o pedido foi. A configuração e a foto de
 * uma TV da conta continuam no servidor; as de uma TV só do celular ficam nele.
 */
@Injectable({ providedIn: 'root' })
export class TvLivreApi {
  private readonly injector = inject(Injector);
  private readonly selection = inject(TvSelection);
  private readonly joined = inject(TvJoined);
  private readonly session = inject(SessionState);
  private readonly tools = inject(PhoneTools);
  private readonly phoneStore = inject(LivrePhoneStore);

  private get http(): HttpClient {
    return this.injector.get(HttpClient);
  }

  private target(): { params?: { tvId: string } } {
    const tvId = this.selection.tvId();
    return tvId ? { params: { tvId } } : {};
  }

  private view(dto: unknown): TvLivreView {
    const view = parseLivreView(dto);
    if (!view) throw new Error('Estado do TV Livre em formato inesperado.');
    return view;
  }

  private async read(): Promise<TvLivreView> {
    return this.view(await this.joined.send(this.http.get<unknown>(BASE, this.target())));
  }

  /** The TV in use, when only this phone knows it: the server has nothing of it. */
  private get ownTv(): string | null {
    const tvId = this.selection.tvId();
    return isPhoneTv(tvId) ? tvId : null;
  }

  /** `null` at once in a browser, where a request goes out without waiting for anything. */
  private route(): Promise<PhoneRoute | null> | null {
    return this.tools.present ? this.findRoute() : null;
  }

  /**
   * The phone takes a TV only it knows, always. One of the account only without the PC, or when the way back to the original
   * home screen is in this phone.
   */
  private async findRoute(): Promise<PhoneRoute | null> {
    const tvId = this.selection.tvId();
    const tv = await this.tools.reach('livre', tvId);
    if (tvId !== null && isPhoneTv(tvId)) {
      if (tv) return { tv, kept: this.keptHere(tvId) };
      throw phoneCommandFailure(this.tools.reaches(tvId) ? 'adb_unauthorized' : 'unreachable');
    }
    if (!tv) return null;
    const kept = await this.read();
    return kept.available && !this.phoneStore.changed(tv.tvId) ? null : { tv, kept };
  }

  private keptHere(tvId: string): TvLivreView {
    return this.view({
      available: true,
      config: this.phoneStore.config(tvId),
      hasPhoto: this.phoneStore.photo(tvId) !== null,
    });
  }

  private async byPhone(
    { tv, kept }: PhoneRoute,
    request: UniOverTvLivreRequest,
  ): Promise<TvLivreView> {
    let state;
    try {
      state = await this.tools.livre(tv, request);
    } catch (error) {
      throw phoneLivreFailure(phoneErrorCode(error));
    }
    const changed = state.factoryLauncher ? true : undefined;
    if (this.phoneStore.changed(tv.tvId) !== (changed ?? false)) {
      this.phoneStore.keep(tv.tvId, { changed });
    }
    return this.view({
      ...state,
      available: true,
      extended: true,
      stateAt: new Date().toISOString(),
      config: kept.config,
      hasPhoto: kept.hasPhoto,
      revision: kept.revision,
      notice: phoneNotice(state.notice),
    });
  }

  /** One action, by the phone or by `path` of the API. */
  private async act(
    path: string,
    body: unknown,
    request: UniOverTvLivreRequest,
  ): Promise<TvLivreView> {
    const route = this.route();
    const phone = route && (await route);
    return phone
      ? this.byPhone(phone, request)
      : this.view(
          await this.joined.send(this.http.post<unknown>(`${BASE}/${path}`, body, this.target())),
        );
  }

  async get(): Promise<TvLivreView> {
    const route = this.route();
    const phone = route && (await route);
    return phone ? this.byPhone(phone, { action: 'status' }) : this.read();
  }

  /** Pede ao agente o estado de agora (o `status` do contrato) e devolve o que ele relatou. */
  refresh(): Promise<TvLivreView> {
    return this.act('refresh', null, { action: 'status' });
  }

  /** Guarda a configuração sem aplicá-la na TV; a API a valida com rigor (e o app, ao aplicar). */
  async saveConfig(config: LivreConfig): Promise<TvLivreView> {
    const route = this.route();
    const phone = route && (await route);
    const own = this.ownTv;
    let kept: TvLivreView;
    if (own) {
      this.phoneStore.keep(own, { config });
      kept = this.keptHere(own);
    } else {
      kept = this.view(
        await this.joined.send(this.http.put<unknown>(`${BASE}/config`, config, this.target())),
      );
    }
    return phone ? this.byPhone({ ...phone, kept }, { action: 'status' }) : kept;
  }

  /** Manda a foto (se o fundo é a foto) e a configuração guardada à TV, com uma revisão nova. */
  async apply(): Promise<TvLivreView> {
    const route = this.route();
    const phone = route && (await route);
    if (!phone) {
      return this.view(
        await this.joined.send(this.http.post<unknown>(`${BASE}/apply`, null, this.target())),
      );
    }
    const { config, hasPhoto, revision } = phone.kept;
    const photo = config.wallpaper.type === 'photo' && hasPhoto ? await this.photo() : null;
    return this.byPhone(phone, {
      action: 'apply',
      config,
      revision,
      ...(photo && { photo: await blobToBase64(photo) }),
    });
  }

  install(): Promise<TvLivreView> {
    return this.act('install', null, { action: 'install' });
  }

  setHome(disableFactory: boolean): Promise<TvLivreView> {
    return this.act('set-home', { disableFactory }, { action: 'set-home', disableFactory });
  }

  /** "Voltar ao Original": devolve a tela inicial de fábrica e, por padrão, desinstala o TV Livre. */
  restore(uninstall = true): Promise<TvLivreView> {
    return this.act('restore', { uninstall }, { action: 'restore', uninstall });
  }

  /**
   * Abre o Modo Dormir. `minutes` é o tempo até a TV acordar sozinha (0 só acorda com tecla) e vai no pedido, para valer
   * mesmo sem a configuração aplicada; sem ele vale o da configuração que a TV já tem. Numa TV da conta o pedido de um
   * convidado é sempre do servidor, que sabe o que ele pode; e só o dono instala o TV Livre por este pedido.
   */
  async sleep(minutes?: number): Promise<void> {
    const guest = this.session.isGuest();
    const route = guest && !this.ownTv ? null : this.route();
    const phone = route && (await route);
    if (phone) {
      await this.byPhone(phone, {
        action: 'sleep',
        ...(minutes !== undefined && { minutes }),
        install: !guest,
      });
      return;
    }
    await this.joined.send(
      this.http.post(`${BASE}/sleep`, minutes === undefined ? null : { minutes }, this.target()),
    );
  }

  /** Envia o JPEG já reduzido (a API recusa mais de 400 KiB e o que não começa como JPEG). */
  async putPhoto(jpeg: Blob): Promise<void> {
    const own = this.ownTv;
    if (own) {
      this.phoneStore.keep(own, { photo: await blobToBase64(jpeg) });
      return;
    }
    await this.joined.send(
      this.http.put(`${BASE}/photo`, jpeg, {
        ...this.target(),
        headers: { 'Content-Type': 'image/jpeg' },
      }),
    );
  }

  /** A foto guardada, ou `null` quando não há (404). */
  async photo(): Promise<Blob | null> {
    const own = this.ownTv;
    if (own) {
      const photo = this.phoneStore.photo(own);
      return photo === null ? null : base64ToBlob(photo);
    }
    try {
      return await this.joined.send(
        this.http.get(`${BASE}/photo`, { ...this.target(), responseType: 'blob' }),
      );
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.status === 404) return null;
      throw error;
    }
  }

  async deletePhoto(): Promise<void> {
    const own = this.ownTv;
    if (own) {
      this.phoneStore.keep(own, { photo: undefined });
      return;
    }
    await this.joined.send(this.http.delete(`${BASE}/photo`, this.target()));
  }
}
