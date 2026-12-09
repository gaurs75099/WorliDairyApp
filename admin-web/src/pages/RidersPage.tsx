import React, { useEffect, useState } from 'react';
import { Plus, UserPlus, Check } from 'lucide-react';
import { useToast } from '../components/Toast';
import { apiFetch } from '../lib/api';

interface Rider {
  id: string;
  name: string;
  phone: string;
  assignedCustomers: Array<{
    id: string;
    name: string;
    phone: string;
    address: string | null;
    routeOrder: number;
  }>;
}

interface Customer {
  id: string;
  name: string;
  phone: string;
  address: string | null;
  assignedRider: { id: string; name: string } | null;
}

export function RidersPage() {
  const { showToast } = useToast();
  const [riders, setRiders] = useState<Rider[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(true);

  const [addModal, setAddModal] = useState(false);
  const [riderName, setRiderName] = useState('');
  const [riderPhone, setRiderPhone] = useState('');

  const [assignRider, setAssignRider] = useState<Rider | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const [rRes, cRes] = await Promise.all([
        apiFetch<{ riders: Rider[] }>('/admin/riders'),
        apiFetch<{ customers: Customer[] }>('/admin/customers'),
      ]);
      setRiders(rRes.riders);
      setCustomers(cRes.customers);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function handleAddRider(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await apiFetch('/admin/riders', {
        method: 'POST',
        body: JSON.stringify({ name: riderName, phone: riderPhone }),
      });
      showToast(`Rider "${riderName}" added!`, 'success');
      setAddModal(false);
      setRiderName('');
      setRiderPhone('');
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to add rider', 'error');
    } finally {
      setSaving(false);
    }
  }

  function openAssign(rider: Rider) {
    setAssignRider(rider);
    setSelectedIds(rider.assignedCustomers.map((c) => c.id));
  }

  function toggleCustomer(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function handleSaveAssign() {
    if (!assignRider || selectedIds.length === 0) return;
    setSaving(true);
    try {
      await apiFetch(`/admin/riders/${assignRider.id}/assign-customers`, {
        method: 'POST',
        body: JSON.stringify({ customerIds: selectedIds }),
      });
      showToast(`Assigned ${selectedIds.length} stop(s) to ${assignRider.name}.`, 'success');
      setAssignRider(null);
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to assign stops', 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Riders &amp; Morning Routes</h2>
          <p className="text-sm text-slate-500">Add delivery riders and assign customer stops to their routes.</p>
        </div>
        <button
          onClick={() => setAddModal(true)}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#1B6B3A] hover:bg-[#15552E] text-white text-sm font-semibold"
        >
          <Plus className="w-4 h-4" />
          Add Rider
        </button>
      </div>

      {loading ? (
        <div className="p-8 text-center text-slate-500">Loading riders...</div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {riders.map((rider) => (
            <div key={rider.id} className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-lg font-bold text-slate-900">{rider.name}</h3>
                  <p className="text-xs text-slate-500">Phone / Login: {rider.phone} (OTP: 123456)</p>
                </div>
                <button
                  onClick={() => openAssign(rider)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  Assign Stops ({rider.assignedCustomers.length})
                </button>
              </div>

              <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                {rider.assignedCustomers.map((c, idx) => (
                  <div key={c.id} className="py-2 flex items-center justify-between text-xs">
                    <div>
                      <span className="inline-block w-5 font-bold text-slate-400">#{idx + 1}</span>
                      <span className="font-semibold text-slate-800">{c.name}</span>
                      <span className="text-slate-400 ml-2">{c.phone}</span>
                    </div>
                    <span className="text-slate-500 truncate max-w-[200px]">{c.address}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {addModal && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <form onSubmit={handleAddRider} className="w-full max-w-sm bg-white rounded-2xl p-6 space-y-4 shadow-xl">
            <h3 className="text-lg font-bold text-slate-900">Add New Rider</h3>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Rider Name</label>
              <input
                value={riderName}
                onChange={(e) => setRiderName(e.target.value)}
                required
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">10-Digit Phone</label>
              <input
                value={riderPhone}
                onChange={(e) => setRiderPhone(e.target.value)}
                minLength={10}
                required
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAddModal(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-xl bg-[#1B6B3A] text-white text-sm font-semibold"
              >
                {saving ? 'Adding...' : 'Add Rider'}
              </button>
            </div>
          </form>
        </div>
      )}

      {assignRider && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white rounded-2xl p-6 space-y-4 shadow-xl">
            <h3 className="text-lg font-bold text-slate-900">
              Assign Customers to {assignRider.name}
            </h3>
            <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
              {customers.map((c) => {
                const checked = selectedIds.includes(c.id);
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => toggleCustomer(c.id)}
                    className="w-full px-4 py-2.5 flex items-center justify-between text-left hover:bg-slate-50"
                  >
                    <div>
                      <div className="text-sm font-semibold text-slate-900">{c.name}</div>
                      <div className="text-xs text-slate-500">
                        {c.address} · Current: {c.assignedRider?.name ?? 'None'}
                      </div>
                    </div>
                    <div
                      className={`w-5 h-5 rounded-md flex items-center justify-center border ${
                        checked ? 'bg-[#1B6B3A] border-[#1B6B3A] text-white' : 'border-slate-300'
                      }`}
                    >
                      {checked && <Check className="w-3.5 h-3.5" />}
                    </div>
                  </button>
                );
              })}
            </div>
            <div className="flex justify-between items-center pt-2">
              <span className="text-xs text-slate-500">{selectedIds.length} customers selected</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setAssignRider(null)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-sm"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={saving || selectedIds.length === 0}
                  onClick={handleSaveAssign}
                  className="px-4 py-2 rounded-xl bg-[#1B6B3A] text-white text-sm font-semibold disabled:opacity-50"
                >
                  {saving ? 'Assigning...' : 'Save Route'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
