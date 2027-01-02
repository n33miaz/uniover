import { signal, computed } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SessionState, type SessionUser } from '../../core/session/session-state';
import { FamilyEnterWho } from './family-enter-who';
import { words } from './family-test-kit';

const FAMILY_SEES = 'A família vê o seu nome, e quem convidou pode mudar ou tirar o seu acesso.';
const INVITER_SEES =
  'Quem convidou vê o tempo de uso e o que você faz nas TVs e PCs que compartilhar com você.';
const USE =
  'Quem administra vê o seu uso e as suas atividades, e pode limitar o tempo de TV e PC, pausar ou remover a conta. Você vê o seu uso em Perfil.';
const COMPUTER =
  'De um computador seu, o administrador vê se está ligado e o registro técnico do programa (horários, erros e comandos). Pode ligar o computador, reiniciar ou atualizar o programa e remover a conexão. Sem você compartilhar, não vê a tela, os arquivos nem o que você digita.';

function seen(el: HTMLElement): string[] {
  return [...el.querySelectorAll('p')].map(words);
}

function detailsOpen(el: HTMLElement): boolean {
  return el.querySelector('details')?.open ?? false;
}

function setupSession(user: SessionUser | null): {
  user: ReturnType<typeof signal<SessionUser | null>>;
  role: ReturnType<typeof computed<import('../../core/session/session-state').AccountRole | null>>;
} {
  const userSignal = signal(user);
  const role = computed<import('../../core/session/session-state').AccountRole | null>(() => {
    const u = userSignal();
    if (u) return u.role === 'guest' ? 'guest' : 'owner';
    return null;
  });
  return { user: userSignal, role };
}

describe('FamilyEnterWho', () => {
  let fixture: ReturnType<typeof TestBed.createComponent<FamilyEnterWho>>;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  function render(family: boolean, user: SessionUser | null): HTMLElement {
    const { user: userSignal, role } = setupSession(user);

    TestBed.configureTestingModule({
      imports: [FamilyEnterWho],
      providers: [
        {
          provide: SessionState,
          useValue: {
            user: userSignal.asReadonly(),
            role,
            manages: (area: import('../../core/session/session-state').ManagedArea) => {
              const r = role();
              return r === 'owner' || (userSignal()?.manages?.includes(area) ?? false);
            },
          },
        },
      ],
    });

    fixture = TestBed.createComponent(FamilyEnterWho);
    fixture.componentRef.setInput('family', family);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('renders only managed paragraphs with details closed when family=false and no user', () => {
    const el = render(false, null);
    expect(detailsOpen(el)).toBe(false);
    expect(seen(el)).toEqual([USE, COMPUTER]);
  });

  it('renders only managed paragraphs with details closed when family=false and user is owner', () => {
    const user: SessionUser = {
      id: '00000000-0000-4000-8000-000000000001',
      email: 'owner@exemplo.com',
      displayName: 'Owner',
      role: 'owner',
      displayNameConfirmed: true,
      permissions: [],
    };
    const el = render(false, user);
    expect(detailsOpen(el)).toBe(false);
    expect(seen(el)).toEqual([USE, COMPUTER]);
  });

  it('renders all four paragraphs with details open when family=true and user is non-owner', () => {
    const user: SessionUser = {
      id: '00000000-0000-4000-8000-000000000002',
      email: 'guest@exemplo.com',
      displayName: 'Guest',
      role: 'guest',
      displayNameConfirmed: true,
      permissions: [],
    };
    const el = render(true, user);
    expect(detailsOpen(el)).toBe(true);
    expect(seen(el)).toEqual([FAMILY_SEES, INVITER_SEES, USE, COMPUTER]);
  });

  it('renders all four paragraphs with details open when family=true and no user', () => {
    const el = render(true, null);
    expect(detailsOpen(el)).toBe(true);
    expect(seen(el)).toEqual([FAMILY_SEES, INVITER_SEES, USE, COMPUTER]);
  });

  it('renders only family paragraphs with details open when family=true and user is owner', () => {
    const user: SessionUser = {
      id: '00000000-0000-4000-8000-000000000001',
      email: 'owner@exemplo.com',
      displayName: 'Owner',
      role: 'owner',
      displayNameConfirmed: true,
      permissions: [],
    };
    const el = render(true, user);
    expect(detailsOpen(el)).toBe(true);
    expect(seen(el)).toEqual([FAMILY_SEES, INVITER_SEES]);
  });
});
