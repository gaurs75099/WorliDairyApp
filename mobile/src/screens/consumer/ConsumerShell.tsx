import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useToast } from '../../components/Toast';
import { apiRequest } from '../../services/api';
import { AuthUser } from '../LoginScreen';
import { ConsumerHomeScreen, HomeData } from './ConsumerHomeScreen';
import { CatalogueScreen } from './CatalogueScreen';
import { ScheduleScreen } from './ScheduleScreen';
import { WalletScreen } from './WalletScreen';

type ConsumerTab = 'home' | 'catalogue' | 'schedule' | 'wallet';

interface Props {
  user: AuthUser;
  onLogout: () => void;
}

export function ConsumerShell({ user, onLogout }: Props) {
  const insets = useSafeAreaInsets();
  const { showToast } = useToast();
  const [tab, setTab] = useState<ConsumerTab>('home');
  const [homeData, setHomeData] = useState<HomeData | null>(null);
  const [loading, setLoading] = useState(true);

  const loadHome = useCallback(async () => {
    try {
      const res = await apiRequest<HomeData>('/consumer/home');
      setHomeData(res);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to reach backend', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadHome();
  }, [loadHome]);

  async function handleSkipDate(subscriptionId: string, targetDate: string) {
    if (!homeData) return;
    const isDayAfter = homeData.cutoffStatus.isAfterCutoff;
    try {
      await apiRequest(`/consumer/subscriptions/${subscriptionId}/skip`, {
        method: 'POST',
        body: JSON.stringify({
          deliveryDate: targetDate,
          action: 'SKIP',
        }),
      });
      showToast(
        isDayAfter
          ? `After ${homeData.cutoffStatus.cutoffTime} IST cutoff — skipped ${targetDate} (day after tomorrow).`
          : 'Tomorrow skipped! Removed from rider route & demand sheet.',
        'success'
      );
      await loadHome();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cannot skip delivery', 'error');
    }
  }

  const hasMilk1Offer = Boolean(
    homeData?.applicableOffers.some((o) => o.code === 'MILK1' && o.isEligible)
  );

  const headerTopPadding =
    Math.max(insets.top, Platform.OS === 'android' ? (RNStatusBar.currentHeight ?? 24) : 10) + 10;

  return (
    <View style={styles.safe}>
      {/* Responsive Top Bar */}
      <View style={[styles.header, { paddingTop: headerTopPadding }]}>
        <View style={styles.headerInner}>
          <View style={styles.headerBrandCol}>
            <Text style={styles.brand} numberOfLines={1}>
              🥛 Worli Dairy
            </Text>
            <Text style={styles.roleTag} numberOfLines={1}>
              Consumer · {user.name} ({user.phone})
            </Text>
          </View>
          <TouchableOpacity onPress={onLogout} style={styles.logoutBtn}>
            <Text style={styles.logoutText}>Sign Out</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Body */}
      <View style={styles.body}>
        {loading && !homeData ? (
          <View style={styles.center}>
            <ActivityIndicator size="large" color="#1B6B3A" />
            <Text style={styles.loadingText}>Loading your morning dairy plan...</Text>
          </View>
        ) : homeData ? (
          <>
            {tab === 'home' && (
              <ConsumerHomeScreen
                data={homeData}
                onRefresh={loadHome}
                onNavigateTab={setTab}
                onSkipDate={handleSkipDate}
              />
            )}
            {tab === 'catalogue' && (
              <CatalogueScreen
                earliestEditableDate={homeData.cutoffStatus.earliestEditableDate}
                isAfterCutoff={homeData.cutoffStatus.isAfterCutoff}
                cutoffTime={homeData.cutoffStatus.cutoffTime}
                hasMilk1Offer={hasMilk1Offer}
                onActionCompleted={loadHome}
              />
            )}
            {tab === 'schedule' && (
              <ScheduleScreen homeData={homeData} onRefresh={loadHome} />
            )}
            {tab === 'wallet' && (
              <WalletScreen
                userPhone={user.phone}
                userName={user.name}
                onBalanceChanged={loadHome}
              />
            )}
          </>
        ) : null}
      </View>

      {/* Bottom Tabs */}
      <View style={[styles.tabBar, { paddingBottom: Math.max(insets.bottom, 10) }]}>
        {(
          [
            { key: 'home', label: 'Home', icon: '🏠' },
            { key: 'catalogue', label: 'Catalogue', icon: '🥛' },
            { key: 'schedule', label: 'Schedule', icon: '📅' },
            { key: 'wallet', label: 'Wallet', icon: '💳' },
          ] as const
        ).map((item) => {
          const active = tab === item.key;
          return (
            <TouchableOpacity
              key={item.key}
              style={styles.tabBtn}
              onPress={() => setTab(item.key)}
            >
              <Text style={styles.tabIcon}>{item.icon}</Text>
              <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>
                {item.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#FBFBF7' },
  header: {
    paddingHorizontal: 16,
    paddingBottom: 12,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  headerInner: {
    width: '100%',
    maxWidth: 680,
    alignSelf: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  headerBrandCol: {
    flex: 1,
    marginRight: 10,
  },
  brand: { fontSize: 18, fontWeight: '800', color: '#1B6B3A' },
  roleTag: { fontSize: 11, color: '#64748B', marginTop: 1 },
  logoutBtn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    flexShrink: 0,
  },
  logoutText: { fontSize: 12, fontWeight: '700', color: '#334155' },
  body: { flex: 1, width: '100%', maxWidth: 680, alignSelf: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 },
  loadingText: { fontSize: 13, color: '#64748B' },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    paddingVertical: 8,
  },
  tabBtn: { flex: 1, alignItems: 'center', gap: 2 },
  tabIcon: { fontSize: 18 },
  tabLabel: { fontSize: 11, fontWeight: '600', color: '#64748B' },
  tabLabelActive: { color: '#1B6B3A', fontWeight: '800' },
});
