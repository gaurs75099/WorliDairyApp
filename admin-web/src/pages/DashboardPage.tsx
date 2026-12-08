import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  AlertTriangle,
  IndianRupee,
  RefreshCw,
  Truck,
  Users,
  MessageSquareWarning,
} from 'lucide-react';
import { apiFetch, formatINR } from '../lib/api';

interface RouteStatus {
  riderId: string;
  riderName: string;
  riderPhone: string;
  totalStops: number;
  delivered: number;
  pending: number;
  notDelivered: number;
}

interface DashboardData {
  todayIST: string;
  cutoffStatus: {
    currentTimeIST: string;
    cutoffTime: string;
    isAfterCutoff: boolean;
    tomorrowIST: string;
  };
  lockoutState: {
    lockedOut: boolean;
    lockoutTime: string;
  };
  kpis: {
    totalStops: number;
    deliveredTotal: number;
    pendingTotal: number;
    notDeliveredTotal: number;
    todayRevenuePaise: number;
    notDeliveredRatePct: number;
    openComplaints: number;
    customerCount: number;
  };
  routeStatuses: RouteStatus[];
}

export function DashboardPage() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      setError(null);
      const res = await apiFetch<DashboardData>('/admin/dashboard');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    const timer = setInterval(load, 10000);
    return () => clearInterval(timer);
  }, []);

  if (loading && !data) {
    return <div className="p-8 text-slate-500">Loading morning route telemetry...</div>;
  }

  if (error && !data) {
    return <div className="p-6 bg-red-50 border border-red-200 rounded-xl text-red-700">{error}</div>;
  }

  if (!data) return null;

  const fulfillmentPct =
    data.kpis.totalStops > 0
      ? ((data.kpis.deliveredTotal / data.kpis.totalStops) * 100).toFixed(1)
      : '0.0';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Morning Operations Dashboard</h2>
          <p className="text-sm text-slate-500">
            IST Date: <span className="font-semibold text-slate-700">{data.todayIST}</span> · Live Clock:{' '}
            <span className="font-semibold text-slate-700">{data.cutoffStatus.currentTimeIST} IST</span>
          </p>
        </div>

        <button
          onClick={load}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-sm font-medium text-slate-700 shadow-sm"
        >
          <RefreshCw className="w-4 h-4" />
          Refresh Now
        </button>
      </div>

      {/* Hero Single Metric + Operational KPIs */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-gradient-to-br from-[#1B6B3A] to-[#134E2A] text-white rounded-2xl p-5 shadow-md">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-emerald-100">
              On-Time Fulfillment Rate
            </span>
            <CheckCircle2 className="w-5 h-5 text-emerald-200" />
          </div>
          <div className="mt-3 text-3xl font-extrabold">{fulfillmentPct}%</div>
          <p className="mt-1 text-xs text-emerald-100">
            {data.kpis.deliveredTotal} of {data.kpis.totalStops} active stops delivered before{' '}
            {data.lockoutState.lockoutTime} IST
          </p>
        </div>

        <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-semibold uppercase tracking-wider">Today&apos;s Revenue</span>
            <IndianRupee className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="mt-3 text-2xl font-bold text-slate-900">
            {formatINR(data.kpis.todayRevenuePaise)}
          </div>
          <p className="mt-1 text-xs text-slate-500">Charged from prepaid wallets</p>
        </div>

        <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-semibold uppercase tracking-wider">Not-Delivered Rate</span>
            <AlertTriangle className="w-4 h-4 text-amber-600" />
          </div>
          <div className="mt-3 text-2xl font-bold text-slate-900">
            {data.kpis.notDeliveredRatePct}%
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {data.kpis.notDeliveredTotal} failed · {data.kpis.pendingTotal} pending
          </p>
        </div>

        <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-semibold uppercase tracking-wider">Customers &amp; Queue</span>
            <Users className="w-4 h-4 text-sky-600" />
          </div>
          <div className="mt-3 text-2xl font-bold text-slate-900">
            {data.kpis.customerCount} <span className="text-sm font-normal text-slate-500">customers</span>
          </div>
          <p className="mt-1 text-xs text-amber-700 font-medium inline-flex items-center gap-1">
            <MessageSquareWarning className="w-3.5 h-3.5" />
            {data.kpis.openComplaints} open complaint(s)
          </p>
        </div>
      </div>

      {/* Cutoff & Lockout Banner */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div
          className={`p-4 rounded-xl border flex items-center gap-3 ${
            data.cutoffStatus.isAfterCutoff
              ? 'bg-amber-50 border-amber-200 text-amber-900'
              : 'bg-emerald-50 border-emerald-200 text-emerald-900'
          }`}
        >
          <Clock className="w-5 h-5 shrink-0" />
          <div className="text-sm">
            <div className="font-semibold">
              Order Cutoff ({data.cutoffStatus.cutoffTime} IST):{' '}
              {data.cutoffStatus.isAfterCutoff ? 'LOCKED for tomorrow' : 'OPEN for tomorrow'}
            </div>
            <div className="text-xs opacity-80">
              Tomorrow ({data.cutoffStatus.tomorrowIST}) demand sheet updates live until cutoff.
            </div>
          </div>
        </div>

        <div
          className={`p-4 rounded-xl border flex items-center gap-3 ${
            data.lockoutState.lockedOut
              ? 'bg-red-50 border-red-200 text-red-900'
              : 'bg-sky-50 border-sky-200 text-sky-900'
          }`}
        >
          <Truck className="w-5 h-5 shrink-0" />
          <div className="text-sm">
            <div className="font-semibold">
              Rider Lockout ({data.lockoutState.lockoutTime} IST):{' '}
              {data.lockoutState.lockedOut ? 'LOCKED OUT' : 'ACTIVE SHIFT WINDOW'}
            </div>
            <div className="text-xs opacity-80">
              Configurable in Settings if reviewers need to test live deliveries after 7:00 AM IST.
            </div>
          </div>
        </div>
      </div>

      {/* Live Route Progress by Rider */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6">
        <h3 className="text-lg font-bold text-slate-900 mb-4">Today&apos;s Route Status by Rider</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {data.routeStatuses.map((route) => {
            const pct = route.totalStops > 0 ? Math.round((route.delivered / route.totalStops) * 100) : 0;
            return (
              <div key={route.riderId} className="p-4 rounded-xl border border-slate-200 bg-slate-50/50">
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <div className="font-bold text-slate-900">{route.riderName}</div>
                    <div className="text-xs text-slate-500">{route.riderPhone}</div>
                  </div>
                  <span className="text-sm font-bold text-emerald-700">{pct}% done</span>
                </div>

                <div className="w-full h-2.5 bg-slate-200 rounded-full overflow-hidden mb-3">
                  <div
                    className="h-full bg-[#1B6B3A] transition-all"
                    style={{ width: `${pct}%` }}
                  />
                </div>

                <div className="grid grid-cols-3 gap-2 text-center text-xs">
                  <div className="bg-emerald-50 text-emerald-800 rounded-lg py-1.5 font-semibold">
                    {route.delivered} Delivered
                  </div>
                  <div className="bg-sky-50 text-sky-800 rounded-lg py-1.5 font-semibold">
                    {route.pending} Pending
                  </div>
                  <div className="bg-red-50 text-red-800 rounded-lg py-1.5 font-semibold">
                    {route.notDelivered} Not Delivered
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
