import React, { useEffect, useState } from 'react';
import {
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import { useLoading } from '../../components/LoadingOverlay';
import { useToast } from '../../components/Toast';
import { apiRequest } from '../../services/api';
import { formatINR, formatShortDate } from '../../services/format';
import { HomeData } from './ConsumerHomeScreen';

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

interface CalendarDay {
  date: string;
  status: string;
  notDeliveredReason: string | null;
  items: Array<{ productName: string; quantity: number; sourceType: string }>;
}

interface Complaint {
  id: string;
  category: string;
  description: string;
  status: string;
  refundAmountPaise: number;
  adminNote: string | null;
  createdAt: string;
}

interface Props {
  homeData: HomeData;
  onRefresh: () => void;
}

function isValidYmdDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const INSTRUCTION_PRESETS = [
  'Leave at the door',
  'Ring the bell',
  'Hang the bag on the gate',
  'Do not ring bell; leave near shoe rack',
];

export function ScheduleScreen({ homeData, onRefresh }: Props) {
  const insets = useSafeAreaInsets();
  const { showToast } = useToast();
  const { withLoading } = useLoading();
  const [calendarDays, setCalendarDays] = useState<CalendarDay[]>([]);
  const [complaints, setComplaints] = useState<Complaint[]>([]);
  const [instructions, setInstructions] = useState(homeData.user.deliveryInstructions ?? '');
  const [instrError, setInstrError] = useState<string | null>(null);
  const [savingInstr, setSavingInstr] = useState(false);

  const [pauseModalSubId, setPauseModalSubId] = useState<string | null>(null);
  const [pauseStart, setPauseStart] = useState(homeData.cutoffStatus.earliestEditableDate);
  const [pauseEnd, setPauseEnd] = useState(homeData.cutoffStatus.dayAfterTomorrowIST);
  const [pauseError, setPauseError] = useState<string | null>(null);

  const [complaintModal, setComplaintModal] = useState(false);
  const [compCategory, setCompCategory] = useState<'SPOILT' | 'LEAKED' | 'MISSED_DELIVERY'>('LEAKED');
  const [compDesc, setCompDesc] = useState('');
  const [compError, setCompError] = useState<string | null>(null);
  const [compPhoto, setCompPhoto] = useState<string | null>(null);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [editFreqSub, setEditFreqSub] = useState<HomeData['subscriptions'][number] | null>(null);
  const [editFrequency, setEditFrequency] = useState<'DAILY' | 'ALTERNATE_DAYS' | 'WEEKDAYS'>('DAILY');
  const [editWeekdays, setEditWeekdays] = useState<number[]>([1, 3, 5]);
  const [editFreqError, setEditFreqError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  async function loadExtras() {
    const [calRes, compRes] = await Promise.all([
      apiRequest<{ days: CalendarDay[] }>('/consumer/calendar'),
      apiRequest<{ complaints: Complaint[] }>('/consumer/complaints'),
    ]);
    setCalendarDays(calRes.days);
    setComplaints(compRes.complaints);
  }

  useEffect(() => {
    loadExtras();
  }, [homeData]);

  async function onPullRefresh() {
    setRefreshing(true);
    await Promise.all([onRefresh(), loadExtras()]);
    setRefreshing(false);
  }

  async function handleSkipEditableDate(subId: string, action: 'SKIP' | 'UNSKIP') {
    const editableDate = homeData.cutoffStatus.earliestEditableDate;
    try {
      await withLoading('Updating schedule...', async () => {
        const res = await apiRequest<{ message?: string }>(`/consumer/subscriptions/${subId}/skip`, {
          method: 'POST',
          body: JSON.stringify({
            deliveryDate: editableDate,
            action,
          }),
        });
        showToast(
          res.message ||
            (action === 'SKIP'
              ? `Skipped delivery for ${editableDate}.`
              : `Resumed delivery for ${editableDate}.`),
          'success'
        );
        onRefresh();
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update', 'error');
    }
  }

  async function handleCancelSubscription(sub: HomeData['subscriptions'][number]) {
    try {
      await withLoading(`Cancelling ${sub.product.name}...`, async () => {
        const res = await apiRequest<{ notice?: string }>(`/consumer/subscriptions/${sub.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'CANCELLED' }),
        });
        setConfirmCancelId(null);
        showToast(res.notice || `Cancelled ${sub.product.name} subscription.`, 'success');
        onRefresh();
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to cancel subscription', 'error');
    }
  }

  function openEditFrequencyModal(sub: HomeData['subscriptions'][number]) {
    setEditFreqError(null);
    const freq =
      sub.frequency === 'ALTERNATE_DAYS' || sub.frequency === 'WEEKDAYS'
        ? sub.frequency
        : 'DAILY';
    setEditFrequency(freq);
    let parsedDays: number[] = [1, 3, 5];
    if (sub.weekdays) {
      try {
        const arr = JSON.parse(sub.weekdays);
        if (Array.isArray(arr) && arr.length > 0) parsedDays = arr;
      } catch {
        // Fallback to default Mon/Wed/Fri
      }
    }
    setEditWeekdays(parsedDays);
    setEditFreqSub(sub);
  }

  function toggleEditWeekday(dayIdx: number) {
    setEditFreqError(null);
    setEditWeekdays((prev) =>
      prev.includes(dayIdx) ? prev.filter((d) => d !== dayIdx) : [...prev, dayIdx].sort()
    );
  }

  async function handleSaveFrequency() {
    if (!editFreqSub) return;
    setEditFreqError(null);
    if (editFrequency === 'WEEKDAYS' && editWeekdays.length === 0) {
      setEditFreqError('Please select at least one delivery weekday.');
      return;
    }
    try {
      await withLoading('Updating plan frequency...', async () => {
        const res = await apiRequest<{ notice?: string }>(
          `/consumer/subscriptions/${editFreqSub.id}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              frequency: editFrequency,
              weekdays: editFrequency === 'WEEKDAYS' ? editWeekdays : undefined,
            }),
          }
        );
        setEditFreqSub(null);
        showToast(res.notice || 'Subscription plan updated.', 'success');
        onRefresh();
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to update frequency';
      setEditFreqError(msg);
      showToast(msg, 'error');
    }
  }

  async function handleRemoveAddon(
    addon: NonNullable<HomeData['addons']>[number]
  ) {
    try {
      await withLoading(`Removing ${addon.product.name}...`, async () => {
        const res = await apiRequest<{ message?: string }>(`/consumer/addons/${addon.id}`, {
          method: 'DELETE',
        });
        showToast(
          res.message || `Removed ${addon.quantity}× ${addon.product.name} add-on.`,
          'success'
        );
        onRefresh();
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to remove add-on', 'error');
    }
  }

  async function handleChangeQuantity(
    sub: HomeData['subscriptions'][number],
    nextQty: number
  ) {
    if (nextQty < 1) return;
    const stock = sub.product.stockQty ?? 50;
    const maxOrder = sub.product.maxOrderQty ?? 10;
    const maxAllowed = Math.max(0, Math.min(stock, maxOrder));

    if (stock <= 0) {
      showToast(`${sub.product.name} is currently out of stock and cannot be increased.`, 'error');
      return;
    }
    if (nextQty > maxAllowed) {
      const msg =
        stock <= maxOrder
          ? `Only ${stock} unit(s) of ${sub.product.name} left in stock.`
          : `Maximum ${maxOrder} unit(s) of ${sub.product.name} allowed per order.`;
      showToast(msg, 'error');
      return;
    }

    try {
      await withLoading('Updating quantity...', async () => {
        const res = await apiRequest<{ notice: string }>(`/consumer/subscriptions/${sub.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ quantity: nextQty }),
        });
        showToast(res.notice, 'success');
        onRefresh();
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update quantity', 'error');
    }
  }

  async function handleSavePause() {
    if (!pauseModalSubId) return;
    setPauseError(null);
    const start = pauseStart.trim();
    const end = pauseEnd.trim();
    const earliest = homeData.cutoffStatus.earliestEditableDate;

    if (!isValidYmdDate(start) || !isValidYmdDate(end)) {
      setPauseError('Please enter valid dates in YYYY-MM-DD format.');
      return;
    }
    if (start < earliest) {
      setPauseError(`Pause start date cannot be earlier than ${earliest}.`);
      return;
    }
    if (end < start) {
      setPauseError('Pause end date must be on or after the start date.');
      return;
    }

    try {
      await withLoading('Scheduling vacation pause...', async () => {
        const res = await apiRequest<{ notice: string }>(
          `/consumer/subscriptions/${pauseModalSubId}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              pauseStartDate: start,
              pauseEndDate: end,
            }),
          }
        );
        setPauseModalSubId(null);
        showToast(`Vacation pause saved! ${res.notice}`, 'success');
        onRefresh();
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid vacation dates';
      setPauseError(msg);
      showToast(msg, 'error');
    }
  }

  async function handleClearPause(subId: string) {
    try {
      await withLoading('Resuming subscription...', async () => {
        await apiRequest(`/consumer/subscriptions/${subId}`, {
          method: 'PATCH',
          body: JSON.stringify({ pauseStartDate: null, pauseEndDate: null }),
        });
        showToast('Subscription resumed! Vacation pause cleared.', 'success');
        onRefresh();
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to resume', 'error');
    }
  }

  async function handleSaveInstructions() {
    setInstrError(null);
    const cleaned = instructions.trim();
    if (!cleaned) {
      setInstrError('Please enter or select a delivery instruction before saving.');
      return;
    }
    if (cleaned.length > 300) {
      setInstrError('Delivery instructions must be 300 characters or less.');
      return;
    }

    setSavingInstr(true);
    try {
      await withLoading('Saving delivery instructions...', async () => {
        await apiRequest('/consumer/instructions', {
          method: 'PATCH',
          body: JSON.stringify({ deliveryInstructions: cleaned }),
        });
        showToast('Delivery instructions updated for your rider.', 'success');
        onRefresh();
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save instructions';
      setInstrError(msg);
      showToast(msg, 'error');
    } finally {
      setSavingInstr(false);
    }
  }

  async function pickComplaintPhoto() {
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      base64: true,
      quality: 0.4,
    });
    if (!res.canceled && res.assets[0]) {
      const asset = res.assets[0];
      setCompPhoto(
        asset.base64 ? `data:image/jpeg;base64,${asset.base64}` : asset.uri
      );
    }
  }

  async function submitComplaint() {
    setCompError(null);
    const cleaned = compDesc.trim();
    if (cleaned.length < 5) {
      const msg = 'Please enter at least 5 characters describing the issue.';
      setCompError(msg);
      showToast(msg, 'error');
      return;
    }
    if (cleaned.length > 500) {
      setCompError('Description cannot exceed 500 characters.');
      return;
    }
    try {
      await withLoading('Submitting complaint...', async () => {
        const res = await apiRequest<{ message?: string }>('/consumer/complaints', {
          method: 'POST',
          body: JSON.stringify({
            category: compCategory,
            description: cleaned,
            photoUrl: compPhoto ?? undefined,
          }),
        });
        setComplaintModal(false);
        setCompDesc('');
        setCompError(null);
        setCompPhoto(null);
        showToast(
          res.message || 'Complaint submitted! Ops team will review & issue refund if eligible.',
          'success'
        );
        loadExtras();
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to submit complaint', 'error');
    }
  }

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} tintColor="#1B6B3A" />}
    >
      {/* Active Subscriptions */}
      <Text style={styles.sectionTitle}>My Subscriptions</Text>
      {homeData.subscriptions.length === 0 ? (
        <View style={styles.card}>
          <Text style={styles.mutedText}>No active subscriptions. Visit Catalogue to start one.</Text>
        </View>
      ) : (
        homeData.subscriptions.map((sub) => {
          const stockQty = sub.product.stockQty ?? 50;
          const maxOrderQty = sub.product.maxOrderQty ?? 10;
          const maxAllowed = Math.max(0, Math.min(stockQty, maxOrderQty));
          const isOOS = stockQty <= 0;
          const atLimit = isOOS || sub.quantity >= maxAllowed;
          const editableDate = homeData.cutoffStatus.earliestEditableDate;
          const skipTargetLabel = homeData.cutoffStatus.isAfterCutoff ? editableDate : 'Tomorrow';
          const isSkippedNext = Boolean(
            sub.overrides?.some((o) => o.deliveryDate === editableDate && o.action === 'SKIP')
          );
          const isConfirmingCancel = confirmCancelId === sub.id;

          return (
            <View key={sub.id} style={styles.card}>
              <View style={styles.rowBetween}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.subTitle}>
                    {sub.product.name} ({sub.product.unit})
                  </Text>
                  <Text style={styles.mutedText}>
                    Frequency: {sub.frequency} · Max {maxAllowed}/order
                  </Text>
                  {isOOS && (
                    <Text style={styles.oosTag}>Out of stock — quantity increases paused</Text>
                  )}
                  {isSkippedNext && (
                    <View style={styles.skippedPill}>
                      <Text style={styles.skippedPillText}>Skipped for {editableDate}</Text>
                    </View>
                  )}
                </View>
                <View style={styles.stepper}>
                  <TouchableOpacity
                    style={[styles.stepBtn, sub.quantity <= 1 && styles.stepBtnDisabled]}
                    disabled={sub.quantity <= 1}
                    onPress={() => handleChangeQuantity(sub, sub.quantity - 1)}
                  >
                    <Text style={styles.stepText}>-</Text>
                  </TouchableOpacity>
                  <Text style={styles.qtyText}>{sub.quantity}</Text>
                  <TouchableOpacity
                    style={[styles.stepBtn, atLimit && styles.stepBtnDisabled]}
                    onPress={() => handleChangeQuantity(sub, sub.quantity + 1)}
                  >
                    <Text style={styles.stepText}>+</Text>
                  </TouchableOpacity>
                </View>
              </View>

              {sub.pauseStartDate && sub.pauseEndDate && (
                <View style={styles.pauseBanner}>
                  <Text style={styles.pauseBannerText}>
                    Paused: {sub.pauseStartDate} to {sub.pauseEndDate}
                  </Text>
                  <TouchableOpacity onPress={() => handleClearPause(sub.id)}>
                    <Text style={styles.resumeLink}>Resume</Text>
                  </TouchableOpacity>
                </View>
              )}

              <View style={styles.btnRow}>
                <TouchableOpacity
                  style={[styles.skipBtn, isSkippedNext && styles.unskipBtn]}
                  onPress={() =>
                    handleSkipEditableDate(sub.id, isSkippedNext ? 'UNSKIP' : 'SKIP')
                  }
                >
                  <Text style={[styles.skipText, isSkippedNext && styles.unskipText]}>
                    {isSkippedNext ? `Undo Skip (${skipTargetLabel})` : `Skip ${skipTargetLabel}`}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.outlineBtn}
                  onPress={() => {
                    setPauseError(null);
                    setPauseModalSubId(sub.id);
                  }}
                >
                  <Text style={styles.outlineText}>Vacation Pause</Text>
                </TouchableOpacity>
              </View>

              {isConfirmingCancel ? (
                <View style={styles.btnRow}>
                  <TouchableOpacity
                    style={styles.outlineBtn}
                    onPress={() => setConfirmCancelId(null)}
                  >
                    <Text style={styles.outlineText}>Keep Plan</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.confirmCancelBtn}
                    onPress={() => handleCancelSubscription(sub)}
                  >
                    <Text style={styles.confirmCancelText}>Confirm Cancel?</Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <View style={styles.btnRow}>
                  <TouchableOpacity
                    style={styles.outlineBtn}
                    onPress={() => openEditFrequencyModal(sub)}
                  >
                    <Text style={styles.outlineText}>Edit Plan</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.cancelPlanBtn, { flex: 1 }]}
                    onPress={() => setConfirmCancelId(sub.id)}
                  >
                    <Text style={styles.cancelPlanText}>Cancel Plan</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          );
        })
      )}

      {/* Upcoming One-Time Add-ons */}
      {(homeData.addons?.length ?? 0) > 0 && (
        <>
          <Text style={styles.sectionTitle}>Upcoming One-Time Add-ons</Text>
          {homeData.addons!.map((addon) => {
            const isLocked = addon.deliveryDate < homeData.cutoffStatus.earliestEditableDate;
            return (
              <View key={addon.id} style={styles.card}>
                <View style={styles.rowBetween}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.subTitle}>
                      {addon.quantity}× {addon.product.name} ({addon.product.unit})
                    </Text>
                    <Text style={styles.mutedText}>
                      Delivery: {formatShortDate(addon.deliveryDate)} ({addon.deliveryDate}) ·{' '}
                      {formatINR(addon.product.pricePaise * addon.quantity)}
                    </Text>
                  </View>
                  <TouchableOpacity
                    style={[styles.addonRemoveBtn, isLocked && styles.addonRemoveLockedBtn]}
                    disabled={isLocked}
                    onPress={() => handleRemoveAddon(addon)}
                  >
                    <Text
                      style={[
                        styles.addonRemoveText,
                        isLocked && styles.addonRemoveLockedText,
                      ]}
                    >
                      {isLocked ? 'Locked (Cutoff Passed)' : 'Remove'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            );
          })}
        </>
      )}

      {/* Delivery Calendar */}
      <Text style={styles.sectionTitle}>Delivery Calendar</Text>
      <View style={styles.calendarGrid}>
        {calendarDays.map((day) => {
          const bg =
            day.status === 'DELIVERED'
              ? '#DCFCE7'
              : day.status === 'SKIPPED'
              ? '#FEF3C7'
              : day.status === 'NOT_DELIVERED'
              ? '#FEE2E2'
              : '#E0F2FE';
          const color =
            day.status === 'DELIVERED'
              ? '#166534'
              : day.status === 'SKIPPED'
              ? '#92400E'
              : day.status === 'NOT_DELIVERED'
              ? '#991B1B'
              : '#075985';
          return (
            <View key={day.date} style={[styles.calCell, { backgroundColor: bg }]}>
              <Text style={styles.calDate}>{formatShortDate(day.date)}</Text>
              <Text style={[styles.calStatus, { color }]}>{day.status.replace('_', ' ')}</Text>
            </View>
          );
        })}
      </View>

      {/* Delivery Instructions */}
      <Text style={styles.sectionTitle}>Delivery Instructions</Text>
      <View style={styles.card}>
        <View style={styles.presetWrap}>
          {INSTRUCTION_PRESETS.map((p) => (
            <TouchableOpacity
              key={p}
              onPress={() => {
                setInstructions(p);
                setInstrError(null);
              }}
              style={styles.presetChip}
            >
              <Text style={styles.presetText}>{p}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <TextInput
          value={instructions}
          onChangeText={(v) => {
            setInstructions(v);
            setInstrError(null);
          }}
          placeholder="Add custom note for your morning rider..."
          style={styles.input}
          multiline
          maxLength={320}
        />
        <View style={styles.rowBetween}>
          <Text style={styles.mutedText}>{instructions.length}/300 chars</Text>
          {instrError && <Text style={styles.inlineError}>{instrError}</Text>}
        </View>
        <TouchableOpacity
          style={styles.saveBtn}
          onPress={handleSaveInstructions}
          disabled={savingInstr}
        >
          <Text style={styles.saveBtnText}>
            {savingInstr ? 'Saving...' : 'Save Delivery Instructions'}
          </Text>
        </TouchableOpacity>
      </View>

      {/* Support & Complaints */}
      <View style={styles.rowBetween}>
        <Text style={styles.sectionTitle}>Support &amp; Complaints</Text>
        <TouchableOpacity onPress={() => { setCompError(null); setComplaintModal(true); }}>
          <Text style={styles.raiseLink}>+ Raise Complaint</Text>
        </TouchableOpacity>
      </View>
      <View style={styles.card}>
        {complaints.length === 0 ? (
          <Text style={styles.mutedText}>No complaints raised.</Text>
        ) : (
          complaints.map((c) => (
            <View key={c.id} style={styles.complaintRow}>
              <Text style={styles.compTitle}>
                {c.category} · {c.status}
              </Text>
              <Text style={styles.mutedText}>{c.description}</Text>
              {c.adminNote && <Text style={styles.compNote}>Admin: {c.adminNote}</Text>}
            </View>
          ))
        )}
      </View>

      {/* Edit Plan Frequency Modal */}
      <Modal visible={Boolean(editFreqSub)} transparent animationType="slide">
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={[styles.modalSheet, { paddingBottom: Math.max(insets.bottom, 22) }]}>
            <Text style={styles.modalTitle}>Edit Plan: {editFreqSub?.product.name}</Text>
            <Text style={styles.mutedText}>
              Changes apply starting {homeData.cutoffStatus.earliestEditableDate}.
            </Text>
            <Text style={styles.label}>Delivery Frequency</Text>
            <View style={styles.btnRow}>
              {(['DAILY', 'ALTERNATE_DAYS', 'WEEKDAYS'] as const).map((f) => (
                <TouchableOpacity
                  key={f}
                  onPress={() => {
                    setEditFrequency(f);
                    setEditFreqError(null);
                  }}
                  style={[styles.catBtn, editFrequency === f && styles.catBtnActive]}
                >
                  <Text style={[styles.catBtnText, editFrequency === f && { color: '#fff' }]}>
                    {f === 'DAILY' ? 'DAILY' : f === 'ALTERNATE_DAYS' ? 'ALTERNATE' : 'WEEKDAYS'}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            {editFrequency === 'WEEKDAYS' && (
              <View style={styles.weekdayRow}>
                {WEEKDAY_LABELS.map((lbl, idx) => (
                  <TouchableOpacity
                    key={lbl}
                    onPress={() => toggleEditWeekday(idx)}
                    style={[styles.dayBtn, editWeekdays.includes(idx) && styles.dayBtnActive]}
                  >
                    <Text
                      style={[
                        styles.dayText,
                        editWeekdays.includes(idx) && styles.dayTextActive,
                      ]}
                    >
                      {lbl}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}
            {editFreqError && <Text style={styles.inlineError}>{editFreqError}</Text>}
            <View style={styles.btnRow}>
              <TouchableOpacity
                style={styles.outlineBtn}
                onPress={() => setEditFreqSub(null)}
              >
                <Text style={styles.outlineText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.saveBtn} onPress={handleSaveFrequency}>
                <Text style={styles.saveBtnText}>Save Plan</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Vacation Pause Modal */}
      <Modal visible={Boolean(pauseModalSubId)} transparent animationType="slide">
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={[styles.modalSheet, { paddingBottom: Math.max(insets.bottom, 22) }]}>
            <Text style={styles.modalTitle}>Schedule Vacation Pause</Text>
            <Text style={styles.mutedText}>
              Dates are YYYY-MM-DD (IST). Earliest editable: {homeData.cutoffStatus.earliestEditableDate}.
            </Text>
            <Text style={styles.label}>Pause From</Text>
            <TextInput
              value={pauseStart}
              onChangeText={(v) => {
                setPauseStart(v);
                setPauseError(null);
              }}
              style={styles.input}
            />
            <Text style={styles.label}>Pause Until (inclusive)</Text>
            <TextInput
              value={pauseEnd}
              onChangeText={(v) => {
                setPauseEnd(v);
                setPauseError(null);
              }}
              style={styles.input}
            />
            {pauseError && <Text style={styles.inlineError}>{pauseError}</Text>}
            <View style={styles.btnRow}>
              <TouchableOpacity
                style={styles.outlineBtn}
                onPress={() => setPauseModalSubId(null)}
              >
                <Text style={styles.outlineText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.saveBtn} onPress={handleSavePause}>
                <Text style={styles.saveBtnText}>Save Pause</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Complaint Modal */}
      <Modal visible={complaintModal} transparent animationType="slide">
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={[styles.modalSheet, { paddingBottom: Math.max(insets.bottom, 22) }]}>
            <ScrollView bounces={false} keyboardShouldPersistTaps="handled">
              <View style={styles.modalInnerGap}>
                <Text style={styles.modalTitle}>Raise Delivery Complaint</Text>
                <Text style={styles.label}>Issue Category</Text>
                <View style={styles.btnRow}>
                  {(['LEAKED', 'SPOILT', 'MISSED_DELIVERY'] as const).map((cat) => (
                    <TouchableOpacity
                      key={cat}
                      onPress={() => setCompCategory(cat)}
                      style={[styles.catBtn, compCategory === cat && styles.catBtnActive]}
                    >
                      <Text style={[styles.catBtnText, compCategory === cat && { color: '#fff' }]}>
                        {cat.replace('_', ' ')}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>

                <Text style={styles.label}>Description ({compDesc.trim().length}/5 min chars)</Text>
                <TextInput
                  value={compDesc}
                  onChangeText={(v) => {
                    setCompDesc(v);
                    setCompError(null);
                  }}
                  placeholder="Describe the issue (e.g. pouch leaked near seal)..."
                  style={[styles.input, styles.textArea]}
                  multiline
                  maxLength={500}
                  textAlignVertical="top"
                />
                {compError && <Text style={styles.inlineError}>{compError}</Text>}

                <Text style={styles.label}>Photo Proof (Optional)</Text>
                <TouchableOpacity style={styles.photoUploadBtn} onPress={pickComplaintPhoto}>
                  <Text style={styles.photoUploadText}>
                    {compPhoto ? '✓ Photo Attached (Tap to change)' : '📷 Attach Photo of Issue'}
                  </Text>
                </TouchableOpacity>

                {compPhoto && (
                  <View style={styles.previewWrap}>
                    <Image source={{ uri: compPhoto }} style={styles.previewImg} />
                    <TouchableOpacity onPress={() => setCompPhoto(null)}>
                      <Text style={styles.removePhotoText}>Remove Photo</Text>
                    </TouchableOpacity>
                  </View>
                )}

                <View style={styles.btnRow}>
                  <TouchableOpacity
                    style={styles.outlineBtn}
                    onPress={() => setComplaintModal(false)}
                  >
                    <Text style={styles.outlineText}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.saveBtn} onPress={submitComplaint}>
                    <Text style={styles.saveBtnText}>Submit Complaint</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, gap: 12, paddingBottom: 36 },
  sectionTitle: { fontSize: 16, fontWeight: '800', color: '#0F172A', marginTop: 4 },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 15,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 10,
  },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  subTitle: { fontSize: 15, fontWeight: '800', color: '#0F172A' },
  mutedText: { fontSize: 12, color: '#64748B' },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  stepBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepText: { fontSize: 16, fontWeight: '800' },
  qtyText: { fontSize: 15, fontWeight: '800' },
  pauseBanner: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    backgroundColor: '#FEF3C7',
    padding: 8,
    borderRadius: 8,
  },
  pauseBannerText: { fontSize: 12, color: '#92400E', fontWeight: '700' },
  resumeLink: { fontSize: 12, color: '#1B6B3A', fontWeight: '800' },
  btnRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
  skipBtn: {
    flex: 1,
    backgroundColor: '#FEF3C7',
    borderRadius: 10,
    paddingVertical: 9,
    alignItems: 'center',
  },
  skipText: { color: '#92400E', fontWeight: '800', fontSize: 12 },
  outlineBtn: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingVertical: 9,
    alignItems: 'center',
  },
  outlineText: { color: '#334155', fontWeight: '700', fontSize: 12 },
  calendarGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  calCell: { width: '31%', borderRadius: 10, padding: 8 },
  calDate: { fontSize: 11, fontWeight: '800', color: '#0F172A' },
  calStatus: { fontSize: 10, fontWeight: '700', marginTop: 2 },
  presetWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  presetChip: {
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 99,
  },
  presetText: { fontSize: 11, fontWeight: '600', color: '#334155' },
  input: {
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    padding: 10,
    fontSize: 13,
    backgroundColor: '#F8FAFC',
  },
  saveBtn: {
    flex: 1,
    backgroundColor: '#1B6B3A',
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: 'center',
  },
  saveBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 13 },
  raiseLink: { fontSize: 13, fontWeight: '800', color: '#1B6B3A' },
  complaintRow: { borderBottomWidth: 1, borderBottomColor: '#F1F5F9', paddingBottom: 8 },
  compTitle: { fontSize: 13, fontWeight: '800', color: '#0F172A' },
  compNote: { fontSize: 12, color: '#1B6B3A', fontWeight: '600', marginTop: 2 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  modalSheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    maxHeight: '88%',
    gap: 10,
  },
  modalInnerGap: { gap: 10 },
  modalTitle: { fontSize: 18, fontWeight: '800', color: '#0F172A' },
  label: { fontSize: 12, fontWeight: '700', color: '#475569' },
  textArea: { minHeight: 78 },
  photoUploadBtn: {
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: '#1B6B3A',
    backgroundColor: '#F0FDF4',
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 14,
    alignItems: 'center',
  },
  photoUploadText: { fontSize: 13, fontWeight: '700', color: '#1B6B3A' },
  previewWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#F8FAFC',
    borderRadius: 10,
    padding: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  previewImg: { width: 56, height: 56, borderRadius: 8 },
  removePhotoText: { fontSize: 12, fontWeight: '700', color: '#DC2626', paddingHorizontal: 8 },
  catBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    alignItems: 'center',
  },
  catBtnActive: { backgroundColor: '#1B6B3A', borderColor: '#1B6B3A' },
  catBtnText: { fontSize: 10, fontWeight: '800', color: '#334155' },
  stepBtnDisabled: { opacity: 0.4 },
  oosTag: { fontSize: 11, fontWeight: '800', color: '#DC2626', marginTop: 2 },
  skippedPill: {
    alignSelf: 'flex-start',
    backgroundColor: '#FEF3C7',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 2,
    marginTop: 4,
  },
  skippedPillText: { fontSize: 11, fontWeight: '800', color: '#92400E' },
  unskipBtn: { backgroundColor: '#DCFCE7' },
  unskipText: { color: '#166534' },
  cancelPlanBtn: {
    borderWidth: 1,
    borderColor: '#FECACA',
    backgroundColor: '#FEF2F2',
    borderRadius: 10,
    paddingVertical: 8,
    alignItems: 'center',
  },
  cancelPlanText: { color: '#B91C1C', fontWeight: '700', fontSize: 12 },
  confirmCancelBtn: {
    flex: 1,
    backgroundColor: '#DC2626',
    borderRadius: 10,
    paddingVertical: 9,
    alignItems: 'center',
  },
  confirmCancelText: { color: '#FFFFFF', fontWeight: '800', fontSize: 12 },
  addonRemoveBtn: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  addonRemoveLockedBtn: {
    backgroundColor: '#F1F5F9',
    borderColor: '#CBD5E1',
  },
  addonRemoveText: { fontSize: 12, fontWeight: '800', color: '#B91C1C' },
  addonRemoveLockedText: { color: '#64748B' },
  weekdayRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 },
  dayBtn: {
    paddingHorizontal: 8,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  dayBtnActive: { backgroundColor: '#1B6B3A', borderColor: '#1B6B3A' },
  dayText: { fontSize: 11, fontWeight: '700', color: '#475569' },
  dayTextActive: { color: '#FFFFFF' },
  inlineError: { fontSize: 12, fontWeight: '700', color: '#DC2626' },
});
