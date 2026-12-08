import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  SafeAreaView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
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
  const [tab, setTab] = useState<ConsumerTab>('home');
  const [homeData, setHomeData] = useState<HomeData | null>(null);
  const [loading, setLoading] = useState(true);

  const loadHome = useCallback(async () => {
    try {
      const res = await apiRequest<HomeData>('/consumer/home');
      setHomeData(res);
    } catch (err) {
      Alert.alert('Sync Error', err instanceof Error ? err.message : 'Unable to reach backend');
    } finally {
      setLoading(false);
    }
  }, []);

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
      Alert.alert(
        isDayAfter ? 'Skipped (After Cutoff Rule)' : 'Tomorrow Skipped',
        isDayAfter
          ? `Nightly cutoff (${homeData.cutoffStatus.cutoffTime} IST) has passed, so tomorrow is locked. Skipped ${targetDate} (day after tomorrow) instead.`
          : 'Your stop has been removed from tomorrow’s rider route and dairy demand sheet.'
      );
      await loadHome();
    } catch (err) {
      Alert.alert('Cutoff Notice', err instanceof Error ? err.message : 'Cannot skip delivery');
    }
  }

  const hasMilk1Offer = Boolean(
    homeData?.applicableOffers.some((o) => o.code === 'MILK1' && o.isEligible)
  );

  return (
    <SafeAreaView style={styles.safe}>
      {/* Top Bar */}
      <View style={styles.header}>
        <View>
          <Text style={styles.brand}>🥛 Worli Dairy</Text>
          <Text style={styles.roleTag}>Consumer · {user.phone}</Text>
        </View>
        <TouchableOpacity onPress={onLogout} style={styles.logoutBtn}>
          <Text style={styles.logoutText}>Sign Out</Text>
        </TouchableOpacity>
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
      <View style={styles.tabBar}>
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
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#FBFBF7' },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  brand: { fontSize: 18, fontWeight: '800', color: '#1B6B3A' },
  roleTag: { fontSize: 11, color: '#64748B' },
  logoutBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  logoutText: { fontSize: 12, fontWeight: '700', color: '#334155' },
  body: { flex: 1 },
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
