import { useEffect, useMemo, useState } from 'react';
import type { Ticket } from './types';
import { EFFICIENCY_LOOKBACK_DAYS, efficiencyDuration, ticketEfficiency } from './ticket-efficiency';

export function TicketEfficiencyChart({ tickets, loading = false }: { tickets: Ticket[]; loading?: boolean }) {
  const [refreshTime, setRefreshTime] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setRefreshTime(Date.now()), 60000);
    return () => window.clearInterval(timer);
  }, []);
  const data = useMemo(() => ticketEfficiency(tickets), [tickets, refreshTime]);
  if (loading) return <div className="efficiency-empty efficiency-loading" role="status">正在加载处理效率…</div>;
  return <div className="efficiency-card-body">
    <dl className="efficiency-summary">
      <div><dt>平均结束耗时</dt><dd title={efficiencyDuration(data.averageMs)}>{efficiencyDuration(data.averageMs)}</dd></div>
      <div><dt>统计工单</dt><dd>{data.total}<small>单</small></dd></div>
    </dl>
    {data.total ? <ul className="efficiency-chart" aria-label="工单结束耗时分布图">
      {data.buckets.map(bucket => {
        const percentage = bucket.count / data.total * 100;
        const ratio = percentage.toFixed(1).replace(/\.0$/, '');
        return <li key={bucket.label} className={bucket.count === 0 ? 'is-zero' : undefined} title={`${bucket.description}：${bucket.count} 单，占 ${ratio}%`}>
          <span className="efficiency-label">{bucket.label}</span>
          <div className="efficiency-track" aria-hidden="true"><span style={{ width: bucket.count > 0 ? `${Math.max(percentage, 3)}%` : '0%' }} /></div>
          <span className="efficiency-count">{bucket.count}<small>单 · {ratio}%</small></span>
        </li>;
      })}
    </ul> : <div className="efficiency-empty"><b>近 {EFFICIENCY_LOOKBACK_DAYS} 天暂无可统计工单</b><span>主动结束工单后，这里将展示结束耗时分布。</span></div>}
    <p className="efficiency-note">统计结束时间在近 {EFFICIENCY_LOOKBACK_DAYS} 天内的主动结束工单（含审批完成）。从创建到结束计算，包含等待时间；自动超时结束不计入。</p>
  </div>;
}
