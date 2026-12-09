import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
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
import { WebView } from 'react-native-webview';
import { useLoading } from '../../components/LoadingOverlay';
import { useToast } from '../../components/Toast';
import { apiRequest } from '../../services/api';
import { formatINR } from '../../services/format';

interface WalletPayload {
  wallet: {
    balancePaise: number;
    dailySpendPaise: number;
    daysRemaining: number | null;
    lowBalanceWarning: boolean;
    warningMessage: string | null;
    transactions: Array<{
      id: string;
      type: string;
      amountPaise: number;
      balanceAfterPaise: number;
      description: string;
      createdAt: string;
    }>;
  };
  offers: Array<{
    id: string;
    code: string;
    title: string;
    description: string;
    type: string;
    valuePaise: number;
    minAmountPaise: number;
    isEligible: boolean;
  }>;
}

interface CheckoutOrder {
  orderId: string;
  razorpayServerOrderId?: string | null;
  amountPaise: number;
  keyId: string;
  checkoutMode?: 'ORDER' | 'DIRECT_RAZORPAY' | 'MOCK';
  mockMode: boolean;
  fallbackNotice?: string | null;
  prefill?: { name: string; email: string; contact: string };
  bonusPaise: number;
  totalWalletCreditPaise: number;
  appliedOffer: { code: string; title: string; bonusPaise: number } | null;
}

interface Props {
  userPhone: string;
  userName: string;
  onBalanceChanged: () => void;
}

