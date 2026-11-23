import { describe, expect, it } from 'vitest';
import { buildQueueOverview } from '../../server/lib/rtQueueOverview.js';

const row = (id: string, o: Record<string, string>) => ({
  id, Subject: `t${id}`, Owner: 'Nobody', Status: 'new', Priority: '3',
  Requestors: 'jdoe@karavel.com', Created: '2026-11-23 09:00', Resolved: 'Not set',
  LastUpdated: '2026-11-23 09:00', ...o,
});

const NOW = new Date(2026, 10, 24, 12, 0);

describe('buildQueueOverview', () => {
  const rows = [
    row('1', { Status: 'resolved', Owner: 'nehad', Resolved: '2026-11-23 11:00' }),
    row('2', { Status: 'resolved', Owner: 'nehad', Created: '2026-11-24 08:00', Resolved: '2026-11-24 09:00' }),
    row('3', { Status: 'open', Owner: 'maabid', Created: '2026-11-23 10:00' }),
    row('4', { Status: 'new', Created: '2026-11-24 11:00' }),
    row('5', { Status: 'rejected', Created: '2026-11-24 08:30', LastUpdated: '2026-11-24 08:31' }),
  ];
  const o = buildQueueOverview(rows, NOW);

  it('compte les états et la journée', () => {
    expect(o.totals).toMatchObject({
      total: 5, open: 2, unassigned: 1, resolved: 2, rejected: 1,
      createdToday: 3, resolvedToday: 1,
      medianResolutionHours: 1.5, oldestOpenHours: 26,
    });
  });

  it('suit le stock jour par jour, rejets déduits', () => {
    expect(o.days).toEqual([
      { date: '2026-11-23', created: 2, resolved: 1, backlog: 1 },
      { date: '2026-11-24', created: 3, resolved: 1, backlog: 2 },
    ]);
  });

  it('range par technicien, non-assignés en dernier, rejets exclus', () => {
    expect(o.byTech.map((t) => [t.owner, t.open, t.resolved, t.resolvedToday])).toEqual([
      ['nehad', 0, 2, 1], ['maabid', 1, 0, 0], ['Nobody', 1, 0, 0],
    ]);
  });

  it('liste les ouverts d\'abord, le plus ancien en tête', () => {
    expect(o.tickets.map((t) => t.id)).toEqual(['3', '4', '5', '2', '1']);
  });

  it('une file vide ne casse rien', () => {
    const e = buildQueueOverview([], NOW);
    expect(e.totals.total).toBe(0);
    expect(e.days).toEqual([]);
    expect(e.totals.oldestOpenHours).toBeNull();
  });
});
