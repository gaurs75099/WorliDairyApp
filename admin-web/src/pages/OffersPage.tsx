import React, { useEffect, useState } from 'react';
import { Plus, Tag, Edit3 } from 'lucide-react';
import { useToast } from '../components/Toast';
import { apiFetch, formatINR } from '../lib/api';

interface Offer {
  id: string;
  code: string;
  title: string;
  description: string;
  type: 'NEW_SUBSCRIBER_MILK_1_RUPEE' | 'RECHARGE_BONUS' | 'PREPAID_FREE_DAYS';
  valuePaise: number;
  minAmountPaise: number;
  durationDays: number;
  eligibility: 'NEW_SUBSCRIBER' | 'ALL';
  startDate: string;
  endDate: string;
  usageLimitPerCustomer: number;
  isActive: boolean;
  redemptionCount: number;
  uniqueCustomersUsed: number;
  totalDiscountGivenPaise: number;
}

export function OffersPage() {
  const { showToast } = useToast();
  const [offers, setOffers] = useState<Offer[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Offer | null>(null);

  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [type, setType] = useState<Offer['type']>('RECHARGE_BONUS');
  const [valueRupees, setValueRupees] = useState('100');
  const [minAmountRupees, setMinAmountRupees] = useState('2000');
  const [durationDays, setDurationDays] = useState('30');
  const [eligibility, setEligibility] = useState<'NEW_SUBSCRIBER' | 'ALL'>('ALL');
  const [startDate, setStartDate] = useState('2026-12-01');
  const [endDate, setEndDate] = useState('2027-03-31');
  const [usageLimitPerCustomer, setUsageLimitPerCustomer] = useState('1');
  const [saving, setSaving] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const res = await apiFetch<{ offers: Offer[] }>('/admin/offers');
      setOffers(res.offers);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  function openCreate() {
    setEditing(null);
    setCode('');
    setTitle('');
    setDescription('');
    setType('RECHARGE_BONUS');
    setValueRupees('100');
    setMinAmountRupees('2000');
    setDurationDays('30');
    setEligibility('ALL');
    setStartDate('2026-12-01');
    setEndDate('2027-03-31');
    setUsageLimitPerCustomer('1');
    setModalOpen(true);
  }

  function openEdit(o: Offer) {
    setEditing(o);
    setCode(o.code);
    setTitle(o.title);
    setDescription(o.description);
    setType(o.type);
    setValueRupees(String(o.valuePaise / 100));
    setMinAmountRupees(String(o.minAmountPaise / 100));
    setDurationDays(String(o.durationDays));
    setEligibility(o.eligibility);
    setStartDate(o.startDate);
    setEndDate(o.endDate);
    setUsageLimitPerCustomer(String(o.usageLimitPerCustomer));
    setModalOpen(true);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        code,
        title,
        description,
        type,
        valuePaise: Math.round(Number(valueRupees) * 100),
        minAmountPaise: Math.round(Number(minAmountRupees) * 100),
        durationDays: Number(durationDays),
        eligibility,
        startDate,
        endDate,
        usageLimitPerCustomer: Number(usageLimitPerCustomer),
      };
      if (editing) {
        await apiFetch(`/admin/offers/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        showToast(`Offer ${editing.code} updated.`, 'success');
      } else {
        await apiFetch('/admin/offers', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showToast(`Offer ${code.toUpperCase()} created.`, 'success');
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save offer', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function toggleOffer(o: Offer) {
    try {
      await apiFetch(`/admin/offers/${o.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !o.isActive }),
      });
      showToast(`Offer ${o.code} turned ${!o.isActive ? 'ON' : 'OFF'}.`, 'info');
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to toggle offer', 'error');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Offers &amp; Promotions</h2>
          <p className="text-sm text-slate-500">
            Server-enforced offers with per-customer limits, schedule windows, and discount analytics.
          </p>
        </div>
        <button
          onClick={openCreate}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#1B6B3A] hover:bg-[#15552E] text-white text-sm font-semibold"
        >
          <Plus className="w-4 h-4" />
          Create Offer
        </button>
      </div>

      {loading ? (
        <div className="p-8 text-center text-slate-500">Loading offers...</div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {offers.map((o) => (
            <div
              key={o.id}
              className={`bg-white rounded-2xl border p-5 shadow-sm flex flex-col justify-between ${
                o.isActive ? 'border-emerald-200' : 'border-slate-200 opacity-70'
              }`}
            >
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 text-xs font-bold">
                    <Tag className="w-3.5 h-3.5" />
                    {o.code}
                  </span>
                  <button
                    onClick={() => toggleOffer(o)}
                    className={`px-2.5 py-1 rounded-full text-xs font-bold ${
                      o.isActive ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'
                    }`}
                  >
                    {o.isActive ? 'Active' : 'Off'}
                  </button>
                </div>

                <div>
                  <h3 className="font-bold text-slate-900">{o.title}</h3>
                  <p className="text-xs text-slate-500 mt-1">{o.description}</p>
                </div>

                <div className="text-xs text-slate-600 space-y-1 bg-slate-50 p-3 rounded-xl">
                  <div>Type: <strong>{o.type}</strong></div>
                  <div>Eligibility: <strong>{o.eligibility}</strong> · Limit: {o.usageLimitPerCustomer}/cust</div>
                  <div>Window: {o.startDate} to {o.endDate}</div>
                </div>
              </div>

              <div className="mt-4 pt-4 border-t border-slate-100 flex items-center justify-between text-xs">
                <div>
                  <div className="text-slate-500">
                    Used by <strong className="text-slate-900">{o.uniqueCustomersUsed}</strong> customer(s)
                  </div>
                  <div className="text-emerald-700 font-bold">
                    Total discount: {formatINR(o.totalDiscountGivenPaise)}
                  </div>
                </div>
                <button
                  onClick={() => openEdit(o)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 font-semibold text-slate-700"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  Edit
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleSave}
            className="w-full max-w-lg bg-white rounded-2xl p-6 space-y-3 shadow-xl max-h-[90vh] overflow-y-auto"
          >
            <h3 className="text-lg font-bold text-slate-900">
              {editing ? `Edit Offer (${editing.code})` : 'Create Offer'}
            </h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Code</label>
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  disabled={Boolean(editing)}
                  required
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm uppercase"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Type</label>
                <select
                  value={type}
                  onChange={(e) => setType(e.target.value as Offer['type'])}
                  disabled={Boolean(editing)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm bg-white"
                >
                  <option value="RECHARGE_BONUS">RECHARGE_BONUS</option>
                  <option value="PREPAID_FREE_DAYS">PREPAID_FREE_DAYS</option>
                  <option value="NEW_SUBSCRIBER_MILK_1_RUPEE">NEW_SUBSCRIBER_MILK_1_RUPEE</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Title</label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Description</label>
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                required
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
              />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Value / Price (₹)</label>
                <input
                  type="number"
                  value={valueRupees}
                  onChange={(e) => setValueRupees(e.target.value)}
                  required
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Min Recharge (₹)</label>
                <input
                  type="number"
                  value={minAmountRupees}
                  onChange={(e) => setMinAmountRupees(e.target.value)}
                  required
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Usage Limit/Cust</label>
                <input
                  type="number"
                  min="1"
                  value={usageLimitPerCustomer}
                  onChange={(e) => setUsageLimitPerCustomer(e.target.value)}
                  required
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
                />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Eligibility</label>
                <select
                  value={eligibility}
                  onChange={(e) => setEligibility(e.target.value as 'NEW_SUBSCRIBER' | 'ALL')}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm bg-white"
                >
                  <option value="ALL">ALL</option>
                  <option value="NEW_SUBSCRIBER">NEW_SUBSCRIBER</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Start Date</label>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  required
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">End Date</label>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  required
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-xl bg-[#1B6B3A] text-white text-sm font-semibold"
              >
                {saving ? 'Saving...' : 'Save Offer'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
