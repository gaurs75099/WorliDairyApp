import React from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { formatINR, formatShortDate } from '../../services/format';

export interface HomeData {
  user: {
    id: string;
    name: string;
    phone: string;
    address: string | null;
    deliveryInstructions: string | null;
    emptyBottlesDue: number;
  };
  cutoffStatus: {
    todayIST: string;
    tomorrowIST: string;
    dayAfterTomorrowIST: string;
    currentTimeIST: string;
    cutoffTime: string;
    isAfterCutoff: boolean;
    earliestEditableDate: string;
    message: string;
  };
  wallet: {
    balancePaise: number;
    dailySpendPaise: number;
    daysRemaining: number | null;
    lowBalanceWarning: boolean;
    warningMessage: string | null;
  };
  gamification: {
    currentStreak: number;
    longestStreak: number;
    milestones: Array<{
      days: number;
      badgeName: string;
      rewardDescription: string;
      achieved: boolean;
      progressDays: number;
    }>;
  };
  subscriptions: Array<{
    id: string;
    quantity: number;
    frequency: string;
    weekdays?: string | null;
    status: string;
    pauseStartDate: string | null;
    pauseEndDate: string | null;
    overrides?: Array<{ id?: string; deliveryDate: string; action: string; quantity: number | null }>;
    product: { id: string; name: string; unit: string; pricePaise: number; stockQty?: number; maxOrderQty?: number };
  }>;
  addons?: Array<{
    id: string;
    deliveryDate: string;
    quantity: number;
    status: string;
    product: { id: string; name: string; unit: string; pricePaise: number };
  }>;
  todayDelivery: {
    id: string;
    status: string;
    notDeliveredReason: string | null;
    totalAmountPaise?: number;
    charged?: boolean;
    items: Array<{ id: string; productName: string; quantity: number; productUnit: string }>;
  } | null;
  tomorrowDelivery: {
    id: string;
    status: string;
    totalAmountPaise: number;
    discountPaise: number;
    items: Array<{
      id: string;
      productName: string;
      quantity: number;
      productUnit: string;
      sourceType: string;
    }>;
  } | null;
  applicableOffers: Array<{
    id: string;
    code: string;
    title: string;
    description: string;
    isEligible: boolean;
    remainingUses: number;
  }>;
}

interface Props {
  data: HomeData;
  refreshing: boolean;
  onRefresh: () => void;
  onNavigateTab: (tab: 'catalogue' | 'schedule' | 'wallet') => void;
  onSkipDate: (subscriptionId: string, targetDate: string) => void;
}

