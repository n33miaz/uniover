import { TestBed } from '@angular/core/testing';
import { ConnectNews } from './connect-news';
import type { DeviceAgent } from './devices-api';

const pc = (id: string, name: string) => ({ id, name }) as DeviceAgent;

describe('ConnectNews', () => {
  it('names each new computer in a region that was already there and tells which one was chosen', async () => {
    const fixture = TestBed.createComponent(ConnectNews);
    fixture.componentRef.setInput('pcs', []);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const region = el.querySelector('[role="status"]')!;
    expect(region.textContent?.trim()).toBe('');

    const chosen: string[] = [];
    fixture.componentInstance.chosen.subscribe((a) => chosen.push(a.id));
    fixture.componentRef.setInput('pcs', [pc('a', 'PC da Sala'), pc('b', 'PC do Quarto')]);
    await fixture.whenStable();
    expect(el.querySelector('[role="status"]')).toBe(region);
    expect(region.textContent).toContain('PC da Sala acabou de ser aprovado.');
    const second = region.querySelectorAll('button')[1];
    const described = el.querySelector(`#${second.getAttribute('aria-describedby')}`);
    expect(described?.textContent).toContain('PC do Quarto');
    second.click();
    expect(chosen).toEqual(['b']);
  });

  it('says the search stopped and offers to look again', async () => {
    const fixture = TestBed.createComponent(ConnectNews);
    fixture.componentRef.setInput('pcs', []);
    fixture.componentRef.setInput('stopped', true);
    await fixture.whenStable();
    let asked = 0;
    fixture.componentInstance.retry.subscribe(() => asked++);
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('A página parou de procurar o computador.');
    el.querySelector('button')!.click();
    expect(asked).toBe(1);
  });
});
