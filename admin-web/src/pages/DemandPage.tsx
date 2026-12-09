import { useEffect, useState } from 'react';
import { Download, Lock, Unlock, RefreshCw, PackageCheck } from 'lucide-react';
import { useToast } from '../components/Toast';
import { apiFetch, downloadDemandCsv, formatINR } from '../lib/api';

interface DemandItem {
  productId: string;
  productName: string;
  productUnit: string;
  subscriptionQty: number;
  addonQty: number;
  totalQty: number;
  estimatedRevenuePaise: number;
}

interface DemandResponse {
  deliveryDate: string;
  isLocked: boolean;
  cutoffTime: string;
  activeStopsCount: number;
  items: DemandItem[];
}

function getDefaultTomorrowIST(): string {
  const now = new Date(Date.now() + 5.5 * 3600 * 1000 + 86400 * 1000);
  return now.toISOString().slice(0, 10);
}

export function DemandPage() {
  const { showToast } = useToast();
  const [date, setDate] = useState(getDefaultTomorrowIST);
  const [data, setData] = useState<DemandResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  async function load(targetDate = date, silent = false) {
    if (!silent) setLoading(true);
    try {
      const res = await apiFetch<DemandResponse>(`/admin/demand?date=${encodeURIComponent(targetDate)}`);
      setData(res);
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    load(date, false);
    const timer = setInterval(() => load(date, true), 10000);
    return () => clearInterval(timer);
  }, [date]);

  async function handleExport() {
    setExporting(true);
    try {
      await downloadDemandCsv(date);
      showToast(`Exported demand CSV for ${date}.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'CSV export failed', 'error');
    } finally {
      setExporting(false);
    }
  }

  const totalUnits = data?.items.reduce((s, i) => s + i.totalQty, 0) ?? 0;
  const totalValuePaise = data?.items.reduce((s, i) => s + i.estimatedRevenuePaise, 0) ?? 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Procurement &amp; Packing Demand Sheet</h2>
          <p className="text-sm text-slate-500">
            Single source of truth — reflects customer skips, pauses, and one-time add-ons in real time.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="px-3 py-2 border border-slate-200 rounded-xl bg-white text-sm font-medium"
          />
          <button
            onClick={() => load(date)}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-sm font-medium"
          >
            <RefreshCw className="w-4 h-4" />
            Refresh
          </button>
          <button
            onClick={handleExport}
            disabled={exporting}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#1B6B3A] hover:bg-[#15552E] text-white text-sm font-semibold shadow-sm"
          >
            <Download className="w-4 h-4" />
            {exporting ? 'Exporting...' : 'Export CSV'}
          </button>
        </div>
      </div>

      {data && (
        <div className="flex flex-wrap items-center gap-4">
          <span
            className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-bold ${
              data.isLocked
                ? 'bg-amber-100 text-amber-900 border border-amber-300'
                : 'bg-emerald-100 text-emerald-900 border border-emerald-300'
            }`}
          >
            {data.isLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
            {data.isLocked
              ? `LOCKED (after ${data.cutoffTime} IST cutoff)`
              : `OPEN (locks at ${data.cutoffTime} IST)`}
          </span>

          <div className="text-sm text-slate-600">
            Active Stops: <strong className="text-slate-900">{data.activeStopsCount}</strong>
          </div>
          <div className="text-sm text-slate-600">
            Total Units to Pack: <strong className="text-slate-900">{totalUnits}</strong>
          </div>
          <div className="text-sm text-slate-600">
            Estimated Value: <strong className="text-emerald-700">{formatINR(totalValuePaise)}</strong>
          </div>
        </div>
      )}

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-slate-500">Calculating demand sheet...</div>
        ) : !data || data.items.length === 0 ? (
          <div className="p-10 text-center text-slate-500">
            <PackageCheck className="w-8 h-8 mx-auto mb-2 text-slate-400" />
            No units scheduled for {date}.
          </div>
        ) : (
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold uppercase text-slate-500">
                <th className="py-3.5 px-5">Product</th>
                <th className="py-3.5 px-5">Unit</th>
                <th className="py-3.5 px-5 text-right">Subscription Qty</th>
                <th className="py-3.5 px-5 text-right">One-time Add-ons</th>
                <th className="py-3.5 px-5 text-right">Total to Pack</th>
                <th className="py-3.5 px-5 text-right">Est. Revenue</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {data.items.map((item) => (
                <tr key={item.productId} className="hover:bg-slate-50/70">
                  <td className="py-3.5 px-5 font-semibold text-slate-900">{item.productName}</td>
                  <td className="py-3.5 px-5 text-slate-500">{item.productUnit}</td>
                  <td className="py-3.5 px-5 text-right">{item.subscriptionQty}</td>
                  <td className="py-3.5 px-5 text-right text-amber-700 font-medium">{item.addonQty}</td>
                  <td className="py-3.5 px-5 text-right font-bold text-slate-900">{item.totalQty}</td>
                  <td className="py-3.5 px-5 text-right font-semibold text-emerald-700">
                    {formatINR(item.estimatedRevenuePaise)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
