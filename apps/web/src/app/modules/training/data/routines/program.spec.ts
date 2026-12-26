import {
  ACTIVE_PROGRAM_ID,
  type LocalProgram,
  type ProgramDto,
  resolveProgram,
  toLocalProgram,
  toProgramBody,
} from './program';

function dto(overrides: Partial<ProgramDto> = {}): ProgramDto {
  return {
    programId: 'program-a',
    updatedAt: '2026-03-02T10:00:00.000Z',
    clientUpdatedAt: '2026-03-01T09:00:00.000Z',
    ...overrides,
  };
}

function row(programId: string, clientUpdatedAt: number, updatedAt = 0): LocalProgram {
  return { id: ACTIVE_PROGRAM_ID, programId, updatedAt, clientUpdatedAt };
}

describe('toLocalProgram', () => {
  it('maps the response to the single active row with millisecond instants', () => {
    expect(toLocalProgram(dto())).toEqual({
      id: 'active',
      programId: 'program-a',
      updatedAt: Date.UTC(2026, 2, 2, 10),
      clientUpdatedAt: Date.UTC(2026, 2, 1, 9),
    });
  });

  it('truncates fractions finer than a millisecond and honours offsets', () => {
    const local = toLocalProgram(
      dto({
        updatedAt: '2026-03-02T10:00:00.1239999+00:00',
        clientUpdatedAt: '2026-03-01T06:00:00.5-03:00',
      }),
    );

    expect(local.updatedAt).toBe(Date.UTC(2026, 2, 2, 10, 0, 0, 123));
    expect(local.clientUpdatedAt).toBe(Date.UTC(2026, 2, 1, 9, 0, 0, 500));
  });

  it.each(['', 'not a date'])('falls back to the server instant when the client one is %j', (value) => {
    const local = toLocalProgram(dto({ clientUpdatedAt: value }));

    expect(local.clientUpdatedAt).toBe(Date.UTC(2026, 2, 2, 10));
  });

  it('uses zero for an unreadable server instant and keeps a readable client one', () => {
    const local = toLocalProgram(dto({ updatedAt: 'not a date' }));

    expect(local.updatedAt).toBe(0);
    expect(local.clientUpdatedAt).toBe(Date.UTC(2026, 2, 1, 9));
  });

  it('uses zero for both instants when neither is readable', () => {
    const local = toLocalProgram(dto({ updatedAt: '', clientUpdatedAt: '' }));

    expect(local.updatedAt).toBe(0);
    expect(local.clientUpdatedAt).toBe(0);
  });
});

describe('toProgramBody', () => {
  it('sends only the program and the client instant as ISO text', () => {
    expect(toProgramBody(row('program-a', Date.UTC(2026, 2, 1, 9, 0, 0, 7), 999))).toEqual({
      programId: 'program-a',
      clientUpdatedAt: '2026-03-01T09:00:00.007Z',
    });
  });

  it('writes the epoch for a zero instant', () => {
    expect(toProgramBody(row('program-a', 0)).clientUpdatedAt).toBe('1970-01-01T00:00:00.000Z');
  });

  it('rejects a row whose client instant is not a number', () => {
    expect(() => toProgramBody(row('program-a', Number.NaN))).toThrow(RangeError);
  });
});

describe('resolveProgram', () => {
  it('keeps the local choice when it is newer by one millisecond', () => {
    const local = row('local', 1_001);

    expect(resolveProgram(local, row('remote', 1_000))).toBe(local);
  });

  it('takes the server choice when it is newer by one millisecond', () => {
    const remote = row('remote', 1_001);

    expect(resolveProgram(row('local', 1_000), remote)).toBe(remote);
  });

  it('takes the server choice on a tie', () => {
    const remote = row('remote', 1_000);

    expect(resolveProgram(row('local', 1_000), remote)).toBe(remote);
  });

  it('orders by the client instant, not the server one', () => {
    const local = row('local', 2_000, 1);

    expect(resolveProgram(local, row('remote', 1_000, 9_000))).toBe(local);
  });
});
