import { type Page, PagedList } from './paged-list';

const page = (items: string[], nextCursor: string | null = null): Page<string> => ({
  items,
  nextCursor,
});

function deferred() {
  let resolve!: (value: Page<string>) => void;
  const promise = new Promise<Page<string>>((done) => (resolve = done));
  return { promise, resolve };
}

describe('PagedList', () => {
  const read = vi.fn<(cursor: string | null) => Promise<Page<string>>>();
  beforeEach(() => read.mockReset());

  it('adds each page after the others, from the cursor of the last one', async () => {
    read.mockResolvedValueOnce(page(['a'], 'c1')).mockResolvedValueOnce(page(['b']));
    const list = new PagedList(read);
    await list.more();
    await list.more();
    expect(read.mock.calls).toEqual([[null], ['c1']]);
    expect(list.items()).toEqual(['a', 'b']);
    expect(list.cursor()).toBeNull();
  });

  it('tapped twice fast asks once', async () => {
    const answer = deferred();
    read.mockReturnValue(answer.promise);
    const list = new PagedList(read);
    const first = list.more();
    void list.more();
    expect(list.loading()).toBe(true);
    answer.resolve(page(['a']));
    await first;
    expect(read).toHaveBeenCalledTimes(1);
    expect(list.items()).toEqual(['a']);
    expect(list.loading()).toBe(false);
  });

  it('keeps what it has and the cursor when a page fails', async () => {
    const error = new Error('offline');
    read.mockResolvedValueOnce(page(['a'], 'c1')).mockRejectedValueOnce(error);
    const list = new PagedList(read);
    await list.more();
    await list.more();
    expect(list.failed()).toBe(error);
    expect(list.items()).toEqual(['a']);
    read.mockResolvedValueOnce(page(['b']));
    await list.more();
    expect(read).toHaveBeenLastCalledWith('c1');
    expect(list.failed()).toBeNull();
    expect(list.items()).toEqual(['a', 'b']);
  });

  it('asks again without waiting for the answer that is late, and ignores it', async () => {
    const late = deferred();
    read.mockReturnValueOnce(late.promise).mockResolvedValueOnce(page(['new']));
    const list = new PagedList(read);
    const first = list.more();
    await list.again();
    late.resolve(page(['old'], 'stale'));
    await first;
    expect(list.items()).toEqual(['new']);
    expect(list.cursor()).toBeNull();
  });

  it('starts over', async () => {
    read.mockResolvedValueOnce(page(['a'], 'c1')).mockResolvedValueOnce(page(['b']));
    const list = new PagedList(read);
    await list.more();
    const over = list.restart();
    expect(list.items()).toEqual([]);
    await over;
    expect(read).toHaveBeenLastCalledWith(null);
    expect(list.items()).toEqual(['b']);
  });
});
