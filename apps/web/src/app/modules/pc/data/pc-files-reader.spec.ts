import { TestBed } from '@angular/core/testing';
import { PC_FILES_LIMITS, PcFiles } from './pc-files';
import { PcFilesApi } from './pc-files-api';
import { PcFilesLevel, PcFilesReader } from './pc-files-reader';
import { FakeFolders, fileItem, folderItem, noAnswer, tooLate } from './pc-files-test-kit';
import { PcFilesWait } from './pc-files-wait';

describe('PcFilesReader', () => {
  let pc: FakeFolders;
  let waits: boolean[];
  const kept = vi.fn();
  const docs = () => new PcFilesLevel({ root: 'docs', path: [] }, 'docs');

  beforeEach(() => {
    pc = new FakeFolders();
    pc.items.set('docs', [folderItem('Fotos'), fileItem('a.txt', 3)]);
    waits = [];
    kept.mockClear();
    TestBed.configureTestingModule({
      providers: [
        { provide: PcFilesApi, useValue: pc.api },
        { provide: PcFiles, useValue: { control: <T>(call: () => Promise<T>) => call() } },
        {
          provide: PcFilesWait,
          useValue: {
            for: async (_ms: number, _gone: AbortSignal, lost: boolean) => void waits.push(lost),
          },
        },
        {
          provide: PC_FILES_LIMITS,
          useValue: {
            changeRetryMs: [0, 0, 0],
            lostRetryMs: [0],
            approvalPollMs: 0,
            approvalPolls: 3,
          },
        },
      ],
    });
  });

  it('puts the rows of the folder in the level and hands them to the caller', async () => {
    const level = docs();
    await TestBed.inject(PcFilesReader).read(level, 'first', kept);
    expect(level.rows()?.map(({ name, kind }) => [name, kind])).toEqual([
      ['Fotos', 'folder'],
      ['a.txt', 'file'],
    ]);
    expect(kept).toHaveBeenCalledWith(level.rows());
    expect([level.loading(), level.trouble()]).toEqual([false, null]);
  });

  it('waits out a connection that was lost', async () => {
    pc.api.list.mockRejectedValueOnce(noAnswer());
    const level = docs();
    await TestBed.inject(PcFilesReader).read(level, 'first', kept);
    expect(waits).toEqual([true]);
    expect([level.rows()?.length, level.lost()]).toEqual([2, false]);
  });

  it('asks three more times for a late list, then tells the trouble', async () => {
    pc.api.list.mockRejectedValue(tooLate());
    const level = docs();
    await TestBed.inject(PcFilesReader).read(level, 'first', kept);
    expect(pc.api.list).toHaveBeenCalledTimes(4);
    expect(level.trouble()?.kind).toBe('again');
    expect(kept).not.toHaveBeenCalled();
  });
});
