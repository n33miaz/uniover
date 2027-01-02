/// <reference types="node" />
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Route, Router, Routes } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../../app.routes';
import { AuthService } from '../../core/auth/auth.service';
import { ownerOnlyGuard } from '../../core/auth/role.guard';
import { AppShell } from '../../core/layout/app-shell';
import { AccountRole, SessionState } from '../../core/session/session-state';

/**
 * Every address that only the administrator opens shows the mark, on the screen itself and on each link that leads to it.
 * Both lists come from the code: a new route with the guard, or a new link to one, is checked without touching this file.
 */

@Component({ template: '' })
class Blank {}

/** The real routes with their data and the guard of the administrator; the screens are blank and ask the API nothing. */
async function withBlankScreens(list: Routes, prefix: string, found: string[]): Promise<Routes> {
  const out: Route[] = [];
  for (const route of list) {
    const path = [prefix, route.path].filter(Boolean).join('/');
    if (route.canMatch?.includes(ownerOnlyGuard)) found.push(`/${path}`);
    const loaded = route.loadChildren ? ((await route.loadChildren()) as Routes) : route.children;
    const children = loaded && (await withBlankScreens(loaded, path, found));
    const isShell = route.path === '' && route.children !== undefined;
    out.push({
      path: route.path,
      pathMatch: route.pathMatch,
      data: route.data,
      canMatch: route.canMatch?.filter((guard) => guard === ownerOnlyGuard),
      ...(route.redirectTo === undefined
        ? { component: isShell ? AppShell : children ? undefined : Blank, children }
        : { redirectTo: route.redirectTo }),
    } as Route);
  }
  return out;
}

const APP = resolve('src/app');

/** Each template of the app: the `.html` files and the ones written inside a component. */
function templates(): { file: string; html: string }[] {
  return readdirSync(APP, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(html|ts)$/.test(file) && !/\.spec\.ts$/.test(file))
    .flatMap((file) => {
      const text = readFileSync(join(APP, file), 'utf8');
      const parts = file.endsWith('.html')
        ? [text]
        : Array.from(text.matchAll(/template: `([\s\S]*?)`,\n/g), (match) => match[1]);
      return parts.map((html) => ({ file, html }));
    });
}

/** The links of a template to one of the addresses, without the mark in the link or in the section around it. */
function unmarkedLinks(html: string, addresses: readonly string[]): string[] {
  // HTML does not close `<app-x />` by itself: without this, what comes after would look like it is inside.
  const closed = html.replace(/<(app-[\w-]+)((?:"[^"]*"|[^">])*?)\/>/g, '<$1$2></$1>');
  const doc = new DOMParser().parseFromString(closed, 'text/html');
  return Array.from(doc.querySelectorAll('[routerlink], [\\[routerlink\\]]')).flatMap((link) => {
    const to = (link.getAttribute('routerlink') ?? link.getAttribute('[routerlink]') ?? '')
      .replace(/^'|'$/g, '')
      .split(/[?#]/)[0];
    if (!addresses.includes(to)) return [];
    const marked = [link, link.closest('section')].some((el) =>
      el?.querySelector('app-admin-mark'),
    );
    return marked ? [] : [to];
  });
}

describe('what only the administrator opens', () => {
  const found: string[] = [];
  let blank: Routes;

  beforeAll(async () => {
    // Only the shell has screens of an account: outside it nobody has a role yet.
    blank = await withBlankScreens(
      routes.filter((route) => route.children),
      '',
      found,
    );
  });
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  async function open(role: AccountRole) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter(blank),
        {
          provide: AuthService,
          useValue: { init: () => Promise.resolve(), admit: () => Promise.resolve() },
        },
      ],
    });
    const session = TestBed.inject(SessionState);
    session.setToken('t', 600);
    session.setUser({
      id: '1',
      email: 'a@b.c',
      displayName: 'A',
      role,
      displayNameConfirmed: true,
      permissions: ['module:tv'],
    });
    return RouterTestingHarness.create();
  }

  it('finds the guarded routes of every module', () => {
    expect(found).toContain('/ajustes/sistema');
    expect(found).toContain('/tv/livre');
  });

  it('shows the mark in the header of each of those screens, and only there', async () => {
    const harness = await open('owner');
    const marked = () => harness.routeNativeElement?.querySelector('header app-admin-mark') != null;
    for (const address of found) {
      const url = address.replace(/:\w+/g, 'x');
      await harness.navigateByUrl(url);
      expect(TestBed.inject(Router).url, address).toBe(url);
      expect(marked(), `${address} without the mark`).toBe(true);
    }
    await harness.navigateByUrl('/ajustes/perfil');
    expect(marked()).toBe(false);
  });

  it('never takes a guest to a screen with the mark', async () => {
    const harness = await open('guest');
    for (const address of found) {
      await harness.navigateByUrl(address.replace(/:\w+/g, 'x'));
      expect(TestBed.inject(Router).url, address).toBe('/');
      expect(harness.routeNativeElement?.textContent).not.toContain('Admin');
    }
  });

  it('has the mark on each link to one of those screens', () => {
    const missing = templates().flatMap(({ file, html }) =>
      unmarkedLinks(html, found).map((to) => `${file} -> ${to}`),
    );
    expect(missing).toEqual([]);
  });

  it('notices a link without the mark (the check above is not blind)', () => {
    const link = '<section><app-x /><a routerLink="/ajustes/sistema"><app-y /></a></section>';
    expect(unmarkedLinks(link, found)).toEqual(['/ajustes/sistema']);
    expect(unmarkedLinks(link.replace('<app-y />', '<app-admin-mark />'), found)).toEqual([]);
  });
});
