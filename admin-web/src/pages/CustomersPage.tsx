import React, { useEffect, useState } from 'react';
import { Search, Wallet, Flame } from 'lucide-react';
import { useToast } from '../components/Toast';
import { apiFetch, formatINR } from '../lib/api';

interface Customer {
  id: string;
  name: string;
  phone: string;
  address: string | null;
  walletBalancePaise: number;
  currentStreak: number;
  emptyBottlesDue: number;
  assignedRider: { id: string; name: string } | null;
  subscriptions: Array<{
    id: string;
    quantity: number;
    frequency: string;
    status: string;
    product: { name: string; unit: string; pricePaise: number };
  }>;
}

export function CustomersPage() {
  const { showToast } = useToast();
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const [selected, setSelected] = useState<Customer | null>(null);
  const [direction, setDirection] = useState<'CREDIT' | 'DEBIT'>('CREDIT');
  const [amountRupees, setAmountRupees] = useState('100');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const res = await apiFetch<{ customers: Customer[] }>('/admin/customers');
      setCustomers(res.customers);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  const filtered = customers.filter(
    (c) =>
      c.name.toLowerCase().includes(search.toLowerCase()) ||
      c.phone.includes(search) ||
      (c.address ?? '').toLowerCase().includes(search.toLowerCase())
  );

  async function handleWalletAdjust(e: React.FormEvent) {
    e.preventDefault();
    if (!selected) return;
    setError(null);
    setSaving(true);
    try {
      await apiFetch(`/admin/customers/${selected.id}/wallet-adjust`, {
        method: 'POST',
        body: JSON.stringify({
          direction,
          amountPaise: Math.round(Number(amountRupees) * 100),
          reason,
        }),
      });
      showToast(
        `${direction === 'CREDIT' ? 'Credited' : 'Debited'} ₹${amountRupees} for ${selected.name}.`,
        'success'
      );
      setSelected(null);
      setReason('');
      await load();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Adjustment failed';
      setError(msg);
      showToast(msg, 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Customers &amp; Wallets</h2>
          <p className="text-sm text-slate-500">
            View active subscriptions, streaks, and perform audited manual wallet credits/debits.
          </p>
        </div>

        <div className="relative w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, phone, area..."
            className="w-full pl-9 pr-3 py-2 border border-slate-200 rounded-xl bg-white text-sm"
          />
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-x-auto">
        {loading ? (
          <div className="p-8 text-center text-slate-500">Loading customers...</div>
        ) : (
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold uppercase text-slate-500">
                <th className="py-3.5 px-5">Customer</th>
                <th className="py-3.5 px-5">Subscriptions</th>
                <th className="py-3.5 px-5">Rider</th>
                <th className="py-3.5 px-5">Streak / Bottles</th>
                <th className="py-3.5 px-5 text-right">Wallet Balance</th>
                <th className="py-3.5 px-5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filtered.map((c) => {
                const dailySpend = c.subscriptions
                  .filter((s) => s.status === 'ACTIVE')
                  .reduce((sum, s) => sum + s.product.pricePaise * s.quantity, 0);
                const isLow = dailySpend > 0 && c.walletBalancePaise < dailySpend * 2;
                return (
                  <tr key={c.id} className="hover:bg-slate-50/70">
                    <td className="py-3.5 px-5">
                      <div className="font-semibold text-slate-900">{c.name}</div>
                      <div className="text-xs text-slate-500">{c.phone}</div>
                      <div className="text-xs text-slate-400 truncate max-w-xs">{c.address}</div>
                    </td>
                    <td className="py-3.5 px-5">
                      {c.subscriptions.length === 0 ? (
                        <span className="text-xs text-slate-400">No subscription</span>
                      ) : (
                        <div className="space-y-1">
                          {c.subscriptions.map((s) => (
                            <div key={s.id} className="text-xs">
                              <span className="font-semibold text-slate-800">
                                {s.quantity}× {s.product.name}
                              </span>{' '}
                              <span className="text-slate-500">({s.frequency})</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-5 text-xs text-slate-600">
                      {c.assignedRider?.name ?? 'Unassigned'}
                    </td>
                    <td className="py-3.5 px-5 text-xs">
                      <div className="inline-flex items-center gap-1 text-amber-700 font-semibold">
                        <Flame className="w-3.5 h-3.5" /> {c.currentStreak}d
                      </div>
                      <div className="text-slate-500">{c.emptyBottlesDue} bottles due</div>
                    </td>
                    <td className="py-3.5 px-5 text-right">
                      <span
                        className={`font-bold ${isLow ? 'text-red-600' : 'text-emerald-700'}`}
                      >
                        {formatINR(c.walletBalancePaise)}
                      </span>
                      {isLow && <div className="text-[11px] text-red-600 font-medium">Low (&lt;2d)</div>}
                    </td>
                    <td className="py-3.5 px-5 text-right">
                      <button
                        onClick={() => {
                          setSelected(c);
                          setDirection('CREDIT');
                          setAmountRupees('100');
                          setReason('');
                          setError(null);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700"
                      >
                        <Wallet className="w-3.5 h-3.5" />
                        Adjust Wallet
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {selected && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleWalletAdjust}
            className="w-full max-w-md bg-white rounded-2xl p-6 space-y-4 shadow-xl"
          >
            <h3 className="text-lg font-bold text-slate-900">
              Adjust Wallet: {selected.name}
            </h3>
            <p className="text-xs text-slate-500">
              Current Balance: <strong>{formatINR(selected.walletBalancePaise)}</strong>
            </p>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setDirection('CREDIT')}
                className={`py-2 rounded-xl text-sm font-semibold border ${
                  direction === 'CREDIT'
                    ? 'bg-emerald-50 border-emerald-600 text-emerald-800'
                    : 'border-slate-200 text-slate-600'
                }`}
              >
                + Credit
              </button>
              <button
                type="button"
                onClick={() => setDirection('DEBIT')}
                className={`py-2 rounded-xl text-sm font-semibold border ${
                  direction === 'DEBIT'
                    ? 'bg-red-50 border-red-600 text-red-800'
                    : 'border-slate-200 text-slate-600'
                }`}
              >
                - Debit
              </button>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Amount (₹)</label>
              <input
                type="number"
                min="1"
                step="1"
                value={amountRupees}
                onChange={(e) => setAmountRupees(e.target.value)}
                required
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Required Reason (Audit Log)
              </label>
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g., Goodwill credit for delayed delivery"
                minLength={3}
                required
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
              />
            </div>

            {error && <div className="p-2.5 rounded-lg bg-red-50 text-red-700 text-xs">{error}</div>}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-xl bg-[#1B6B3A] text-white text-sm font-semibold"
              >
                {saving ? 'Applying...' : 'Confirm Adjustment'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
