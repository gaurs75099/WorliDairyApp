import React, { useEffect, useState } from 'react';
import { Save, CheckCircle2 } from 'lucide-react';
import { apiFetch } from '../lib/api';

interface Settings {
  orderCutoffTime: string;
  riderLockoutTime: string;
  lowBalanceDaysThreshold: number;
}

export function SettingsPage() {
  const [settings, setSettings] = useState<Settings>({
    orderCutoffTime: '20:00',
    riderLockoutTime: '07:00',
    lowBalanceDaysThreshold: 2,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedBanner, setSavedBanner] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ settings: Settings }>('/admin/settings')
      .then((res) => setSettings(res.settings))
      .finally(() => setLoading(false));
  }, []);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSavedBanner(false);
    try {
      const res = await apiFetch<{ settings: Settings }>('/admin/settings', {
        method: 'PATCH',
        body: JSON.stringify(settings),
      });
      setSettings(res.settings);
      setSavedBanner(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="max-w-xl space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">Operational Cutoffs &amp; Rules (IST)</h2>
        <p className="text-sm text-slate-500">
          All times run strictly in IST (UTC+05:30) on the server, regardless of device timezone.
        </p>
      </div>

      {loading ? (
        <div className="p-8 text-slate-500">Loading settings...</div>
      ) : (
        <form
          onSubmit={handleSave}
          className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-5"
        >
          <div>
            <label className="block text-sm font-semibold text-slate-800 mb-1">
              Nightly Order Cutoff Time (HH:MM IST)
            </label>
            <input
              type="text"
              pattern="^([01]\d|2[0-3]):([0-5]\d)$"
              value={settings.orderCutoffTime}
              onChange={(e) => setSettings({ ...settings, orderCutoffTime: e.target.value })}
              required
              className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
            />
            <p className="text-xs text-slate-500 mt-1">
              Default: <code>20:00</code> (8:00 PM IST). Consumer edits after this time apply from the day after tomorrow.
            </p>
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-800 mb-1">
              Morning Rider Lockout Time (HH:MM IST)
            </label>
            <input
              type="text"
              pattern="^([01]\d|2[0-3]):([0-5]\d)$"
              value={settings.riderLockoutTime}
              onChange={(e) => setSettings({ ...settings, riderLockoutTime: e.target.value })}
              required
              className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
            />
            <p className="text-xs text-slate-500 mt-1">
              Default: <code>07:00</code> (7:00 AM IST). Reviewers testing rider deliveries after 7:00 AM IST can temporarily adjust this window here.
            </p>
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-800 mb-1">
              Low-Balance Warning Threshold (Days)
            </label>
            <input
              type="number"
              min="1"
              max="30"
              value={settings.lowBalanceDaysThreshold}
              onChange={(e) =>
                setSettings({ ...settings, lowBalanceDaysThreshold: Number(e.target.value) })
              }
              required
              className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
            />
            <p className="text-xs text-slate-500 mt-1">
              Default: <code>2</code> days. Consumers receive a recharge warning when balance covers fewer than this many days.
            </p>
          </div>

          {error && <div className="p-3 rounded-xl bg-red-50 text-red-700 text-xs">{error}</div>}
          {savedBanner && (
            <div className="p-3 rounded-xl bg-emerald-50 text-emerald-800 text-xs font-semibold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4" />
              Settings saved and enforced immediately on the server.
            </div>
          )}

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#1B6B3A] hover:bg-[#15552E] text-white text-sm font-semibold"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        </form>
      )}
    </div>
  );
}
