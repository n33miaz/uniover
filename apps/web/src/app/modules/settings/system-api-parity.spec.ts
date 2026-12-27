import { readParityReport } from './system-api-parity';

describe('system api parity', () => {
  it('keeps every number the API measured', () => {
    const agent = {
      agentId: 'a1',
      directSeconds: 90,
      cloudSeconds: 10,
      directPercent: 90,
      replySamples: 4,
      replyP50Ms: 40,
      replyP95Ms: 120,
      loopLagSamples: 3,
      loopLagP99Ms: 0,
      unanswered: 1,
    };
    expect(readParityReport({ windowMinutes: 10, agents: [{ ...agent, extra: 'x' }] })).toEqual({
      windowMinutes: 10,
      agents: [agent],
    });
  });

  it('turns an invalid count into zero and an invalid measure into null', () => {
    for (const invalid of [undefined, null, '5', -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const { agents } = readParityReport({
        agents: [{ agentId: 'a1', directSeconds: invalid, replyP50Ms: invalid }],
      });
      expect(agents).toHaveLength(1);
      expect(agents[0]).toMatchObject({ directSeconds: 0, replyP50Ms: null });
    }
  });

  it('drops the entries without an agent id and keeps the order of the others', () => {
    const { agents } = readParityReport({
      agents: [{ agentId: 'b' }, null, 'text', { agentId: 7 }, {}, { agentId: 'a' }],
    });
    expect(agents.map((item) => item.agentId)).toEqual(['b', 'a']);
  });

  it('falls back to thirty minutes and no agents when the reply is empty or malformed', () => {
    const empty = { windowMinutes: 30, agents: [] };
    expect(readParityReport(null)).toEqual(empty);
    expect(readParityReport({})).toEqual(empty);
    expect(readParityReport({ windowMinutes: 0, agents: 'text' })).toEqual(empty);
  });
});
