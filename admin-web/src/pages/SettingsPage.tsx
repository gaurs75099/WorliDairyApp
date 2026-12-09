import React, { useEffect, useState } from 'react';
import { Save, CheckCircle2, PlayCircle, ShieldCheck, CreditCard, RefreshCw } from 'lucide-react';
import { useToast } from '../components/Toast';
import { apiFetch } from '../lib/api';

interface Settings {
  orderCutoffTime: string;
  riderLockoutTime: string;
  lowBalanceDaysThreshold: number;
}

interface RazorpayStatus {
  configured: boolean;
  keyIdMasked: string;
  mode: 'TEST' | 'LIVE';
  allowTestFallback: boolean;
  connected?: boolean;
  message?: string;
  error?: string;
}

export function SettingsPage() {
  const { showToast } = useToast();
  const [settings, setSettings] = useState<Settings>({
    orderCutoffTime: '20:00',
    riderLockoutTime: '07:00',
    lowBalanceDaysThreshold: 2,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [rpStatus, setRpStatus] = useState<RazorpayStatus | null>(null);
  const [rpKeyId, setRpKeyId] = useState('');
  const [rpKeySecret, setRpKeySecret] = useState('');
  const [rpTesting, setRpTesting] = useState(false);

  useEffect(() => {
    Promise.all([
      apiFetch<{ settings: Settings }>('/admin/settings'),
      apiFetch<RazorpayStatus>('/admin/razorpay/status'),
    ])
      .then(([settingsRes, razorpayRes]) => {
        setSettings(settingsRes.settings);
        setRpStatus(razorpayRes);
      })
      .finally(() => setLoading(false));
  }, []);

  async function handleTestRazorpay() {
    setRpTesting(true);
    try {
      const res = await apiFetch<RazorpayStatus>('/admin/razorpay/test', { method: 'POST' });
      setRpStatus(res);
      showToast(
        res.connected
          ? res.message || 'Razorpay connected!'
          : res.error || 'Razorpay connection failed',
        res.connected ? 'success' : 'error'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to test Razorpay', 'error');
    } finally {
      setRpTesting(false);
    }
  }

  async function handleSaveRazorpayKeys(e: React.FormEvent) {
    e.preventDefault();
    const cleanId = rpKeyId.trim();
    const cleanSecret = rpKeySecret.trim();
    if (!cleanId.startsWith('rzp_test_') && !cleanId.startsWith('rzp_live_')) {
      showToast('Key ID must start with rzp_test_ or rzp_live_.', 'error');
      return;
    }
    if (cleanSecret.length < 8) {
      showToast('Key Secret must be at least 8 characters.', 'error');
      return;
    }
    setRpTesting(true);
    try {
      const res = await apiFetch<RazorpayStatus & { saved: boolean }>('/admin/razorpay/keys', {
        method: 'POST',
        body: JSON.stringify({ keyId: cleanId, keySecret: cleanSecret }),
      });
      setRpStatus(res);
      setRpKeySecret('');
      showToast(
        res.connected
          ? 'Keys saved and verified with Razorpay!'
          : `Keys saved, but Razorpay returned: ${res.error}`,
        res.connected ? 'success' : 'info'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update Razorpay keys', 'error');
    } finally {
      setRpTesting(false);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSavedMessage(null);
    try {
      const res = await apiFetch<{ settings: Settings; reopenedCount?: number }>('/admin/settings', {
        method: 'PATCH',
        body: JSON.stringify({ ...settings, reopenMissedToday: true }),
      });
      setSettings(res.settings);
      const successMsg = res.reopenedCount
        ? `Settings saved and ${res.reopenedCount} missed-window stop(s) reopened for today.`
        : 'Settings saved and enforced immediately on the server.';
      setSavedMessage(successMsg);
      showToast(successMsg, 'success');
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Failed to save settings';
      setError(errMsg);
      showToast(errMsg, 'error');
    } finally {
      setSaving(false);
    }
  }

  async function applyPreset(preset: Partial<Settings> & { reopenMissedToday?: boolean }, msg: string) {
    setSaving(true);
    setError(null);
    setSavedMessage(null);
    try {
      const res = await apiFetch<{ settings: Settings; reopenedCount?: number }>('/admin/settings', {
        method: 'PATCH',
        body: JSON.stringify(preset),
      });
      setSettings(res.settings);
      const finalMsg = res.reopenedCount
        ? `${msg} Reopened ${res.reopenedCount} stop(s) for riders.`
        : msg;
      setSavedMessage(finalMsg);
      showToast(finalMsg, 'success');
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Failed to apply preset';
      setError(errMsg);
      showToast(errMsg, 'error');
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
        <>
          <div className="bg-emerald-50/70 rounded-2xl border border-emerald-200 p-5 space-y-3">
            <div className="text-sm font-bold text-emerald-950">
              Quick Shift Controls (For Daytime Delivery Testing)
            </div>
            <p className="text-xs text-emerald-900">
              Morning routes lock at 07:00 IST. Use these 1-click presets to reopen today&apos;s stops for marking deliveries during testing, then restore strict 07:00 IST lockout anytime.
            </p>
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  applyPreset(
                    { riderLockoutTime: '23:59', reopenMissedToday: true },
                    'Delivery shift opened until 23:59 IST!'
                  )
                }
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#1B6B3A] hover:bg-[#15552E] text-white text-xs font-semibold"
              >
                <PlayCircle className="w-4 h-4" />
                Open Today&apos;s Shift (23:59) &amp; Reopen Stops
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  applyPreset(
                    { orderCutoffTime: '20:00', riderLockoutTime: '07:00' },
                    'Production rules restored (Cutoff 20:00 · Lockout 07:00).'
                  )
                }
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold"
              >
                <ShieldCheck className="w-4 h-4" />
                Restore Strict Rules (20:00 / 07:00)
              </button>
            </div>
          </div>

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
          {savedMessage && (
            <div className="p-3 rounded-xl bg-emerald-50 text-emerald-800 text-xs font-semibold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4" />
              {savedMessage}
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

          {/* Razorpay Payment Gateway Setup & Live Connection Check */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <CreditCard className="w-4 h-4 text-[#1B6B3A]" />
                  Razorpay Payment Gateway ({rpStatus?.mode ?? 'TEST'} Mode)
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  Active Key: <code>{rpStatus?.keyIdMasked ?? 'Loading...'}</code> · Real Razorpay Checkout popup activates automatically once your Dashboard Business Website Details &amp; Payment Gateway are approved.
                </p>
              </div>
              <button
                type="button"
                disabled={rpTesting}
                onClick={handleTestRazorpay}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-semibold text-slate-700 shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${rpTesting ? 'animate-spin' : ''}`} />
                {rpTesting ? 'Checking...' : 'Test Connection'}
              </button>
            </div>

            {rpStatus && typeof rpStatus.connected === 'boolean' && (
              <div
                className={`p-3 rounded-xl text-xs font-semibold ${
                  rpStatus.connected
                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                    : 'bg-amber-50 text-amber-900 border border-amber-200'
                }`}
              >
                {rpStatus.connected
                  ? `✓ ${rpStatus.message}`
                  : `⚠ Razorpay API: ${rpStatus.error}. Complete Business Website Details & Payment Gateway activation in Razorpay Dashboard, or enter an activated key below. (Built-in Test Mode Checkout stays active as fallback.)`}
              </div>
            )}

            <form onSubmit={handleSaveRazorpayKeys} className="space-y-3 pt-1">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Razorpay Key ID
                  </label>
                  <input
                    type="text"
                    value={rpKeyId}
                    onChange={(e) => setRpKeyId(e.target.value)}
                    placeholder="rzp_test_..."
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Razorpay Key Secret
                  </label>
                  <input
                    type="password"
                    value={rpKeySecret}
                    onChange={(e) => setRpKeySecret(e.target.value)}
                    placeholder="Enter Key Secret"
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={rpTesting}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold"
              >
                <Save className="w-3.5 h-3.5" />
                {rpTesting ? 'Verifying...' : 'Save & Verify Razorpay Keys'}
              </button>
            </form>
          </div>
        </>
      )}
    </div>
  );
}
