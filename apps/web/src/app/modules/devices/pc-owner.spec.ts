import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../core/session/session-state';
import { AccountSwitch } from './account-switch';
import { PcOwner } from './pc-owner';
import type { SessionUser } from '../../core/session/session-state';

function mockSessionState() {
  const userSignal = signal<SessionUser | null>(null);
  const knownPermissionsSignal = signal<readonly string[] | null>(null);

  return {
    user: userSignal.asReadonly(),
    knownPermissions: knownPermissionsSignal.asReadonly(),
    setUser: (user: SessionUser | null) => userSignal.set(user),
    setKnownPermissions: (perms: readonly string[] | null) => knownPermissionsSignal.set(perms),
  };
}

function mockAccountSwitch(leaving = false) {
  return { leaving: signal(leaving) };
}

describe('PcOwner (app-pc-owner)', () => {
  let session: ReturnType<typeof mockSessionState>;
  let accountSwitch: ReturnType<typeof mockAccountSwitch>;

  beforeEach(() => {
    session = mockSessionState();
    accountSwitch = mockAccountSwitch();

    TestBed.configureTestingModule({
      imports: [PcOwner],
      providers: [
        { provide: SessionState, useValue: session },
        { provide: AccountSwitch, useValue: accountSwitch },
      ],
    });
  });

  function createFixture(
    inputs: { state?: 'will' | 'is' | 'signed'; canSwitch?: boolean; busy?: boolean } = {},
  ) {
    const fixture = TestBed.createComponent(PcOwner);
    fixture.componentRef.setInput('state', inputs.state ?? 'will');
    fixture.componentRef.setInput('canSwitch', inputs.canSwitch ?? true);
    fixture.componentRef.setInput('busy', inputs.busy ?? false);
    fixture.detectChanges();
    return fixture;
  }

  function getText(
    fixture: ReturnType<typeof TestBed.createComponent<PcOwner>>,
    selector: string,
  ): string | null {
    return (
      fixture.nativeElement.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ??
      null
    );
  }

  function query(
    fixture: ReturnType<typeof TestBed.createComponent<PcOwner>>,
    selector: string,
  ): HTMLElement | null {
    return fixture.nativeElement.querySelector(selector);
  }

  describe('when user is null', () => {
    it('renders nothing', () => {
      session.setUser(null);
      const fixture = createFixture();
      expect(fixture.nativeElement.children.length).toBe(0);
      expect(fixture.nativeElement.textContent?.trim()).toBe('');
    });
  });

  describe('name display', () => {
    const baseUser: SessionUser = {
      id: 'u1',
      email: 'test@example.com',
      displayName: '',
      role: 'owner',
      permissions: ['module:pc'],
    };

    it('uses trimmed displayName when present', () => {
      session.setUser({ ...baseUser, displayName: '  João  ' });
      const fixture = createFixture();
      expect(getText(fixture, '.owner-name')).toContain('João');
      expect(getText(fixture, '.owner-name')).not.toContain('  ');
    });

    it('falls back to email when displayName is blank', () => {
      session.setUser({ ...baseUser, displayName: '' });
      const fixture = createFixture();
      expect(getText(fixture, '.owner-name')).toContain('test@example.com');
    });

    it('falls back to email when displayName is whitespace-only', () => {
      session.setUser({ ...baseUser, displayName: '   ' });
      const fixture = createFixture();
      expect(getText(fixture, '.owner-name')).toContain('test@example.com');
    });

    it('always shows email', () => {
      session.setUser({ ...baseUser, displayName: 'João' });
      const fixture = createFixture();
      expect(getText(fixture, '.email')).toBe('test@example.com');
    });
  });

  describe('state text', () => {
    const user: SessionUser = {
      id: 'u1',
      email: 'test@example.com',
      displayName: 'João',
      role: 'owner',
      permissions: ['module:pc'],
    };

    beforeEach(() => session.setUser(user));

    it('renders "will" text for default state', () => {
      const fixture = createFixture({ state: 'will' });
      expect(getText(fixture, '.owner-name')).toContain('Este computador será de João');
    });

    it('renders "is" text for state "is"', () => {
      const fixture = createFixture({ state: 'is' });
      expect(getText(fixture, '.owner-name')).toContain('Este computador agora é de João');
    });

    it('renders "signed" text for state "signed"', () => {
      const fixture = createFixture({ state: 'signed' });
      expect(getText(fixture, '.owner-name')).toContain('Você entrou como João');
    });

    it('always shows email regardless of state', () => {
      for (const state of ['will', 'is', 'signed'] as const) {
        const fixture = createFixture({ state });
        expect(getText(fixture, '.email')).toBe('test@example.com');
      }
    });
  });

  describe('when state is "is"', () => {
    const user: SessionUser = {
      id: 'u1',
      email: 'test@example.com',
      displayName: 'João',
      role: 'owner',
      permissions: ['module:pc'],
    };

    beforeEach(() => session.setUser(user));

    it('renders shareable access message when knownPermissions includes module:pc', () => {
      session.setKnownPermissions(['module:pc', 'other']);
      const fixture = createFixture({ state: 'is' });
      expect(getText(fixture, '.access')).toContain('Compartilhar');
      expect(getText(fixture, '.access')).toContain('quem você incluir');
    });

    it('renders shareable access message when knownPermissions is null', () => {
      session.setKnownPermissions(null);
      const fixture = createFixture({ state: 'is' });
      expect(getText(fixture, '.access')).toContain('Compartilhar');
      expect(getText(fixture, '.access')).toContain('quem você incluir');
    });

    it('renders single-account access message when knownPermissions excludes module:pc', () => {
      session.setKnownPermissions(['other']);
      const fixture = createFixture({ state: 'is' });
      expect(getText(fixture, '.access')).toBe('Só esta conta pode usar este computador.');
    });

    it('does not render the switch button', () => {
      const fixture = createFixture({ state: 'is', canSwitch: true });
      expect(query(fixture, 'button.switch')).toBeNull();
    });
  });

  describe('when state is "will" or "signed"', () => {
    const user: SessionUser = {
      id: 'u1',
      email: 'test@example.com',
      displayName: 'João',
      role: 'owner',
      permissions: ['module:pc'],
    };

    beforeEach(() => session.setUser(user));

    describe('switch button visibility', () => {
      it('renders the switch button when canSwitch is true', () => {
        const fixture = createFixture({ state: 'will', canSwitch: true });
        expect(query(fixture, 'button.switch')).not.toBeNull();
        expect(getText(fixture, 'button.switch')).toBe('Não é você? Troque de conta');
      });

      it('hides the switch button when canSwitch is false', () => {
        const fixture = createFixture({ state: 'will', canSwitch: false });
        expect(query(fixture, 'button.switch')).toBeNull();
      });

      it('renders the switch button for state "signed" when canSwitch is true', () => {
        const fixture = createFixture({ state: 'signed', canSwitch: true });
        expect(query(fixture, 'button.switch')).not.toBeNull();
      });

      it('hides the switch button for state "signed" when canSwitch is false', () => {
        const fixture = createFixture({ state: 'signed', canSwitch: false });
        expect(query(fixture, 'button.switch')).toBeNull();
      });
    });

    describe('switch button disabled state', () => {
      it('disables the button when busy is true', () => {
        const fixture = createFixture({ state: 'will', canSwitch: true, busy: true });
        const button = query(fixture, 'button.switch') as HTMLButtonElement;
        expect(button).not.toBeNull();
        expect(button.disabled).toBe(true);
      });

      it('disables the button when AccountSwitch.leaving is true', () => {
        accountSwitch = mockAccountSwitch(true);
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
          imports: [PcOwner],
          providers: [
            { provide: SessionState, useValue: session },
            { provide: AccountSwitch, useValue: accountSwitch },
          ],
        });
        const fixture = createFixture({ state: 'will', canSwitch: true, busy: false });
        const button = query(fixture, 'button.switch') as HTMLButtonElement;
        expect(button).not.toBeNull();
        expect(button.disabled).toBe(true);
      });

      it('enables the button when busy is false and leaving is false', () => {
        const fixture = createFixture({ state: 'will', canSwitch: true, busy: false });
        const button = query(fixture, 'button.switch') as HTMLButtonElement;
        expect(button).not.toBeNull();
        expect(button.disabled).toBe(false);
      });
    });

    describe('switchAccount emission', () => {
      it('emits switchAccount on click when enabled', () => {
        const fixture = createFixture({ state: 'will', canSwitch: true, busy: false });
        const emitSpy = vi.spyOn(fixture.componentInstance.switchAccount, 'emit');
        const button = query(fixture, 'button.switch') as HTMLButtonElement;
        expect(button).not.toBeNull();
        button.click();
        expect(emitSpy).toHaveBeenCalledOnce();
      });

      it('does not emit switchAccount when disabled by busy', () => {
        const fixture = createFixture({ state: 'will', canSwitch: true, busy: true });
        const emitSpy = vi.spyOn(fixture.componentInstance.switchAccount, 'emit');
        const button = query(fixture, 'button.switch') as HTMLButtonElement;
        expect(button).not.toBeNull();
        button.click();
        expect(emitSpy).not.toHaveBeenCalled();
      });

      it('does not emit switchAccount when disabled by leaving', () => {
        accountSwitch = mockAccountSwitch(true);
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
          imports: [PcOwner],
          providers: [
            { provide: SessionState, useValue: session },
            { provide: AccountSwitch, useValue: accountSwitch },
          ],
        });
        const fixture = createFixture({ state: 'will', canSwitch: true, busy: false });
        const emitSpy = vi.spyOn(fixture.componentInstance.switchAccount, 'emit');
        const button = query(fixture, 'button.switch') as HTMLButtonElement;
        expect(button).not.toBeNull();
        button.click();
        expect(emitSpy).not.toHaveBeenCalled();
      });
    });
  });
});
