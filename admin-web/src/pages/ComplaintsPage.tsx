import React, { useEffect, useState } from 'react';
import { CheckCircle2, IndianRupee } from 'lucide-react';
import { useToast } from '../components/Toast';
import { apiFetch, formatINR } from '../lib/api';

interface Complaint {
  id: string;
  category: string;
  description: string;
  photoUrl: string | null;
  status: 'OPEN' | 'RESOLVED' | 'REJECTED';
  refundAmountPaise: number;
  adminNote: string | null;
  createdAt: string;
  user: { id: string; name: string; phone: string; address: string | null };
}

export function ComplaintsPage() {
  const { showToast } = useToast();
  const [complaints, setComplaints] = useState<Complaint[]>([]);
  const [loading, setLoading] = useState(true);
  const [resolving, setResolving] = useState<Complaint | null>(null);
  const [refundRupees, setRefundRupees] = useState('60');
  const [adminNote, setAdminNote] = useState('Issued full wallet refund for issue');
  const [saving, setSaving] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const res = await apiFetch<{ complaints: Complaint[] }>('/admin/complaints');
      setComplaints(res.complaints);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function handleResolve(e: React.FormEvent) {
    e.preventDefault();
    if (!resolving) return;
    setSaving(true);
    try {
      await apiFetch(`/admin/complaints/${resolving.id}/resolve`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: 'RESOLVED',
          refundAmountPaise: Math.round(Number(refundRupees) * 100),
          adminNote,
        }),
      });
      showToast(
        Number(refundRupees) > 0
          ? `Complaint resolved & ₹${refundRupees} refunded to ${resolving.user.name}'s wallet.`
          : `Complaint resolved for ${resolving.user.name}.`,
        'success'
      );
      setResolving(null);
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to resolve complaint', 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">Customer Complaints Queue</h2>
        <p className="text-sm text-slate-500">Review spoilt, leaked, or missed delivery reports and credit wallet refunds.</p>
      </div>

      {loading ? (
        <div className="p-8 text-center text-slate-500">Loading complaints...</div>
      ) : (
        <div className="space-y-4">
          {complaints.map((c) => (
            <div
              key={c.id}
              className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 flex flex-wrap items-start justify-between gap-4"
            >
              <div className="space-y-1.5 max-w-2xl">
                <div className="flex items-center gap-2">
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${
                      c.status === 'OPEN'
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-emerald-100 text-emerald-800'
                    }`}
                  >
                    {c.status}
                  </span>
                  <span className="text-xs font-bold text-slate-700">{c.category}</span>
                  <span className="text-xs text-slate-400">
                    · {c.user.name} ({c.user.phone})
                  </span>
                </div>
                <p className="text-sm text-slate-800">{c.description}</p>
                {c.photoUrl && (
                  <img
                    src={c.photoUrl}
                    alt="Complaint evidence"
                    className="mt-2 h-24 rounded-xl border border-slate-200 object-cover"
                  />
                )}
                {c.status !== 'OPEN' && (
                  <p className="text-xs text-emerald-700 font-medium">
                    Resolved: {c.adminNote} (Refunded {formatINR(c.refundAmountPaise)})
                  </p>
                )}
              </div>

              {c.status === 'OPEN' ? (
                <button
                  onClick={() => {
                    setResolving(c);
                    setRefundRupees('60');
                    setAdminNote('Issued wallet refund for complaint');
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1B6B3A] hover:bg-[#15552E] text-white text-xs font-semibold"
                >
                  <IndianRupee className="w-3.5 h-3.5" />
                  Resolve &amp; Refund
                </button>
              ) : (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                  <CheckCircle2 className="w-4 h-4" /> Closed
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      {resolving && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <form onSubmit={handleResolve} className="w-full max-w-md bg-white rounded-2xl p-6 space-y-4 shadow-xl">
            <h3 className="text-lg font-bold text-slate-900">Resolve Complaint</h3>
            <p className="text-xs text-slate-500">
              Customer: <strong>{resolving.user.name}</strong> ({resolving.category})
            </p>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Refund to Wallet (₹) — enter 0 for no refund
              </label>
              <input
                type="number"
                min="0"
                step="1"
                value={refundRupees}
                onChange={(e) => setRefundRupees(e.target.value)}
                required
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Resolution Note</label>
              <input
                value={adminNote}
                onChange={(e) => setAdminNote(e.target.value)}
                required
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResolving(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-xl bg-[#1B6B3A] text-white text-sm font-semibold"
              >
                {saving ? 'Resolving...' : 'Confirm & Refund'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