export function ConsumerHomeScreen({ data, refreshing, onRefresh, onNavigateTab, onSkipDate }: Props) {
  const activeSubs = data.subscriptions.filter((s) => s.status === 'ACTIVE');
  const firstSub = activeSubs[0];
  const isTomorrowSkipped = data.tomorrowDelivery?.status === 'SKIPPED';

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#1B6B3A" />}
    >
      {/* Greeting & Wallet Summary */}
      <View style={styles.heroCard}>
        <View style={styles.rowBetween}>
          <View>
            <Text style={styles.greeting}>Good Morning, {data.user.name.split(' ')[0]}</Text>
            <Text style={styles.subText}>{data.user.address || 'Bengaluru'}</Text>
          </View>
          <TouchableOpacity onPress={() => onNavigateTab('wallet')} style={styles.walletPill}>
            <Text style={styles.walletPillLabel}>WALLET</Text>
            <Text style={styles.walletPillAmt}>{formatINR(data.wallet.balancePaise)}</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.heroFooter}>
          <Text style={styles.heroMeta}>
            🥛 {data.user.emptyBottlesDue} glass bottle(s) due for return
          </Text>
          <TouchableOpacity onPress={onRefresh}>
            <Text style={styles.refreshLink}>↻ Refresh</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Low Balance Warning */}
      {data.wallet.lowBalanceWarning && (
        <TouchableOpacity
          onPress={() => onNavigateTab('wallet')}
          style={styles.warningBanner}
        >
          <Text style={styles.warningTitle}>⚠ Low Wallet Balance</Text>
          <Text style={styles.warningBody}>{data.wallet.warningMessage}</Text>
          <Text style={styles.warningCta}>Tap to Recharge with Razorpay →</Text>
        </TouchableOpacity>
      )}

      {/* Nightly Cutoff Banner */}
      <View
        style={[
          styles.cutoffBanner,
          data.cutoffStatus.isAfterCutoff ? styles.cutoffLocked : styles.cutoffOpen,
        ]}
      >
        <Text style={styles.cutoffTitle}>
          {data.cutoffStatus.isAfterCutoff
            ? `🔒 Nightly Cutoff (${data.cutoffStatus.cutoffTime} IST) Passed`
            : `⏰ Order Cutoff: ${data.cutoffStatus.cutoffTime} IST`}
        </Text>
        <Text style={styles.cutoffDesc}>{data.cutoffStatus.message}</Text>
      </View>

      {/* Today's Live Delivery Status */}
      {data.todayDelivery && (
        <View style={styles.card}>
          <View style={styles.rowBetween}>
            <Text style={styles.cardTitle}>Today&apos;s Delivery</Text>
            <StatusBadge status={data.todayDelivery.status} />
          </View>
          {data.todayDelivery.status === 'DELIVERED' && (
            <Text style={styles.totalLine}>
              ✓ Delivered! {formatINR(data.todayDelivery.totalAmountPaise ?? 0)} deducted from wallet.
            </Text>
          )}
          {data.todayDelivery.status === 'PENDING' && (
            <Text style={styles.emptyText}>🛵 Scheduled for morning delivery (5:00 – 7:00 AM IST).</Text>
          )}
          {data.todayDelivery.notDeliveredReason && (
            <Text style={styles.reasonText}>
              ✕ Reason: {data.todayDelivery.notDeliveredReason} (₹0 charged)
            </Text>
          )}
          <View style={{ marginTop: 6, gap: 4 }}>
            {data.todayDelivery.items.map((i) => (
              <Text key={i.id} style={styles.itemName}>
                • {i.quantity}× {i.productName} ({i.productUnit})
              </Text>
            ))}
          </View>
        </View>
      )}

      {/* Tomorrow's Delivery Card */}
      <View style={styles.card}>
        <View style={styles.rowBetween}>
          <Text style={styles.cardTitle}>
            Tomorrow ({formatShortDate(data.cutoffStatus.tomorrowIST)})
          </Text>
          <StatusBadge
            status={data.tomorrowDelivery?.status ?? (activeSubs.length > 0 ? 'PENDING' : 'NONE')}
          />
        </View>

        {data.tomorrowDelivery && data.tomorrowDelivery.items.length > 0 ? (
          <View style={styles.itemsList}>
            {data.tomorrowDelivery.items.map((item) => (
              <View key={item.id} style={styles.itemRow}>
                <Text style={styles.itemName}>
                  {item.quantity}× {item.productName} ({item.productUnit})
                </Text>
                {item.sourceType !== 'SUBSCRIPTION' && (
                  <Text style={styles.addonTag}>{item.sourceType}</Text>
                )}
              </View>
            ))}
            <Text style={styles.totalLine}>
              Payable on delivery: {formatINR(data.tomorrowDelivery.totalAmountPaise)}
              {data.tomorrowDelivery.discountPaise > 0
                ? ` (Saved ${formatINR(data.tomorrowDelivery.discountPaise)})`
                : ''}
            </Text>
          </View>
        ) : (
          <Text style={styles.emptyText}>
            {isTomorrowSkipped
              ? 'Tomorrow is skipped — removed from rider route & dairy demand sheet.'
              : 'No active delivery scheduled for tomorrow.'}
          </Text>
        )}

        <View style={styles.actionRow}>
          {activeSubs.length === 1 && firstSub && (!isTomorrowSkipped || data.cutoffStatus.isAfterCutoff) ? (
            <TouchableOpacity
              style={styles.skipBtn}
              onPress={() =>
                onSkipDate(
                  firstSub.id,
                  data.cutoffStatus.isAfterCutoff
                    ? data.cutoffStatus.dayAfterTomorrowIST
                    : data.cutoffStatus.tomorrowIST
                )
              }
            >
              <Text style={styles.skipBtnText}>
                {data.cutoffStatus.isAfterCutoff
                  ? `Skip Day After (${formatShortDate(data.cutoffStatus.dayAfterTomorrowIST)})`
                  : 'Skip Tomorrow'}
              </Text>
            </TouchableOpacity>
          ) : activeSubs.length > 1 ? (
            <TouchableOpacity
              style={styles.skipBtn}
              onPress={() => onNavigateTab('schedule')}
            >
              <Text style={styles.skipBtnText}>Manage / Skip Plans →</Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            style={styles.outlineBtn}
            onPress={() => onNavigateTab('catalogue')}
          >
            <Text style={styles.outlineBtnText}>
              {activeSubs.length === 0 ? '+ Start Subscription' : '+ Add Extra Item'}
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Delivery Streak & Milestones */}
      <View style={styles.streakCard}>
        <View style={styles.rowBetween}>
          <View>
            <Text style={styles.streakLabel}>DELIVERY STREAK</Text>
            <Text style={styles.streakCount}>🔥 {data.gamification.currentStreak} Days</Text>
            <Text style={styles.streakSub}>Best: {data.gamification.longestStreak} days</Text>
          </View>
          <Text style={styles.streakNote}>Vacation pauses freeze &amp; protect your streak</Text>
        </View>

        <View style={styles.milestoneList}>
          {data.gamification.milestones.map((m) => (
            <View
              key={m.days}
              style={[styles.milestoneItem, m.achieved && styles.milestoneAchieved]}
            >
              <Text style={styles.milestoneTitle}>
                {m.achieved ? '🏅 ' : '🎯 '}
                {m.badgeName} ({m.progressDays}/{m.days}d)
              </Text>
              <Text style={styles.milestoneDesc}>{m.rewardDescription}</Text>
            </View>
          ))}
        </View>
      </View>

      {/* Active Offers */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Available Offers</Text>
        {data.applicableOffers.map((offer) => (
          <View key={offer.id} style={styles.offerRow}>
            <View style={styles.offerCodeBadge}>
              <Text style={styles.offerCodeText}>{offer.code}</Text>
            </View>
            <View style={styles.offerInfo}>
              <Text style={styles.offerTitle}>{offer.title}</Text>
              <Text style={styles.offerDesc}>{offer.description}</Text>
            </View>
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

function StatusBadge({ status }: { status: string }) {
  const bg =
    status === 'DELIVERED'
      ? '#DCFCE7'
      : status === 'SKIPPED'
      ? '#FEF3C7'
      : status === 'NOT_DELIVERED'
      ? '#FEE2E2'
      : '#E0F2FE';
  const color =
    status === 'DELIVERED'
      ? '#166534'
      : status === 'SKIPPED'
      ? '#92400E'
      : status === 'NOT_DELIVERED'
      ? '#991B1B'
      : '#075985';
  return (
    <View style={[styles.badge, { backgroundColor: bg }]}>
      <Text style={[styles.badgeText, { color }]}>{status}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, paddingBottom: 32, gap: 14 },
  heroCard: {
    backgroundColor: '#1B6B3A',
    borderRadius: 18,
    padding: 18,
  },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  greeting: { fontSize: 20, fontWeight: '800', color: '#FFFFFF' },
  subText: { fontSize: 12, color: '#D1FAE5', marginTop: 2, maxWidth: 210 },
  walletPill: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    alignItems: 'flex-end',
  },
  walletPillLabel: { fontSize: 10, fontWeight: '800', color: '#1B6B3A' },
  walletPillAmt: { fontSize: 16, fontWeight: '800', color: '#0F172A' },
  heroFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 14,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.2)',
  },
  heroMeta: { color: '#ECFDF5', fontSize: 12, fontWeight: '600' },
  refreshLink: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  warningBanner: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 14,
    padding: 14,
  },
  warningTitle: { color: '#991B1B', fontWeight: '800', fontSize: 14 },
  warningBody: { color: '#B91C1C', fontSize: 12, marginTop: 3 },
  warningCta: { color: '#991B1B', fontWeight: '700', fontSize: 12, marginTop: 6 },
  cutoffBanner: { borderRadius: 14, padding: 12, borderWidth: 1 },
  cutoffOpen: { backgroundColor: '#ECFDF5', borderColor: '#A7F3D0' },
  cutoffLocked: { backgroundColor: '#FFFBEB', borderColor: '#FDE68A' },
  cutoffTitle: { fontSize: 13, fontWeight: '800', color: '#0F172A' },
  cutoffDesc: { fontSize: 12, color: '#475569', marginTop: 2 },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  cardTitle: { fontSize: 16, fontWeight: '800', color: '#0F172A' },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 99 },
  badgeText: { fontSize: 11, fontWeight: '800' },
  itemsList: { marginTop: 10, gap: 6 },
  itemRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  itemName: { fontSize: 14, color: '#1E293B', fontWeight: '600' },
  addonTag: {
    fontSize: 10,
    fontWeight: '800',
    color: '#B45309',
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  totalLine: { fontSize: 13, fontWeight: '700', color: '#1B6B3A', marginTop: 6 },
  emptyText: { fontSize: 13, color: '#64748B', marginTop: 8 },
  actionRow: { flexDirection: 'row', gap: 10, marginTop: 14 },
  skipBtn: {
    flex: 1,
    backgroundColor: '#FEF3C7',
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: 'center',
  },
  skipBtnText: { color: '#92400E', fontWeight: '800', fontSize: 13 },
  outlineBtn: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#1B6B3A',
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: 'center',
  },
  outlineBtnText: { color: '#1B6B3A', fontWeight: '700', fontSize: 13 },
  statusText: { fontSize: 12, fontWeight: '800', color: '#1B6B3A' },
  reasonText: { fontSize: 12, color: '#DC2626', marginTop: 4 },
  streakCard: {
    backgroundColor: '#FFFBEB',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  streakLabel: { fontSize: 11, fontWeight: '800', color: '#B45309' },
  streakCount: { fontSize: 24, fontWeight: '900', color: '#78350F', marginTop: 2 },
  streakSub: { fontSize: 12, color: '#92400E' },
  streakNote: { fontSize: 11, color: '#92400E', maxWidth: 150, textAlign: 'right' },
  milestoneList: { marginTop: 12, gap: 8 },
  milestoneItem: {
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  milestoneAchieved: { backgroundColor: '#ECFDF5', borderColor: '#6EE7B7' },
  milestoneTitle: { fontSize: 13, fontWeight: '700', color: '#0F172A' },
  milestoneDesc: { fontSize: 11, color: '#64748B', marginTop: 2 },
  offerRow: { flexDirection: 'row', gap: 10, marginTop: 10, alignItems: 'flex-start' },
  offerCodeBadge: {
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  offerCodeText: { fontSize: 11, fontWeight: '800', color: '#92400E' },
  offerInfo: { flex: 1 },
  offerTitle: { fontSize: 13, fontWeight: '700', color: '#0F172A' },
  offerDesc: { fontSize: 11, color: '#64748B' },
});