export function WalletScreen({ userPhone, userName, onBalanceChanged }: Props) {
  const insets = useSafeAreaInsets();
  const { showToast } = useToast();
  const { withLoading } = useLoading();
  const [data, setData] = useState<WalletPayload | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [amountRupees, setAmountRupees] = useState('2000');
  const [selectedOfferCode, setSelectedOfferCode] = useState<string>('BONUS100');
  const [payerName, setPayerName] = useState(userName);
  const [payerEmail, setPayerEmail] = useState('customer@worlidairy.in');
  const [payerPhone, setPayerPhone] = useState(userPhone);
  const [checkoutOrder, setCheckoutOrder] = useState<CheckoutOrder | null>(null);
  const [payMethod, setPayMethod] = useState<'UPI' | 'CARD'>('UPI');
  const [upiId, setUpiId] = useState('success@razorpay');
  const [upiError, setUpiError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [statementSummary, setStatementSummary] = useState<{
    month: string;
    summary: {
      deliveredCount: number;
      skippedCount: number;
      totalSpentPaise: number;
      totalDiscountPaise: number;
      totalRechargedPaise: number;
      totalBonusPaise: number;
    };
  } | null>(null);

  async function load(silent = false) {
    try {
      const [wRes, stRes] = await Promise.all([
        apiRequest<WalletPayload>('/wallet'),
        apiRequest<typeof statementSummary>('/consumer/statement'),
      ]);
      setData(wRes);
      setStatementSummary(stRes);
    } catch (err) {
      if (!silent) {
        showToast(err instanceof Error ? err.message : 'Unable to load wallet', 'error');
      }
    } finally {
      setInitialLoading(false);
    }
  }

  useEffect(() => {
    load(false);
    const timer = setInterval(() => load(true), 8000);
    return () => clearInterval(timer);
  }, []);

  async function onPullRefresh() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }

  const rawAmount = Number(amountRupees.trim());
  const amountPaise = Number.isFinite(rawAmount) ? Math.round(rawAmount * 100) : 0;
  const amountValidationError = (() => {
    const trimmed = amountRupees.trim();
    if (!trimmed) return 'Please enter a recharge amount.';
    if (!/^\d+(\.\d{1,2})?$/.test(trimmed) || !Number.isFinite(rawAmount)) {
      return 'Enter a valid numeric amount in ₹.';
    }
    if (rawAmount < 10) return 'Minimum recharge amount is ₹10.';
    if (rawAmount > 50000) return 'Maximum single recharge limit is ₹50,000.';
    return null;
  })();

  const billingValidationError = (() => {
    if (payerName.trim().length < 2) return 'Enter full name (at least 2 characters).';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payerEmail.trim())) {
      return 'Enter a valid email address for Razorpay receipt.';
    }
    const cleanPhone = payerPhone.replace(/\D/g, '');
    if (cleanPhone.length < 10 || cleanPhone.length > 15) {
      return 'Enter a valid 10-digit mobile number.';
    }
    return null;
  })();
  const eligibleRechargeOffers =
    data?.offers.filter(
      (o) =>
        (o.type === 'RECHARGE_BONUS' || o.type === 'PREPAID_FREE_DAYS') && o.isEligible
    ) ?? [];
  const previewOffer = eligibleRechargeOffers.find(
    (o) =>
      (selectedOfferCode ? o.code === selectedOfferCode : true) &&
      amountPaise >= o.minAmountPaise
  );

  async function openWebRazorpayCheckout(order: CheckoutOrder) {
    const win = window as unknown as {
      Razorpay?: new (opts: Record<string, unknown>) => {
        open: () => void;
        on?: (
          event: string,
          cb: (resp: { error?: { description?: string } }) => void
        ) => void;
      };
    };

    const launch = () => {
      if (!win.Razorpay) {
        showToast('Unable to initialize Razorpay Checkout. Please check your connection.', 'error');
        return;
      }
      const checkoutOptions: Record<string, unknown> = {
        key: order.keyId,
        amount: order.amountPaise,
        currency: 'INR',
        name: 'Worli Dairy',
        description: 'Prepaid Wallet Recharge',
        prefill: {
          name: order.prefill?.name || payerName.trim(),
          contact: order.prefill?.contact || payerPhone.replace(/\D/g, ''),
          email: order.prefill?.email || payerEmail.trim(),
        },
        theme: { color: '#1B6B3A' },
        handler: (response: {
          razorpay_order_id?: string;
          razorpay_payment_id: string;
          razorpay_signature?: string;
        }) => {
          verifyPayment(
            response.razorpay_order_id || order.orderId,
            response.razorpay_payment_id,
            response.razorpay_signature || ''
          );
        },
        modal: {
          ondismiss: () => showToast('Payment cancelled by user.', 'info'),
        },
      };
      if (order.razorpayServerOrderId) {
        checkoutOptions.order_id = order.razorpayServerOrderId;
      }
      const rzp = new win.Razorpay(checkoutOptions);
      rzp.on?.('payment.failed', (resp) => {
        showToast(
          resp?.error?.description || 'Payment failed. Wallet was not charged.',
          'error'
        );
      });
      rzp.open();
    };

    if (win.Razorpay) {
      launch();
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = launch;
    script.onerror = () =>
      showToast('Unable to reach Razorpay Checkout. Please check your internet connection.', 'error');
    document.body.appendChild(script);
  }

  async function startRecharge() {
    if (amountValidationError) {
      showToast(amountValidationError, 'error');
      return;
    }
    if (billingValidationError) {
      showToast(billingValidationError, 'error');
      return;
    }
    setCreating(true);
    try {
      await withLoading('Creating Razorpay order...', async () => {
        const order = await apiRequest<CheckoutOrder>('/wallet/razorpay/create-order', {
          method: 'POST',
          body: JSON.stringify({
            amountPaise,
            offerCode: previewOffer?.code,
            payerName: payerName.trim(),
            payerEmail: payerEmail.trim(),
            payerPhone: payerPhone.replace(/\D/g, ''),
          }),
        });
        if (Platform.OS === 'web' && !order.mockMode) {
          await openWebRazorpayCheckout(order);
        } else {
          setCheckoutOrder(order);
        }
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to start Razorpay', 'error');
    } finally {
      setCreating(false);
    }
  }

  async function verifyPayment(orderId: string, paymentId: string, signature: string) {
    try {
      await withLoading('Verifying payment & updating wallet...', async () => {
        const res = await apiRequest<{ walletBalancePaise: number; message?: string }>(
          '/wallet/razorpay/verify',
          {
            method: 'POST',
            body: JSON.stringify({
              razorpayOrderId: orderId,
              razorpayPaymentId: paymentId,
              razorpaySignature: signature,
            }),
          }
        );
        setCheckoutOrder(null);
        showToast(
          res.message || `Wallet recharged! New balance: ${formatINR(res.walletBalancePaise)}`,
          'success'
        );
        await load(true);
        onBalanceChanged();
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Payment verification failed', 'error');
    }
  }

  const razorpayHtml = checkoutOrder
    ? `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"/></head>
      <body style="font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;background:#FBFBF7;">
        <p>Opening Razorpay Test Checkout...</p>
        <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
        <script>
          var options = {
            key: "${checkoutOrder.keyId}",
            amount: "${checkoutOrder.amountPaise}",
            currency: "INR",
            name: "Worli Dairy",
            description: "Prepaid Wallet Recharge",
            ${checkoutOrder.razorpayServerOrderId ? `order_id: "${checkoutOrder.razorpayServerOrderId}",` : ''}
            prefill: ${JSON.stringify({
              name: checkoutOrder.prefill?.name || payerName.trim(),
              contact: checkoutOrder.prefill?.contact || payerPhone.replace(/\D/g, ''),
              email: checkoutOrder.prefill?.email || payerEmail.trim(),
            })},
            theme: { color: "#1B6B3A" },
            handler: function (response) {
              window.ReactNativeWebView.postMessage(JSON.stringify({ type: "SUCCESS", data: response }));
            },
            modal: {
              ondismiss: function () {
                window.ReactNativeWebView.postMessage(JSON.stringify({ type: "DISMISS" }));
              }
            }
          };
          var rzp = new Razorpay(options);
          rzp.on('payment.failed', function (resp) {
            window.ReactNativeWebView.postMessage(JSON.stringify({
              type: "FAILED",
              message: (resp && resp.error && resp.error.description) || "Payment failed. Wallet was not charged."
            }));
          });
          rzp.open();
        </script>
      </body></html>`
    : '';

  if (initialLoading && !data) {
    return (
      <View style={styles.loaderBox}>
        <ActivityIndicator size="large" color="#1B6B3A" />
        <Text style={styles.loaderText}>Loading wallet &amp; ledger...</Text>
      </View>
    );
  }

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} tintColor="#1B6B3A" />}
    >
      {/* Balance Card */}
      <View style={styles.balanceCard}>
        <Text style={styles.balanceLabel}>PREPAID WALLET BALANCE</Text>
        <Text style={styles.balanceValue}>
          {data ? formatINR(data.wallet.balancePaise) : '...'}
        </Text>
        {data?.wallet.daysRemaining !== null && data?.wallet.daysRemaining !== undefined && (
          <Text style={styles.daysText}>
            Covers ~{data.wallet.daysRemaining} day(s) of your active subscription
          </Text>
        )}
      </View>

      {data?.wallet.lowBalanceWarning && (
        <View style={styles.warnBox}>
          <Text style={styles.warnText}>⚠ {data.wallet.warningMessage}</Text>
        </View>
      )}

      {/* Recharge Box */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Recharge Wallet (Razorpay Test Mode)</Text>
        <View style={styles.presetRow}>
          {[500, 1000, 1800, 2000].map((amt) => (
            <TouchableOpacity
              key={amt}
              onPress={() => setAmountRupees(String(amt))}
              style={[
                styles.amtChip,
                Number(amountRupees) === amt && styles.amtChipActive,
              ]}
            >
              <Text
                style={[
                  styles.amtChipText,
                  Number(amountRupees) === amt && styles.amtChipTextActive,
                ]}
              >
                ₹{amt}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        <TextInput
          value={amountRupees}
          onChangeText={setAmountRupees}
          keyboardType="numeric"
          placeholder="Enter amount in ₹ (10 - 50,000)"
          style={styles.input}
        />
        {amountValidationError && (
          <Text style={{ color: '#DC2626', fontSize: 12, fontWeight: '700' }}>
            {amountValidationError}
          </Text>
        )}

        <Text style={styles.offerHeading}>Billing Details (sent to Razorpay Checkout)</Text>
        <TextInput
          value={payerName}
          onChangeText={setPayerName}
          placeholder="Full Name"
          style={styles.input}
        />
        <TextInput
          value={payerEmail}
          onChangeText={setPayerEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          placeholder="Email for receipt"
          style={styles.input}
        />
        <TextInput
          value={payerPhone}
          onChangeText={setPayerPhone}
          keyboardType="phone-pad"
          maxLength={12}
          placeholder="10-digit mobile number"
          style={styles.input}
        />
        {billingValidationError && (
          <Text style={{ color: '#DC2626', fontSize: 12, fontWeight: '700' }}>
            {billingValidationError}
          </Text>
        )}

        {eligibleRechargeOffers.length > 0 && (
          <View style={styles.offerSelectBox}>
            <Text style={styles.offerHeading}>Select Recharge Offer:</Text>
            {eligibleRechargeOffers.map((o) => (
              <TouchableOpacity
                key={o.id}
                onPress={() => {
                  setSelectedOfferCode(o.code);
                  if (amountPaise < o.minAmountPaise) {
                    setAmountRupees(String(o.minAmountPaise / 100));
                  }
                }}
                style={[
                  styles.offerChoice,
                  selectedOfferCode === o.code && styles.offerChoiceActive,
                ]}
              >
                <Text style={styles.offerCode}>
                  {o.code} — {o.title}
                </Text>
                <Text style={styles.offerSub}>{o.description}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}

        {previewOffer && (
          <View style={styles.savingPreview}>
            <Text style={styles.savingText}>
              🎉 Offer Applied ({previewOffer.code}): You pay {formatINR(amountPaise)} + get{' '}
              {formatINR(previewOffer.valuePaise)} bonus ={' '}
              <Text style={{ fontWeight: '900' }}>
                {formatINR(amountPaise + previewOffer.valuePaise)} credited!
              </Text>
            </Text>
          </View>
        )}

        <TouchableOpacity
          style={styles.payBtn}
          onPress={startRecharge}
          disabled={creating}
        >
          <Text style={styles.payBtnText}>
            {creating ? 'Creating Order...' : `Pay ${formatINR(amountPaise)} via Razorpay`}
          </Text>
        </TouchableOpacity>
      </View>

      {/* Monthly Statement */}
      {statementSummary && (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Monthly Statement ({statementSummary.month})</Text>
          <View style={styles.stmtGrid}>
            <View style={styles.stmtCell}>
              <Text style={styles.stmtLabel}>Delivered</Text>
              <Text style={styles.stmtVal}>{statementSummary.summary.deliveredCount}</Text>
            </View>
            <View style={styles.stmtCell}>
              <Text style={styles.stmtLabel}>Spent</Text>
              <Text style={styles.stmtVal}>
                {formatINR(statementSummary.summary.totalSpentPaise)}
              </Text>
            </View>
            <View style={styles.stmtCell}>
              <Text style={styles.stmtLabel}>Savings &amp; Bonus</Text>
              <Text style={[styles.stmtVal, { color: '#1B6B3A' }]}>
                {formatINR(
                  statementSummary.summary.totalDiscountPaise +
                    statementSummary.summary.totalBonusPaise
                )}
              </Text>
            </View>
          </View>
        </View>
      )}

      {/* Ledger */}
      <Text style={styles.sectionTitle}>Wallet Ledger</Text>
      <View style={styles.card}>
        {data?.wallet.transactions.map((t) => {
          const isPositive = t.amountPaise >= 0;
          return (
            <View key={t.id} style={styles.txnRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.txnDesc}>{t.description}</Text>
                <Text style={styles.txnMeta}>
                  {t.type} · Bal: {formatINR(t.balanceAfterPaise)}
                </Text>
              </View>
              <Text
                style={[
                  styles.txnAmt,
                  { color: isPositive ? '#16A34A' : '#DC2626' },
                ]}
              >
                {isPositive ? '+' : ''}
                {formatINR(t.amountPaise)}
              </Text>
            </View>
          );
        })}
      </View>

      {/* Razorpay Checkout Modal (Real WebView or Test Mode Sheet) */}
      <Modal visible={Boolean(checkoutOrder)} transparent animationType="slide">
        <View style={styles.modalBackdrop}>
          {checkoutOrder && !checkoutOrder.mockMode && Platform.OS !== 'web' ? (
            <View style={styles.webviewWrap}>
              <WebView
                source={{ html: razorpayHtml }}
                onMessage={(e) => {
                  const msg = JSON.parse(e.nativeEvent.data);
                  if (msg.type === 'SUCCESS') {
                    verifyPayment(
                      msg.data.razorpay_order_id || checkoutOrder.orderId,
                      msg.data.razorpay_payment_id,
                      msg.data.razorpay_signature || ''
                    );
                  } else if (msg.type === 'FAILED') {
                    setCheckoutOrder(null);
                    showToast(msg.message || 'Payment failed. Wallet was not charged.', 'error');
                  } else {
                    setCheckoutOrder(null);
                    showToast('Payment cancelled by user.', 'info');
                  }
                }}
              />
            </View>
          ) : (
            <View style={[styles.modalSheet, { paddingBottom: Math.max(insets.bottom, 22) }]}>
              <Text style={styles.modalTitle}>Razorpay Test Mode Checkout</Text>
              <Text style={styles.offerSub}>Order ID: {checkoutOrder?.orderId}</Text>
              <Text style={styles.offerSub}>
                Payer: {checkoutOrder?.prefill?.name || payerName} ·{' '}
                {checkoutOrder?.prefill?.contact || payerPhone} ·{' '}
                {checkoutOrder?.prefill?.email || payerEmail}
              </Text>
              {checkoutOrder?.fallbackNotice && (
                <View style={styles.savingPreview}>
                  <Text style={styles.savingText}>{checkoutOrder.fallbackNotice}</Text>
                </View>
              )}
              <Text style={styles.paySummary}>
                Pay {checkoutOrder ? formatINR(checkoutOrder.amountPaise) : ''}
                {checkoutOrder && checkoutOrder.bonusPaise > 0
                  ? ` (+ ${formatINR(checkoutOrder.bonusPaise)} offer bonus)`
                  : ''}
              </Text>

              <View style={styles.presetRow}>
                <TouchableOpacity
                  onPress={() => setPayMethod('UPI')}
                  style={[styles.amtChip, payMethod === 'UPI' && styles.amtChipActive]}
                >
                  <Text
                    style={[
                      styles.amtChipText,
                      payMethod === 'UPI' && styles.amtChipTextActive,
                    ]}
                  >
                    UPI (Test)
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => setPayMethod('CARD')}
                  style={[styles.amtChip, payMethod === 'CARD' && styles.amtChipActive]}
                >
                  <Text
                    style={[
                      styles.amtChipText,
                      payMethod === 'CARD' && styles.amtChipTextActive,
                    ]}
                  >
                    Card (4111...)
                  </Text>
                </TouchableOpacity>
              </View>

              {payMethod === 'UPI' ? (
                <>
                  <TextInput
                    value={upiId}
                    onChangeText={(v) => {
                      setUpiId(v);
                      setUpiError(null);
                    }}
                    style={styles.input}
                    placeholder="success@razorpay (or failure@razorpay)"
                    autoCapitalize="none"
                  />
                  {upiError && <Text style={styles.upiErrorText}>{upiError}</Text>}
                </>
              ) : (
                <Text style={styles.offerSub}>
                  Test Visa: 4111 1111 1111 1111 · Exp 12/29 · CVV 123
                </Text>
              )}

              <View style={styles.presetRow}>
                <TouchableOpacity
                  style={styles.cancelBtn}
                  onPress={() => {
                    setUpiError(null);
                    setCheckoutOrder(null);
                    showToast('Payment cancelled by user.', 'info');
                  }}
                >
                  <Text style={styles.cancelText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.failTestBtn}
                  onPress={() => {
                    setUpiError(null);
                    setCheckoutOrder(null);
                    showToast('Payment failed in Test Mode. Wallet was not charged.', 'error');
                  }}
                >
                  <Text style={styles.failTestText}>Simulate Failure</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.payBtn}
                  onPress={() => {
                    if (!checkoutOrder) return;
                    if (payMethod === 'UPI') {
                      const cleanUpi = upiId.trim().toLowerCase();
                      if (!cleanUpi.includes('@') || cleanUpi.length < 4) {
                        setUpiError('Enter a valid test UPI ID (e.g. success@razorpay).');
                        return;
                      }
                      if (cleanUpi === 'failure@razorpay') {
                        setCheckoutOrder(null);
                        showToast('Test payment failed (failure@razorpay). Wallet was not charged.', 'error');
                        return;
                      }
                    }
                    verifyPayment(
                      checkoutOrder.orderId,
                      `pay_test_${Date.now()}`,
                      'mock_valid_signature'
                    );
                  }}
                >
                  <Text style={styles.payBtnText}>Pay Now (Test Success)</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, gap: 14, paddingBottom: 36 },
  loaderBox: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingVertical: 60, gap: 10 },
  loaderText: { fontSize: 13, color: '#64748B', fontWeight: '600' },
  balanceCard: { backgroundColor: '#1B6B3A', borderRadius: 18, padding: 20 },
  balanceLabel: { fontSize: 11, fontWeight: '800', color: '#A7F3D0' },
  balanceValue: { fontSize: 32, fontWeight: '900', color: '#FFFFFF', marginTop: 4 },
  daysText: { fontSize: 12, color: '#D1FAE5', marginTop: 4 },
  warnBox: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 12,
    padding: 12,
  },
  warnText: { fontSize: 12, color: '#991B1B', fontWeight: '700' },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 10,
  },
  cardTitle: { fontSize: 16, fontWeight: '800', color: '#0F172A' },
  presetRow: { flexDirection: 'row', gap: 8 },
  amtChip: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    alignItems: 'center',
  },
  amtChipActive: { backgroundColor: '#1B6B3A', borderColor: '#1B6B3A' },
  amtChipText: { fontSize: 13, fontWeight: '700', color: '#334155' },
  amtChipTextActive: { color: '#FFFFFF' },
  input: {
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    padding: 11,
    fontSize: 15,
    backgroundColor: '#F8FAFC',
  },
  offerSelectBox: { gap: 6 },
  offerHeading: { fontSize: 12, fontWeight: '700', color: '#475569' },
  offerChoice: {
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  offerChoiceActive: { borderColor: '#1B6B3A', backgroundColor: '#ECFDF5' },
  offerCode: { fontSize: 13, fontWeight: '800', color: '#0F172A' },
  offerSub: { fontSize: 11, color: '#64748B' },
  savingPreview: { backgroundColor: '#FFFBEB', borderRadius: 10, padding: 10 },
  savingText: { fontSize: 12, color: '#92400E', fontWeight: '600' },
  payBtn: {
    flex: 1,
    backgroundColor: '#1B6B3A',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
  },
  payBtnText: { color: '#FFFFFF', fontWeight: '800', fontSize: 14 },
  stmtGrid: { flexDirection: 'row', justifyContent: 'space-between' },
  stmtCell: { alignItems: 'center', flex: 1 },
  stmtLabel: { fontSize: 11, color: '#64748B' },
  stmtVal: { fontSize: 16, fontWeight: '800', color: '#0F172A', marginTop: 2 },
  sectionTitle: { fontSize: 16, fontWeight: '800', color: '#0F172A' },
  txnRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
    paddingVertical: 8,
  },
  txnDesc: { fontSize: 13, fontWeight: '600', color: '#0F172A' },
  txnMeta: { fontSize: 11, color: '#64748B', marginTop: 2 },
  txnAmt: { fontSize: 14, fontWeight: '800', marginLeft: 10 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  webviewWrap: { height: '85%', backgroundColor: '#fff', borderTopLeftRadius: 20, borderTopRightRadius: 20, overflow: 'hidden' },
  modalSheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    gap: 12,
  },
  modalTitle: { fontSize: 18, fontWeight: '800', color: '#0F172A' },
  paySummary: { fontSize: 15, fontWeight: '800', color: '#1B6B3A' },
  cancelBtn: {
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 12,
    justifyContent: 'center',
  },
  cancelText: { fontWeight: '700', color: '#475569', fontSize: 12 },
  failTestBtn: {
    paddingHorizontal: 12,
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 12,
    justifyContent: 'center',
  },
  failTestText: { fontWeight: '800', color: '#B91C1C', fontSize: 12 },
  upiErrorText: { fontSize: 12, fontWeight: '700', color: '#DC2626' },
});
