import { describe, expect, it } from 'vitest';
import type { Ticket } from './types';
import { efficiencyDuration, ticketEfficiency } from './ticket-efficiency';

const start = Date.parse('2026-12-02T00:00:00Z');
const DAY = 86400000, now = start + DAY;
const closed = (minutes: number) => ({ status: 'CLOSED_MANUAL' as const, createdAt: new Date(start).toISOString(), closedAt: new Date(start + minutes * 60000).toISOString() });

describe('ticket handling efficiency', () => {
  it('excludes automatic timeouts, unfinished tickets and invalid timestamps instead of counting them as fast closures', () => {
    const rows: Pick<Ticket, 'status' | 'createdAt' | 'closedAt'>[] = [
      { ...closed(1), status: 'CLOSED_TIMEOUT' }, { ...closed(1), status: 'PROCESSING' },
      { ...closed(1), status: 'WAITING' }, { ...closed(1), closedAt: null },
      { ...closed(1), createdAt: 'invalid' }, { ...closed(1), closedAt: 'invalid' }, closed(-1),
    ];
    const result = ticketEfficiency(rows, now);
    expect(result.total).toBe(0); expect(result.averageMs).toBeNull();
    expect(result.buckets.every(bucket => bucket.count === 0)).toBe(true);
  });

  it('assigns exact interval boundaries once and keeps valid instant closures', () => {
    const result = ticketEfficiency([0, 5, 5.01, 15, 15.01, 30, 30.01, 60, 60.01].map(closed), now);
    expect(result.total).toBe(9);
    expect(result.buckets.map(bucket => bucket.count)).toEqual([2, 2, 2, 2, 1]);
    expect(result.buckets.reduce((sum, bucket) => sum + bucket.count, 0)).toBe(result.total);
  });

  it('measures the full lifecycle including waiting even when acceptance was reset by a transfer', () => {
    const tickets = [
      { ...closed(10), acceptedAt: new Date(start + 9 * 60000).toISOString() },
      { ...closed(30), acceptedAt: null },
    ];
    expect(ticketEfficiency(tickets, now)).toMatchObject({ total: 2, averageMs: 20 * 60000 });
  });

  it('selects closures in the last 30 days, including the boundary and old creations closed recently, and rejects future closures', () => {
    const at = (end: number, duration = 60000) => ({ status: 'CLOSED_MANUAL' as const, createdAt: new Date(end - duration).toISOString(), closedAt: new Date(end).toISOString() });
    const result = ticketEfficiency([at(now - 30 * DAY), at(now - 30 * DAY - 1), at(now), at(now + 1), at(now - DAY, 59 * DAY)], now);
    expect(result.total).toBe(3);
    expect(result.buckets.map(bucket => bucket.count)).toEqual([2, 0, 0, 0, 1]);
    expect(result.averageMs).toBe((2 * 60000 + 59 * DAY) / 3);
  });

  it('removes a closure as it leaves the rolling window even when the ticket data has not changed', () => {
    const end = now - 30 * DAY;
    const ticket = { status: 'CLOSED_MANUAL' as const, createdAt: new Date(end - 60000).toISOString(), closedAt: new Date(end).toISOString() };
    expect(ticketEfficiency([ticket], now).total).toBe(1);
    expect(ticketEfficiency([ticket], now + 1)).toMatchObject({ total: 0, averageMs: null });
  });

  it('displays absent, very short and long durations without showing a false zero for missing data', () => {
    expect(efficiencyDuration(null)).toBe('—'); expect(efficiencyDuration(0)).toBe('< 1 秒');
    expect(efficiencyDuration(90000)).toBe('1 分钟 30 秒');
    expect(efficiencyDuration(80 * 60000)).toBe('1 小时 20 分钟');
    expect(efficiencyDuration(26 * 3600000)).toBe('1 天 2 小时');
  });
});
