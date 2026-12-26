import { TestBed } from '@angular/core/testing';
import { PcScreenControls } from './screen-controls';

describe('Controles da tela do PC', () => {
  function render(offerSave: boolean, canSave: boolean, hasFrame = true) {
    const fixture = TestBed.createComponent(PcScreenControls);
    fixture.componentRef.setInput('hasFrame', hasFrame);
    fixture.componentRef.setInput('offerSave', offerSave);
    fixture.componentRef.setInput('canSave', canSave);
    const saved = vi.fn();
    fixture.componentInstance.saveImage.subscribe(saved);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    return { save: root.querySelector<HTMLButtonElement>('button.save'), saved };
  }

  it('asks to save the image when there is a picture to save', () => {
    const { save, saved } = render(true, true);
    save!.click();
    expect(saved).toHaveBeenCalledOnce();
  });

  it('keeps the save disabled without a live picture', () => {
    const { save, saved } = render(true, false);
    expect(save!.disabled).toBe(true);
    save!.click();
    expect(saved).not.toHaveBeenCalled();
  });

  it('does not offer to save an image that is not there', () => {
    expect(render(true, false, false).save).toBeNull();
  });

  it('leaves the save out where the phone cannot save', () => {
    expect(render(false, true).save).toBeNull();
  });
});
