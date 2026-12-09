import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLoading } from '../../components/LoadingOverlay';
import { useToast } from '../../components/Toast';
import { apiRequest } from '../../services/api';
import { formatINR } from '../../services/format';
import type { HomeData } from './ConsumerHomeScreen';

export interface Product {
  id: string;
  name: string;
  unit: string;
  pricePaise: number;
  category: string;
  description: string | null;
  usesGlassBottle: boolean;
  stockQty: number;
  maxOrderQty: number;
}

function getMaxOrderable(p: Pick<Product, 'stockQty' | 'maxOrderQty'>): number {
  return Math.max(0, Math.min(p.stockQty, p.maxOrderQty));
}

function isValidYmdDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

interface Props {
  earliestEditableDate: string;
  isAfterCutoff: boolean;
  cutoffTime: string;
  hasMilk1Offer: boolean;
  subscriptions: HomeData['subscriptions'];
  onManageSchedule: () => void;
  onActionCompleted: () => void;
}

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function CatalogueScreen({
  earliestEditableDate,
  isAfterCutoff,
  cutoffTime,
  hasMilk1Offer,
  subscriptions,
  onManageSchedule,
  onActionCompleted,
}: Props) {
  const insets = useSafeAreaInsets();
  const { showToast } = useToast();
  const { withLoading } = useLoading();
  const [products, setProducts] = useState<Product[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [qty, setQty] = useState(1);
  const [frequency, setFrequency] = useState<'DAILY' | 'ALTERNATE_DAYS' | 'WEEKDAYS'>('DAILY');
  const [weekdays, setWeekdays] = useState<number[]>([1, 3, 5]);
  const [startDate, setStartDate] = useState(earliestEditableDate);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const loadProducts = useCallback(
    async (silent = false) => {
      if (!silent) setLoadingProducts(true);
      try {
        const res = await apiRequest<{ products: Product[] }>('/products');
        setProducts(res.products);
      } catch (err) {
        if (!silent) {
          showToast(err instanceof Error ? err.message : 'Failed to load catalogue', 'error');
        }
      } finally {
        if (!silent) setLoadingProducts(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    loadProducts(false);
    const timer = setInterval(() => loadProducts(true), 10000);
    return () => clearInterval(timer);
  }, [loadProducts]);

  async function onPullRefresh() {
    setRefreshing(true);
    await loadProducts(true);
    setRefreshing(false);
  }

  const categories = ['ALL', ...Array.from(new Set(products.map((p) => p.category)))];
  const visible =
    categoryFilter === 'ALL' ? products : products.filter((p) => p.category === categoryFilter);

  const subByProductId = useMemo(() => {
    const map = new Map<string, HomeData['subscriptions'][number]>();
    for (const s of subscriptions) {
      if (s.status !== 'CANCELLED') {
        map.set(s.product.id, s);
      }
    }
    return map;
  }, [subscriptions]);

  async function handleSubscribe() {
    if (!selectedProduct) return;
    setFormError(null);

    if (selectedProduct.stockQty <= 0) {
      setFormError(`${selectedProduct.name} is currently out of stock.`);
      return;
    }

    const maxAllowed = getMaxOrderable(selectedProduct);
    if (qty < 1 || qty > maxAllowed) {
      setFormError(
        selectedProduct.stockQty <= selectedProduct.maxOrderQty
          ? `Only ${selectedProduct.stockQty} unit(s) available in stock.`
          : `Maximum ${selectedProduct.maxOrderQty} unit(s) allowed per order.`
      );
      return;
    }

    if (frequency === 'WEEKDAYS' && weekdays.length === 0) {
      setFormError('Please select at least one delivery weekday.');
      return;
    }

    const chosenStartDate = startDate.trim() || earliestEditableDate;
    if (!isValidYmdDate(chosenStartDate)) {
      setFormError('Please enter a valid start date in YYYY-MM-DD format.');
      return;
    }
    if (chosenStartDate < earliestEditableDate) {
      setFormError(`Start date cannot be earlier than ${earliestEditableDate}.`);
      return;
    }

    setSaving(true);
    try {
      await withLoading('Creating subscription...', async () => {
        const res = await apiRequest<{ message?: string }>('/consumer/subscriptions', {
          method: 'POST',
          body: JSON.stringify({
            productId: selectedProduct.id,
            quantity: qty,
            frequency,
            weekdays: frequency === 'WEEKDAYS' ? weekdays : undefined,
            startDate: chosenStartDate,
          }),
        });
        setSelectedProduct(null);
        showToast(
          res.message || `Subscribed to ${selectedProduct.name} starting ${chosenStartDate}!`,
          'success'
        );
        onActionCompleted();
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create subscription';
      setFormError(msg);
      showToast(msg, 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleOneTimeAddon(product: Product) {
    if (product.stockQty <= 0) {
      showToast(`${product.name} is out of stock and cannot be booked.`, 'error');
      return;
    }
    try {
      await withLoading(`Adding ${product.name}...`, async () => {
        await apiRequest('/consumer/addons', {
          method: 'POST',
          body: JSON.stringify({
            productId: product.id,
            quantity: 1,
            deliveryDate: earliestEditableDate,
          }),
        });
        showToast(`1× ${product.name} added for ${earliestEditableDate}.`, 'success');
        onActionCompleted();
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to add item', 'error');
    }
  }

  function toggleWeekday(dayIdx: number) {
    setWeekdays((prev) =>
      prev.includes(dayIdx) ? prev.filter((d) => d !== dayIdx) : [...prev, dayIdx].sort()
    );
  }

  return (
    <View style={styles.flex}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.catBar}>
        {categories.map((c) => (
          <TouchableOpacity
            key={c}
            onPress={() => setCategoryFilter(c)}
            style={[styles.catChip, categoryFilter === c && styles.catChipActive]}
          >
            <Text style={[styles.catChipText, categoryFilter === c && styles.catChipTextActive]}>
              {c}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      <ScrollView
        contentContainerStyle={styles.list}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} tintColor="#1B6B3A" />}
      >
        {loadingProducts ? (
          <View style={styles.loaderBox}>
            <ActivityIndicator size="large" color="#1B6B3A" />
            <Text style={styles.loaderText}>Loading fresh dairy catalogue...</Text>
          </View>
        ) : (
          visible.map((p) => {
            const isOOS = p.stockQty <= 0;
            const isLow = p.stockQty > 0 && p.stockQty <= 5;
            const activeSub = subByProductId.get(p.id);
            return (
              <View key={p.id} style={[styles.card, isOOS && styles.cardOOS]}>
                <View style={styles.rowBetween}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.prodName}>{p.name}</Text>
                    <Text style={styles.prodUnit}>
                      {p.unit} {p.usesGlassBottle ? '· 🍾 Glass Bottle' : ''}
                    </Text>
                    <View
                      style={[
                        styles.stockPill,
                        isOOS ? styles.stockPillOOS : isLow ? styles.stockPillLow : styles.stockPillOk,
                      ]}
                    >
                      <Text
                        style={[
                          styles.stockText,
                          isOOS ? styles.stockTextOOS : isLow ? styles.stockTextLow : styles.stockTextOk,
                        ]}
                      >
                        {isOOS
                          ? 'OUT OF STOCK · Booking Disabled'
                          : isLow
                          ? `Low Stock: Only ${p.stockQty} left · Max ${getMaxOrderable(p)}/order`
                          : `In Stock (${p.stockQty}) · Max ${getMaxOrderable(p)}/order`}
                      </Text>
                    </View>
                    {activeSub && (
                      <View style={styles.subscribedPill}>
                        <Text style={styles.subscribedText}>
                          ✓ Subscribed · {activeSub.quantity}× {activeSub.frequency.toLowerCase().replace('_', ' ')}
                        </Text>
                      </View>
                    )}
                    {p.description && <Text style={styles.prodDesc}>{p.description}</Text>}
                  </View>
                  <Text style={styles.prodPrice}>{formatINR(p.pricePaise)}</Text>
                </View>

                {hasMilk1Offer && p.category === 'MILK' && !isOOS && (
                  <View style={styles.promoPill}>
                    <Text style={styles.promoText}>✨ New Subscriber Offer: First 7 days at ₹1/pack!</Text>
                  </View>
                )}

                <View style={styles.btnRow}>
                  {activeSub ? (
                    <TouchableOpacity
                      style={styles.managePlanBtn}
                      onPress={onManageSchedule}
                    >
                      <Text style={styles.managePlanBtnText}>Manage Plan →</Text>
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity
                      style={[styles.subBtn, isOOS && styles.disabledBtn]}
                      disabled={isOOS}
                      onPress={() => {
                        setSelectedProduct(p);
                        setQty(1);
                        setFrequency('DAILY');
                        setStartDate(earliestEditableDate);
                        setFormError(null);
                      }}
                    >
                      <Text style={[styles.subBtnText, isOOS && styles.disabledBtnText]}>
                        {isOOS ? 'Out of Stock' : 'Subscribe'}
                      </Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    style={[styles.addonBtn, isOOS && styles.disabledBtn]}
                    disabled={isOOS}
                    onPress={() => handleOneTimeAddon(p)}
                  >
                    <Text style={[styles.addonBtnText, isOOS && styles.disabledBtnText]}>
                      {isOOS
                        ? 'Unavailable'
                        : `+1 Add-on (${isAfterCutoff ? 'Day After' : 'Tomorrow'})`}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            );
          })
        )}
      </ScrollView>

      {/* Subscribe Modal */}
      <Modal visible={Boolean(selectedProduct)} transparent animationType="slide">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalSheet, { paddingBottom: Math.max(insets.bottom, 24) }]}>
            <Text style={styles.modalTitle}>Subscribe: {selectedProduct?.name}</Text>
            <Text style={styles.modalSub}>
              {selectedProduct?.unit} · {selectedProduct ? formatINR(selectedProduct.pricePaise) : ''} per pack
            </Text>

            <Text style={styles.label}>Quantity per delivery</Text>
            <View style={styles.stepper}>
              <TouchableOpacity
                style={[styles.stepBtn, qty <= 1 && styles.stepBtnDisabled]}
                disabled={qty <= 1}
                onPress={() => {
                  setFormError(null);
                  setQty((q) => Math.max(1, q - 1));
                }}
              >
                <Text style={styles.stepText}>-</Text>
              </TouchableOpacity>
              <Text style={styles.qtyVal}>{qty}</Text>
              <TouchableOpacity
                style={[
                  styles.stepBtn,
                  selectedProduct && qty >= getMaxOrderable(selectedProduct) && styles.stepBtnDisabled,
                ]}
                onPress={() => {
                  if (!selectedProduct) return;
                  const maxAllowed = getMaxOrderable(selectedProduct);
                  if (qty >= maxAllowed) {
                    const msg =
                      selectedProduct.stockQty <= selectedProduct.maxOrderQty
                        ? `Only ${selectedProduct.stockQty} unit(s) available in stock.`
                        : `Maximum ${selectedProduct.maxOrderQty} unit(s) allowed per order.`;
                    setFormError(msg);
                    showToast(msg, 'error');
                    return;
                  }
                  setFormError(null);
                  setQty((q) => q + 1);
                }}
              >
                <Text style={styles.stepText}>+</Text>
              </TouchableOpacity>
              {selectedProduct && (
                <Text style={styles.qtyCapHint}>
                  Max {getMaxOrderable(selectedProduct)} · {formatINR(selectedProduct.pricePaise * qty)}/delivery
                </Text>
              )}
            </View>

            <Text style={styles.label}>Delivery Frequency</Text>
            <View style={styles.freqRow}>
              {(['DAILY', 'ALTERNATE_DAYS', 'WEEKDAYS'] as const).map((f) => (
                <TouchableOpacity
                  key={f}
                  onPress={() => setFrequency(f)}
                  style={[styles.freqChip, frequency === f && styles.freqChipActive]}
                >
                  <Text style={[styles.freqText, frequency === f && styles.freqTextActive]}>
                    {f === 'DAILY' ? 'Daily' : f === 'ALTERNATE_DAYS' ? 'Alternate' : 'Weekdays'}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            {frequency === 'WEEKDAYS' && (
              <View style={styles.weekdayRow}>
                {WEEKDAY_LABELS.map((lbl, idx) => (
                  <TouchableOpacity
                    key={lbl}
                    onPress={() => toggleWeekday(idx)}
                    style={[styles.dayBtn, weekdays.includes(idx) && styles.dayBtnActive]}
                  >
                    <Text
                      style={[
                        styles.dayText,
                        weekdays.includes(idx) && styles.dayTextActive,
                      ]}
                    >
                      {lbl}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}

            <Text style={styles.label}>Start Date (YYYY-MM-DD IST)</Text>
            <TextInput
              value={startDate}
              onChangeText={(v) => {
                setStartDate(v);
                setFormError(null);
              }}
              placeholder={earliestEditableDate}
              style={styles.dateInput}
            />
            {formError && <Text style={styles.inlineError}>{formError}</Text>}
            <View style={styles.startInfo}>
              <Text style={styles.startInfoText}>
                Earliest editable: <Text style={{ fontWeight: '800' }}>{earliestEditableDate}</Text>
                {isAfterCutoff
                  ? ` (after ${cutoffTime} IST cutoff, tomorrow is locked)`
                  : ''}
              </Text>
            </View>

            <View style={styles.btnRow}>
              <TouchableOpacity
                style={styles.cancelBtn}
                onPress={() => setSelectedProduct(null)}
              >
                <Text style={styles.cancelBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.subBtn}
                onPress={handleSubscribe}
                disabled={saving}
              >
                <Text style={styles.subBtnText}>{saving ? 'Saving...' : 'Confirm Plan'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  catBar: { maxHeight: 50, paddingHorizontal: 14, paddingVertical: 8 },
  catChip: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 99,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginRight: 8,
  },
  catChipActive: { backgroundColor: '#1B6B3A', borderColor: '#1B6B3A' },
  catChipText: { fontSize: 12, fontWeight: '700', color: '#475569' },
  catChipTextActive: { color: '#FFFFFF' },
  list: { padding: 16, gap: 12, paddingBottom: 32 },
  loaderBox: { paddingVertical: 48, alignItems: 'center', gap: 10 },
  loaderText: { fontSize: 13, color: '#64748B', fontWeight: '600' },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  cardOOS: { backgroundColor: '#F8FAFC', borderColor: '#FECACA', opacity: 0.9 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 },
  prodName: { fontSize: 16, fontWeight: '800', color: '#0F172A' },
  prodUnit: { fontSize: 12, color: '#64748B', marginTop: 2 },
  stockPill: { alignSelf: 'flex-start', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3, marginTop: 6 },
  stockPillOk: { backgroundColor: '#DCFCE7' },
  stockPillLow: { backgroundColor: '#FEF3C7' },
  stockPillOOS: { backgroundColor: '#FEE2E2' },
  stockText: { fontSize: 11, fontWeight: '800' },
  stockTextOk: { color: '#166534' },
  stockTextLow: { color: '#92400E' },
  stockTextOOS: { color: '#B91C1C' },
  subscribedPill: {
    alignSelf: 'flex-start',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    marginTop: 5,
    backgroundColor: '#E0F2FE',
  },
  subscribedText: { fontSize: 11, fontWeight: '800', color: '#0369A1' },
  prodDesc: { fontSize: 12, color: '#475569', marginTop: 4 },
  prodPrice: { fontSize: 18, fontWeight: '800', color: '#1B6B3A' },
  promoPill: {
    backgroundColor: '#FEF3C7',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
    marginTop: 8,
  },
  promoText: { fontSize: 11, fontWeight: '700', color: '#92400E' },
  btnRow: { flexDirection: 'row', gap: 10, marginTop: 12 },
  subBtn: {
    flex: 1,
    backgroundColor: '#1B6B3A',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  subBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 13 },
  managePlanBtn: {
    flex: 1,
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#93C5FD',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  managePlanBtnText: { color: '#1D4ED8', fontWeight: '800', fontSize: 13 },
  addonBtn: {
    flex: 1,
    backgroundColor: '#E7F5EC',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  addonBtnText: { color: '#1B6B3A', fontWeight: '700', fontSize: 12 },
  disabledBtn: { backgroundColor: '#E2E8F0' },
  disabledBtnText: { color: '#64748B' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    paddingBottom: 32,
  },
  modalTitle: { fontSize: 18, fontWeight: '800', color: '#0F172A' },
  modalSub: { fontSize: 13, color: '#64748B', marginBottom: 14 },
  label: { fontSize: 12, fontWeight: '700', color: '#475569', marginTop: 10, marginBottom: 6 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  stepBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBtnDisabled: { opacity: 0.45 },
  stepText: { fontSize: 20, fontWeight: '800', color: '#0F172A' },
  qtyVal: { fontSize: 18, fontWeight: '800', color: '#0F172A' },
  qtyCapHint: { fontSize: 12, fontWeight: '700', color: '#475569', flex: 1 },
  inlineError: { fontSize: 12, fontWeight: '700', color: '#DC2626', marginTop: 6 },
  freqRow: { flexDirection: 'row', gap: 8 },
  freqChip: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    alignItems: 'center',
  },
  freqChipActive: { backgroundColor: '#1B6B3A', borderColor: '#1B6B3A' },
  freqText: { fontSize: 12, fontWeight: '700', color: '#475569' },
  freqTextActive: { color: '#FFFFFF' },
  weekdayRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 10 },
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
  startInfo: {
    backgroundColor: '#F8FAFC',
    borderRadius: 10,
    padding: 10,
    marginTop: 8,
  },
  dateInput: {
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
    backgroundColor: '#F8FAFC',
    color: '#0F172A',
  },
  startInfoText: { fontSize: 12, color: '#334155' },
  cancelBtn: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  cancelBtnText: { color: '#475569', fontWeight: '700', fontSize: 13 },
});
