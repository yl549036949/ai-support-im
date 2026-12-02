import type { Ticket } from './types';

const MINUTE = 60000;
export const EFFICIENCY_LOOKBACK_DAYS = 30;
const WINDOW_MS = EFFICIENCY_LOOKBACK_DAYS * 24 * 60 * MINUTE;
const intervals = [
  { label: '≤ 5 分钟', upper: 5 * MINUTE, description: '不超过 5 分钟' },
  { label: '5–15 分钟', upper: 15 * MINUTE, description: '超过 5 分钟，不超过 15 分钟' },
  { label: '15–30 分钟', upper: 30 * MINUTE, description: '超过 15 分钟，不超过 30 分钟' },
  { label: '30–60 分钟', upper: 60 * MINUTE, description: '超过 30 分钟，不超过 60 分钟' },
  { label: '> 60 分钟', upper: Infinity, description: '超过 60 分钟' },
];

export function ticketEfficiency(tickets: readonly Pick<Ticket, 'status' | 'createdAt' | 'closedAt'>[], now = Date.now()) {
  const buckets = intervals.map(interval => ({ ...interval, count: 0 }));
  let total = 0, durationSum = 0;
  for (const ticket of tickets) {
    if (ticket.status !== 'CLOSED_MANUAL' || !ticket.closedAt) continue;
    const end = Date.parse(ticket.closedAt);
    if (!Number.isFinite(end) || end < now - WINDOW_MS || end > now) continue;
    const duration = end - Date.parse(ticket.createdAt);
    if (!Number.isFinite(duration) || duration < 0) continue;
    const bucket = buckets.find(item => duration <= item.upper)!;
    bucket.count++; total++; durationSum += duration;
  }
  return { total, averageMs: total ? durationSum / total : null, buckets };
}

export function efficiencyDuration(milliseconds: number | null) {
  if (milliseconds === null) return '—';
  const seconds = Math.round(milliseconds / 1000);
  if (seconds < 1) return '< 1 秒';
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟${seconds % 60 ? ` ${seconds % 60} 秒` : ''}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时${minutes % 60 ? ` ${minutes % 60} 分钟` : ''}`;
  return `${Math.floor(hours / 24)} 天${hours % 24 ? ` ${hours % 24} 小时` : ''}`;
}
