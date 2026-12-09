import React, { useCallback, useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ActivityIndicator,
  Linking,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import { useLoading } from '../../components/LoadingOverlay';
import { useToast } from '../../components/Toast';
import { apiRequest } from '../../services/api';
import { formatINR, generateIdempotencyKey } from '../../services/format';
import {
  enqueueOfflineAction,
  flushOfflineQueue,
  getOfflineQueue,
  QueuedRiderAction,
} from '../../services/offlineQueue';
import { AuthUser } from '../LoginScreen';

interface Stop {
  id: string;
  deliveryDate: string;
  routeOrder: number;
  status: 'PENDING' | 'DELIVERED' | 'NOT_DELIVERED';
  notDeliveredReason: string | null;
  totalAmountPaise?: number;
  charged?: boolean;
  deliveredAt?: string | null;
  bottlesCollected?: number;
  proofLat?: number | null;
  proofLng?: number | null;
  proofPhotoUrl?: string | null;
  customer: {
    id: string;
    name: string;
    phone: string;
    address: string | null;
    latitude: number | null;
    longitude: number | null;
    deliveryInstructions: string | null;
    emptyBottlesDue: number;
  };
  items: Array<{
    id: string;
    productName: string;
    productUnit: string;
    quantity: number;
    product: { usesGlassBottle: boolean };
  }>;
}

interface RouteResponse {
  todayIST: string;
  tomorrowIST: string;
  dateIST: string;
  isPreview?: boolean;
  currentTimeIST: string;
  lockoutTime: string;
  isLockedOut: boolean;
  summary: {
    totalStops: number;
    deliveredCount: number;
    pendingCount: number;
    notDeliveredCount: number;
  };
  loadSummary: Array<{
    productId: string;
    productName: string;
    productUnit: string;
    totalQuantity: number;
  }>;
  stops: Stop[];
}

const CACHED_ROUTE_KEY = '@worli_rider_cached_route';

interface Props {
  user: AuthUser;
  onLogout: () => void;
}

const NOT_DELIVERED_REASONS = [
  'customer unavailable',
  'gate locked',
  'address not found',
] as const;

export function RiderShell({ user, onLogout }: Props) {
  const insets = useSafeAreaInsets();
  const { showToast } = useToast();
  const { withLoading } = useLoading();
  const [tab, setTab] = useState<'route' | 'load'>('route');
  const [dayMode, setDayMode] = useState<'today' | 'tomorrow'>('today');
  const [stopFilter, setStopFilter] = useState<'ALL' | 'PENDING' | 'DELIVERED' | 'NOT_DELIVERED'>('PENDING');
  const [routeData, setRouteData] = useState<RouteResponse | null>(null);
  const [loadingRoute, setLoadingRoute] = useState(true);
  const [switchingDay, setSwitchingDay] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [offlineMode, setOfflineMode] = useState(false);
  const [queue, setQueue] = useState<QueuedRiderAction[]>([]);
  const [syncing, setSyncing] = useState(false);
  const prevOfflineRef = useRef(false);
  const requestSeqRef = useRef(0);
  const listScrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const hasInitialAutoFilterRef = useRef(false);

  // Delivery proof modal
  const [deliverStop, setDeliverStop] = useState<Stop | null>(null);
  const [proofPhoto, setProofPhoto] = useState<string | null>(null);
  const [gpsCoords, setGpsCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [bottlesCollected, setBottlesCollected] = useState(0);

  // Not delivered modal
  const [failStop, setFailStop] = useState<Stop | null>(null);

  const loadRoute = useCallback(async (silent = false) => {
    const reqId = ++requestSeqRef.current;
    const q = await getOfflineQueue();
    if (reqId !== requestSeqRef.current) return;
    setQueue(q);
    if (offlineMode) {
      if (!routeData) {
        const cached = await AsyncStorage.getItem(CACHED_ROUTE_KEY);
        if (cached && reqId === requestSeqRef.current) {
          setRouteData(JSON.parse(cached));
        }
      }
      if (reqId === requestSeqRef.current) {
        setLoadingRoute(false);
        setSwitchingDay(false);
      }
      return;
    }
    try {
      const dateQuery =
        dayMode === 'tomorrow' && routeData?.tomorrowIST
          ? `?date=${encodeURIComponent(routeData.tomorrowIST)}`
          : dayMode === 'tomorrow'
          ? (() => {
              const nowIst = new Date(Date.now() + 5.5 * 3600 * 1000 + 86400 * 1000);
              return `?date=${nowIst.toISOString().slice(0, 10)}`;
            })()
          : '';
      const res = await apiRequest<RouteResponse>(`/rider/route${dateQuery}`);
      if (reqId !== requestSeqRef.current) return;
      setRouteData(res);
      if (!hasInitialAutoFilterRef.current && !res.isPreview) {
        hasInitialAutoFilterRef.current = true;
        if (res.summary.pendingCount === 0 && res.stops.length > 0) {
          setStopFilter('ALL');
        }
      }
      if (dayMode === 'today') {
        try {
          const compactRes: RouteResponse = {
            ...res,
            stops: res.stops.map((s) => ({
              ...s,
              proofPhotoUrl: s.proofPhotoUrl ? 'attached' : null,
            })),
          };
          await AsyncStorage.setItem(CACHED_ROUTE_KEY, JSON.stringify(compactRes));
        } catch {
          await AsyncStorage.removeItem(CACHED_ROUTE_KEY).catch(() => {});
        }
      }
    } catch (err) {
      if (!silent && reqId === requestSeqRef.current) {
        const cached = await AsyncStorage.getItem(CACHED_ROUTE_KEY);
        if (cached) {
          setRouteData(JSON.parse(cached));
        }
        showToast(
          err instanceof Error ? `${err.message} (showing cached route)` : 'Offline route loaded',
          'info'
        );
      }
    } finally {
      if (reqId === requestSeqRef.current) {
        setLoadingRoute(false);
        setSwitchingDay(false);
      }
    }
  }, [offlineMode, dayMode, showToast]);

  useEffect(() => {
    loadRoute();
  }, [loadRoute]);

  // Real-time auto-sync every 8 seconds when online & idle
  useEffect(() => {
    if (offlineMode || deliverStop || failStop) return undefined;
    const timer = setInterval(() => {
      loadRoute(true);
    }, 8000);
    return () => clearInterval(timer);
  }, [offlineMode, deliverStop, failStop, loadRoute]);

  async function onPullRefresh() {
    setRefreshing(true);
    await loadRoute(false);
    setRefreshing(false);
  }

  const handleSyncQueue = useCallback(async (silent = false) => {
    if (offlineMode) {
      if (!silent) {
        showToast('Turn off Offline Mode to sync with the server.', 'info');
      }
      return;
    }
    const currentQueue = await getOfflineQueue();
    if (currentQueue.length === 0) return;
    setSyncing(true);
    try {
      await withLoading('Syncing offline queue...', async () => {
        const res = await flushOfflineQueue();
        setQueue(res.remaining);
        const hasError = res.results.some((r) => r.status.startsWith('REJECTED'));
        const summaryMsg =
          res.results.length === 1
            ? res.results[0].message
            : `Synced ${res.syncedCount} action(s): ${res.results
                .filter((r) => r.status === 'ACCEPTED')
                .length} accepted.`;
        showToast(summaryMsg, hasError ? 'error' : 'success');
        await loadRoute(true);
      });
    } catch (err) {
      if (!silent) {
        showToast(err instanceof Error ? err.message : 'Sync failed', 'error');
      }
    } finally {
      setSyncing(false);
    }
  }, [offlineMode, loadRoute, showToast]);

  // Auto-sync queued actions when returning from offline mode or when browser reconnects
  useEffect(() => {
    if (prevOfflineRef.current && !offlineMode) {
      handleSyncQueue(true);
    }
    prevOfflineRef.current = offlineMode;
  }, [offlineMode, handleSyncQueue]);

  useEffect(() => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const onOnline = () => {
        if (!offlineMode) handleSyncQueue(true);
      };
      window.addEventListener('online', onOnline);
      return () => window.removeEventListener('online', onOnline);
    }
    return undefined;
  }, [offlineMode, handleSyncQueue]);

  async function submitAction(payload: QueuedRiderAction) {
    if (offlineMode) {
      const nextQ = await enqueueOfflineAction(payload);
      setQueue(nextQ);
      showToast('Saved offline! Will auto-sync when connection returns.', 'info');
      return;
    }

    try {
      await withLoading(
        payload.action === 'DELIVERED' ? 'Confirming delivery & charging wallet...' : 'Updating stop status...',
        async () => {
          const res = await apiRequest<{
            duplicate: boolean;
            syncResult: string;
            message: string;
          }>(`/rider/deliveries/${payload.deliveryId}/action`, {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          if (res.syncResult === 'REJECTED_ERROR' || res.syncResult === 'REJECTED_LOCKOUT') {
            showToast(res.message, 'error');
          } else if (res.duplicate) {
            showToast(res.message, 'info');
          } else {
            showToast(res.message, 'success');
          }
          await loadRoute(true);
        }
      );
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 403 || status === 400) {
        showToast(err instanceof Error ? err.message : 'Action rejected by server', 'error');
        await loadRoute(true);
        return;
      }
      // Network failure -> queue offline cleanly
      const nextQ = await enqueueOfflineAction(payload);
      setQueue(nextQ);
      showToast('Network unreachable — action queued offline.', 'info');
    }
  }

  async function capturePhoto() {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      const lib = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        base64: true,
        quality: 0.4,
      });
      if (!lib.canceled && lib.assets[0]) {
        const a = lib.assets[0];
        setProofPhoto(a.base64 ? `data:image/jpeg;base64,${a.base64}` : a.uri);
      }
      return;
    }
    const cam = await ImagePicker.launchCameraAsync({
      base64: true,
      quality: 0.4,
    });
    if (!cam.canceled && cam.assets[0]) {
      const a = cam.assets[0];
      setProofPhoto(a.base64 ? `data:image/jpeg;base64,${a.base64}` : a.uri);
    }
  }

  async function captureGps(stop: Stop) {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status === 'granted') {
        const pos = await Location.getCurrentPositionAsync({});
        setGpsCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        return;
      }
    } catch {
      // Fallback for emulator/web without GPS sensor
    }
    setGpsCoords({
      lat: stop.customer.latitude ?? 12.9716,
      lng: stop.customer.longitude ?? 77.6412,
    });
  }

  function openMaps(stop: Stop) {
    const lat = stop.customer.latitude;
    const lng = stop.customer.longitude;
    const query =
      lat && lng ? `${lat},${lng}` : encodeURIComponent(stop.customer.address ?? 'Bengaluru');
    const url = Platform.select({
      ios: `maps:0,0?q=${query}`,
      default: `https://www.google.com/maps/search/?api=1&query=${query}`,
    });
    Linking.openURL(url);
  }

  async function moveStop(stopId: string, delta: -1 | 1) {
    if (!routeData) return;
    const realIdx = routeData.stops.findIndex((s) => s.id === stopId);
    if (realIdx < 0) return;
    const next = [...routeData.stops];
    const targetIdx = realIdx + delta;
    if (targetIdx < 0 || targetIdx >= next.length) return;
    const [moved] = next.splice(realIdx, 1);
    next.splice(targetIdx, 0, moved);
    setRouteData({ ...routeData, stops: next });
    if (!offlineMode) {
      try {
        await withLoading('Saving stop order...', async () => {
          await apiRequest('/rider/route/reorder', {
            method: 'PATCH',
            body: JSON.stringify({ orderedDeliveryIds: next.map((s) => s.id) }),
          });
          showToast('Route order updated.', 'success');
        });
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to save route order', 'error');
      }
    }
  }

  function handleSelectDayMode(nextDay: 'today' | 'tomorrow') {
    if (nextDay === 'tomorrow' && offlineMode) {
      showToast('Turn off Offline Mode to view Tomorrow Preview.', 'info');
      return;
    }
    if (nextDay !== dayMode) {
      setSwitchingDay(true);
      setDayMode(nextDay);
      listScrollRef.current?.scrollTo({ y: 0, animated: false });
    }
  }

  function handleSelectFilter(nextFilter: 'ALL' | 'PENDING' | 'DELIVERED' | 'NOT_DELIVERED') {
    setStopFilter(nextFilter);
    listScrollRef.current?.scrollTo({ y: 0, animated: false });
  }

  const queuedByDeliveryId = new Map(queue.map((q) => [q.deliveryId, q]));
  const allStops = routeData?.stops ?? [];
  const pendingStops = allStops.filter(
    (s) => s.status === 'PENDING' || queuedByDeliveryId.has(s.id)
  );
  const deliveredStops = allStops.filter(
    (s) => s.status === 'DELIVERED' && !queuedByDeliveryId.has(s.id)
  );
  const notDeliveredStops = allStops.filter(
    (s) => s.status === 'NOT_DELIVERED' && !queuedByDeliveryId.has(s.id)
  );
  const visibleStops =
    stopFilter === 'ALL'
      ? allStops
      : stopFilter === 'PENDING'
      ? pendingStops
      : stopFilter === 'DELIVERED'
      ? deliveredStops
      : notDeliveredStops;

  const activeFilterSummary =
    stopFilter === 'ALL'
      ? `Showing all ${allStops.length} stop(s)`
      : stopFilter === 'PENDING'
      ? `Showing ${pendingStops.length} Pending stop(s)`
      : stopFilter === 'DELIVERED'
      ? `Showing ${deliveredStops.length} Delivered stop(s)`
      : `Showing ${notDeliveredStops.length} Failed stop(s)`;

  const totalStopsCount = allStops.length;
  const completedCount = deliveredStops.length + notDeliveredStops.length;
  const progressPct =
    totalStopsCount > 0 ? Math.round((completedCount / totalStopsCount) * 100) : 0;

  const headerTopPadding =
    Math.max(insets.top, Platform.OS === 'android' ? (RNStatusBar.currentHeight ?? 24) : 10) + 10;

  return (
    <View style={styles.safe}>
      {/* Dark High-Contrast Shift Header */}
      <View style={[styles.header, { paddingTop: headerTopPadding }]}>
        <View style={styles.headerInner}>
          <View style={styles.headerTitleCol}>
            <Text style={styles.headerTitle} numberOfLines={1}>
              🛵 {user.name}
            </Text>
            <Text style={styles.headerSub} numberOfLines={1}>
              {routeData
                ? `${routeData.dateIST} · ${routeData.currentTimeIST} IST (Lockout ${routeData.lockoutTime})`
                : 'Loading route...'}
            </Text>
          </View>
          <View style={styles.headerActions}>
            <TouchableOpacity
              onPress={() => {
                loadRoute();
                showToast('Refreshing route from server...', 'info');
              }}
              style={styles.refreshBtn}
            >
              <Text style={styles.refreshBtnText}>↻</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={onLogout} style={styles.logoutBtn}>
              <Text style={styles.logoutText}>Sign Out</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>

      {/* Lockout & Offline Status Controls */}
      {routeData?.isLockedOut && (
        <View style={styles.lockoutBanner}>
          <Text style={styles.lockoutText}>
            🔒 {routeData.lockoutTime} IST LOCKOUT ACTIVE — Open stops closed as missed delivery window. (For daytime testing, open shift in Admin → Settings.)
          </Text>
        </View>
      )}

      <View style={styles.offlineBar}>
        <View style={styles.rowCenter}>
          <Switch value={offlineMode} onValueChange={setOfflineMode} />
          <Text style={styles.offlineLabel}>
            {offlineMode ? 'OFFLINE MODE (Queued locally)' : 'Online'}
          </Text>
        </View>
        {queue.length > 0 && (
          <TouchableOpacity
            style={styles.syncBtn}
            onPress={() => handleSyncQueue(false)}
            disabled={syncing}
          >
            <Text style={styles.syncBtnText}>
              {syncing ? 'Syncing...' : `Sync Queue (${queue.length})`}
            </Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Today / Tomorrow Preview Switcher (Single Source of Truth Demo) */}
      <View style={styles.daySwitchRow}>
        <TouchableOpacity
          style={[styles.daySwitchBtn, dayMode === 'today' && styles.daySwitchActive]}
          onPress={() => handleSelectDayMode('today')}
        >
          <Text style={[styles.daySwitchText, dayMode === 'today' && styles.daySwitchTextActive]}>
            {dayMode === 'today' ? '● ' : ''}Today&apos;s Shift
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.daySwitchBtn, dayMode === 'tomorrow' && styles.daySwitchActive]}
          onPress={() => handleSelectDayMode('tomorrow')}
        >
          <Text
            style={[styles.daySwitchText, dayMode === 'tomorrow' && styles.daySwitchTextActive]}
          >
            {dayMode === 'tomorrow' ? '● ' : ''}Tomorrow Preview
          </Text>
        </TouchableOpacity>
      </View>

      {routeData?.isPreview && (
        <View style={styles.previewBanner}>
          <Text style={styles.previewBannerText}>
            📅 TOMORROW ROUTE PREVIEW ({routeData.dateIST}) — Live sync with consumer skips &amp; add-ons
          </Text>
        </View>
      )}

      {/* Route / Load Tabs */}
      <View style={styles.tabRow}>
        <TouchableOpacity
          style={[styles.tabBtn, tab === 'route' && styles.tabBtnActive]}
          onPress={() => setTab('route')}
        >
          <Text style={[styles.tabText, tab === 'route' && styles.tabTextActive]}>
            Route Stops ({pendingStops.length} pending)
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tabBtn, tab === 'load' && styles.tabBtnActive]}
          onPress={() => setTab('load')}
        >
          <Text style={[styles.tabText, tab === 'load' && styles.tabTextActive]}>
            Hub Load Summary
          </Text>
        </TouchableOpacity>
      </View>

      {(loadingRoute && !routeData) || switchingDay ? (
        <View style={styles.loaderBox}>
          <ActivityIndicator size="large" color="#22C55E" />
          <Text style={styles.loaderText}>
            {dayMode === 'tomorrow' ? 'Loading Tomorrow Preview...' : "Loading Today's Shift..."}
          </Text>
        </View>
      ) : tab === 'load' ? (
        <ScrollView
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} tintColor="#4ADE80" />}
        >
          <View style={styles.darkCard}>
            <Text style={styles.cardTitle}>Pick Up from Dairy Hub</Text>
            {routeData?.loadSummary.length === 0 ? (
              <Text style={styles.address}>No items scheduled for this shift.</Text>
            ) : (
              routeData?.loadSummary.map((item) => (
                <View key={item.productId} style={styles.loadRow}>
                  <Text style={styles.loadName}>
                    {item.productName} ({item.productUnit})
                  </Text>
                  <Text style={styles.loadQty}>{item.totalQuantity} units</Text>
                </View>
              ))
            )}
          </View>
        </ScrollView>
      ) : (
        <>
          {/* Live Shift Progress + Pending / Delivered / Not Delivered Buckets */}
          {!routeData?.isPreview && (
            <View style={styles.bucketWrap}>
              <View style={styles.progressHeader}>
                <Text style={styles.progressLabel}>
                  Shift Progress: {completedCount}/{totalStopsCount} handled ({progressPct}%)
                </Text>
              </View>
              <View style={styles.progressTrack}>
                <View style={[styles.progressFill, { width: `${progressPct}%` }]} />
              </View>

              <View style={styles.bucketRow}>
                {(
                  [
                    { key: 'ALL', label: `All (${allStops.length})`, activeBg: '#475569' },
                    { key: 'PENDING', label: `Pending (${pendingStops.length})`, activeBg: '#0284C7' },
                    { key: 'DELIVERED', label: `Delivered (${deliveredStops.length})`, activeBg: '#16A34A' },
                    { key: 'NOT_DELIVERED', label: `Failed (${notDeliveredStops.length})`, activeBg: '#DC2626' },
                  ] as const
                ).map((b) => {
                  const active = stopFilter === b.key;
                  return (
                    <TouchableOpacity
                      key={b.key}
                      onPress={() => handleSelectFilter(b.key)}
                      style={[
                        styles.bucketPill,
                        active && {
                          backgroundColor: b.activeBg,
                          borderColor: '#FFFFFF',
                          borderWidth: 1.5,
                        },
                      ]}
                    >
                      <Text style={[styles.bucketText, active && styles.bucketTextActive]}>
                        {active ? `● ${b.label}` : b.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
              <Text style={styles.filterStatusText}>{activeFilterSummary}</Text>
            </View>
          )}

          <ScrollView
            ref={listScrollRef}
            contentContainerStyle={styles.list}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} tintColor="#4ADE80" />}
          >
            {(routeData?.isPreview ? allStops : visibleStops).length === 0 ? (
              <View style={styles.emptyBucketCard}>
                <Text style={styles.emptyBucketTitle}>
                  {routeData?.isPreview
                    ? 'No stops scheduled for tomorrow yet'
                    : stopFilter === 'ALL'
                    ? 'No stops scheduled for today'
                    : stopFilter === 'PENDING'
                    ? '🎉 All stops completed for today!'
                    : stopFilter === 'DELIVERED'
                    ? 'No delivered stops yet'
                    : 'No failed deliveries'}
                </Text>
                <Text style={styles.emptyBucketSub}>
                  {stopFilter === 'PENDING' && !routeData?.isPreview
                    ? 'Switch tabs below or above to review completed stops.'
                    : 'Pull down to refresh anytime.'}
                </Text>
                {!routeData?.isPreview && stopFilter === 'PENDING' && (
                  <View style={styles.emptyActionRow}>
                    {deliveredStops.length > 0 && (
                      <TouchableOpacity
                        style={[styles.emptyQuickBtn, { backgroundColor: '#16A34A' }]}
                        onPress={() => handleSelectFilter('DELIVERED')}
                      >
                        <Text style={styles.emptyQuickBtnText}>
                          View Delivered ({deliveredStops.length})
                        </Text>
                      </TouchableOpacity>
                    )}
                    {notDeliveredStops.length > 0 && (
                      <TouchableOpacity
                        style={[styles.emptyQuickBtn, { backgroundColor: '#DC2626' }]}
                        onPress={() => handleSelectFilter('NOT_DELIVERED')}
                      >
                        <Text style={styles.emptyQuickBtnText}>
                          View Failed ({notDeliveredStops.length})
                        </Text>
                      </TouchableOpacity>
                    )}
                  </View>
                )}
              </View>
            ) : (
              (routeData?.isPreview ? allStops : visibleStops).map((stop, idx) => {
                const queued = queuedByDeliveryId.get(stop.id);
                const effectiveStatus = queued ? `QUEUED (${queued.action})` : stop.status;
                const isOpen = stop.status === 'PENDING' && !queued && !routeData?.isPreview;

                return (
                  <View key={stop.id} style={styles.darkCard}>
                    <View style={styles.rowBetween}>
                      <Text style={styles.stopTitle}>
                        #{stop.routeOrder || idx + 1} · {stop.customer.name}
                      </Text>
                      {isOpen && (
                        <View style={styles.reorderBtns}>
                          <TouchableOpacity onPress={() => moveStop(stop.id, -1)} style={styles.miniBtn}>
                            <Text style={styles.miniBtnText}>▲</Text>
                          </TouchableOpacity>
                          <TouchableOpacity onPress={() => moveStop(stop.id, 1)} style={styles.miniBtn}>
                            <Text style={styles.miniBtnText}>▼</Text>
                          </TouchableOpacity>
                        </View>
                      )}
                    </View>

                    <Text style={styles.address}>{stop.customer.address}</Text>
                    {stop.customer.deliveryInstructions && (
                      <Text style={styles.instr}>
                        📝 {stop.customer.deliveryInstructions}
                      </Text>
                    )}

                    <View style={styles.itemsBox}>
                      {stop.items.map((i) => (
                        <Text key={i.id} style={styles.itemText}>
                          • {i.quantity}× {i.productName} ({i.productUnit})
                        </Text>
                      ))}
                      {stop.customer.emptyBottlesDue > 0 && (
                        <Text style={styles.bottleText}>
                          🍾 Collect up to {stop.customer.emptyBottlesDue} empty bottle(s)
                        </Text>
                      )}
                    </View>

                    {stop.status === 'DELIVERED' && (
                      <Text style={styles.deliveredMeta}>
                        ✓ Wallet charged {formatINR(stop.totalAmountPaise ?? 0)}
                        {stop.bottlesCollected ? ` · ${stop.bottlesCollected} bottle(s) collected` : ''}
                        {stop.proofPhotoUrl ? ' · 📷 Photo proof' : stop.proofLat ? ' · 📍 GPS proof' : ''}
                      </Text>
                    )}

                    {stop.status === 'NOT_DELIVERED' && (
                      <Text style={styles.failedMeta}>
                        Reason: {stop.notDeliveredReason || 'not specified'} · ₹0 charged
                      </Text>
                    )}

                    <View style={styles.rowBetween}>
                      <Text
                        style={[
                          styles.statusBadge,
                          effectiveStatus.includes('DELIVERED') && !effectiveStatus.includes('NOT')
                            ? styles.statusGreen
                            : effectiveStatus.includes('NOT')
                            ? styles.statusRed
                            : styles.statusAmber,
                        ]}
                      >
                        {effectiveStatus}
                      </Text>

                      <TouchableOpacity onPress={() => openMaps(stop)} style={styles.navBtn}>
                        <Text style={styles.navBtnText}>📍 Navigate</Text>
                      </TouchableOpacity>
                    </View>

                    {isOpen && (
                      <View style={styles.actionRow}>
                        <TouchableOpacity
                          disabled={routeData?.isLockedOut}
                          style={[
                            styles.deliverBtn,
                            routeData?.isLockedOut && styles.disabledBtn,
                          ]}
                          onPress={() => {
                            setDeliverStop(stop);
                            setProofPhoto(null);
                            setGpsCoords(null);
                            setBottlesCollected(0);
                            captureGps(stop);
                          }}
                        >
                          <Text style={styles.deliverBtnText}>✓ Mark Delivered</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={styles.failBtn}
                          onPress={() => setFailStop(stop)}
                        >
                          <Text style={styles.failBtnText}>✕ Not Delivered</Text>
                        </TouchableOpacity>
                      </View>
                    )}
                  </View>
                );
              })
            )}
          </ScrollView>
        </>
      )}

      {/* Proof of Delivery Modal */}
      <Modal visible={Boolean(deliverStop)} transparent animationType="slide">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalSheet, { paddingBottom: Math.max(insets.bottom, 22) }]}>
            <Text style={styles.modalTitle}>Confirm Delivery: {deliverStop?.customer.name}</Text>
            <Text style={styles.modalSub}>
              Attach a photo OR capture GPS timestamp proof.
            </Text>

            <View style={styles.actionRow}>
              <TouchableOpacity style={styles.proofBtn} onPress={capturePhoto}>
                <Text style={styles.proofBtnText}>
                  {proofPhoto ? '✓ Photo Ready' : '📷 Photo Proof'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.proofBtn}
                onPress={() => deliverStop && captureGps(deliverStop)}
              >
                <Text style={styles.proofBtnText}>
                  {gpsCoords
                    ? `✓ GPS (${gpsCoords.lat.toFixed(3)}, ${gpsCoords.lng.toFixed(3)})`
                    : '📍 GPS + Timestamp'}
                </Text>
              </TouchableOpacity>
            </View>

            <View style={styles.rowBetween}>
              <Text style={styles.modalSub}>Empty Bottles Collected:</Text>
              <View style={styles.rowCenter}>
                <TouchableOpacity
                  style={styles.stepBtn}
                  onPress={() => setBottlesCollected((b) => Math.max(0, b - 1))}
                >
                  <Text style={styles.stepText}>-</Text>
                </TouchableOpacity>
                <Text style={styles.bottleCount}>{bottlesCollected}</Text>
                <TouchableOpacity
                  style={styles.stepBtn}
                  onPress={() => setBottlesCollected((b) => b + 1)}
                >
                  <Text style={styles.stepText}>+</Text>
                </TouchableOpacity>
              </View>
            </View>

            <View style={styles.actionRow}>
              <TouchableOpacity
                style={styles.cancelBtn}
                onPress={() => setDeliverStop(null)}
              >
                <Text style={styles.cancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.deliverBtn}
                onPress={async () => {
                  if (!deliverStop) return;
                  if (!proofPhoto && !gpsCoords) {
                    showToast('Please tap Photo Proof or GPS + Timestamp first.', 'error');
                    return;
                  }
                  const stop = deliverStop;
                  setDeliverStop(null);
                  await submitAction({
                    idempotencyKey: generateIdempotencyKey('deliv'),
                    deliveryId: stop.id,
                    action: 'DELIVERED',
                    proofPhotoUrl: proofPhoto ?? undefined,
                    proofLat: gpsCoords?.lat,
                    proofLng: gpsCoords?.lng,
                    bottlesCollected,
                    clientTimestamp: new Date().toISOString(),
                  });
                }}
              >
                <Text style={styles.deliverBtnText}>Confirm Delivered</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Not Delivered Reason Modal */}
      <Modal visible={Boolean(failStop)} transparent animationType="slide">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalSheet, { paddingBottom: Math.max(insets.bottom, 22) }]}>
            <Text style={styles.modalTitle}>Not Delivered Reason</Text>
            <Text style={styles.modalSub}>
              Customer {failStop?.customer.name} will NOT be charged.
            </Text>
            {NOT_DELIVERED_REASONS.map((reason) => (
              <TouchableOpacity
                key={reason}
                style={styles.reasonChoice}
                onPress={async () => {
                  if (!failStop) return;
                  const stop = failStop;
                  setFailStop(null);
                  await submitAction({
                    idempotencyKey: generateIdempotencyKey('fail'),
                    deliveryId: stop.id,
                    action: 'NOT_DELIVERED',
                    reason,
                    clientTimestamp: new Date().toISOString(),
                  });
                }}
              >
                <Text style={styles.reasonChoiceText}>{reason.toUpperCase()}</Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity style={styles.cancelBtn} onPress={() => setFailStop(null)}>
              <Text style={styles.cancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#0F172A' },
  header: {
    paddingHorizontal: 16,
    paddingBottom: 12,
    backgroundColor: '#1E293B',
    borderBottomWidth: 1,
    borderBottomColor: '#334155',
  },
  headerInner: {
    width: '100%',
    maxWidth: 680,
    alignSelf: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  headerTitleCol: { flex: 1, marginRight: 10 },
  headerTitle: { fontSize: 18, fontWeight: '800', color: '#F8FAFC' },
  headerSub: { fontSize: 11, color: '#94A3B8', marginTop: 2 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 },
  refreshBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#334155',
  },
  refreshBtnText: { color: '#F8FAFC', fontSize: 13, fontWeight: '800' },
  logoutBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#475569',
  },
  logoutText: { color: '#E2E8F0', fontSize: 12, fontWeight: '700' },
  lockoutBanner: { backgroundColor: '#991B1B', padding: 12 },
  lockoutText: { color: '#FEE2E2', fontSize: 12, fontWeight: '800' },
  offlineBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#1E293B',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#334155',
  },
  rowCenter: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  offlineLabel: { color: '#E2E8F0', fontSize: 12, fontWeight: '700' },
  syncBtn: { backgroundColor: '#F59E0B', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8 },
  syncBtnText: { color: '#0F172A', fontSize: 12, fontWeight: '900' },
  daySwitchRow: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 10,
  },
  daySwitchBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#334155',
    alignItems: 'center',
  },
  daySwitchActive: { backgroundColor: '#0284C7', borderColor: '#38BDF8' },
  daySwitchText: { color: '#94A3B8', fontSize: 12, fontWeight: '800' },
  daySwitchTextActive: { color: '#FFFFFF' },
  previewBanner: { backgroundColor: '#075985', paddingHorizontal: 14, paddingVertical: 8, marginTop: 8 },
  previewBannerText: { color: '#E0F2FE', fontSize: 11, fontWeight: '800' },
  tabRow: { flexDirection: 'row', padding: 12, gap: 10 },
  tabBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: '#1E293B',
    alignItems: 'center',
  },
  tabBtnActive: { backgroundColor: '#22C55E' },
  tabText: { color: '#94A3B8', fontWeight: '800', fontSize: 13 },
  tabTextActive: { color: '#0F172A' },
  bucketWrap: { paddingHorizontal: 14, paddingBottom: 8, gap: 8 },
  progressHeader: { flexDirection: 'row', justifyContent: 'space-between' },
  progressLabel: { color: '#CBD5E1', fontSize: 12, fontWeight: '700' },
  progressTrack: { height: 7, borderRadius: 99, backgroundColor: '#1E293B', overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: '#22C55E', borderRadius: 99 },
  bucketRow: { flexDirection: 'row', gap: 6 },
  bucketPill: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderRadius: 10,
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#334155',
    alignItems: 'center',
  },
  bucketText: { color: '#94A3B8', fontSize: 11, fontWeight: '800', textAlign: 'center' },
  bucketTextActive: { color: '#FFFFFF', fontWeight: '900' },
  filterStatusText: { color: '#94A3B8', fontSize: 11, fontWeight: '700' },
  emptyBucketCard: {
    backgroundColor: '#1E293B',
    borderRadius: 16,
    padding: 24,
    borderWidth: 1,
    borderColor: '#334155',
    alignItems: 'center',
    gap: 8,
  },
  emptyActionRow: { flexDirection: 'row', gap: 8, marginTop: 4, flexWrap: 'wrap', justifyContent: 'center' },
  emptyQuickBtn: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10 },
  emptyQuickBtnText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  emptyBucketTitle: { color: '#F8FAFC', fontSize: 15, fontWeight: '800', textAlign: 'center' },
  emptyBucketSub: { color: '#94A3B8', fontSize: 12, textAlign: 'center' },
  deliveredMeta: { color: '#86EFAC', fontSize: 12, fontWeight: '700' },
  failedMeta: { color: '#FCA5A5', fontSize: 12, fontWeight: '700' },
  list: { padding: 14, gap: 12, paddingBottom: 40 },
  loaderBox: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 12, paddingVertical: 60 },
  loaderText: { color: '#94A3B8', fontSize: 13, fontWeight: '700' },
  darkCard: {
    backgroundColor: '#1E293B',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#334155',
    gap: 8,
  },
  cardTitle: { fontSize: 17, fontWeight: '800', color: '#F8FAFC', marginBottom: 4 },
  loadRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#334155',
  },
  loadName: { color: '#E2E8F0', fontSize: 14, fontWeight: '600' },
  loadQty: { color: '#4ADE80', fontSize: 16, fontWeight: '900' },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  stopTitle: { fontSize: 17, fontWeight: '800', color: '#FFFFFF', flex: 1 },
  reorderBtns: { flexDirection: 'row', gap: 6 },
  miniBtn: { backgroundColor: '#334155', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6 },
  miniBtnText: { color: '#E2E8F0', fontSize: 12, fontWeight: '800' },
  address: { color: '#CBD5E1', fontSize: 13 },
  instr: { color: '#FDE68A', fontSize: 13, fontWeight: '700' },
  itemsBox: { backgroundColor: '#0F172A', borderRadius: 10, padding: 10, gap: 4 },
  itemText: { color: '#F8FAFC', fontSize: 14, fontWeight: '700' },
  bottleText: { color: '#38BDF8', fontSize: 12, fontWeight: '700', marginTop: 2 },
  statusBadge: { fontSize: 11, fontWeight: '900', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, overflow: 'hidden' },
  statusGreen: { backgroundColor: '#166534', color: '#DCFCE7' },
  statusRed: { backgroundColor: '#991B1B', color: '#FEE2E2' },
  statusAmber: { backgroundColor: '#92400E', color: '#FEF3C7' },
  navBtn: { backgroundColor: '#0284C7', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8 },
  navBtnText: { color: '#FFFFFF', fontWeight: '800', fontSize: 12 },
  actionRow: { flexDirection: 'row', gap: 10, marginTop: 4 },
  deliverBtn: {
    flex: 1,
    backgroundColor: '#22C55E',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  disabledBtn: { opacity: 0.4 },
  deliverBtnText: { color: '#0F172A', fontWeight: '900', fontSize: 14 },
  failBtn: {
    flex: 1,
    backgroundColor: '#EF4444',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  failBtnText: { color: '#FFFFFF', fontWeight: '900', fontSize: 14 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'flex-end' },
  modalSheet: {
    backgroundColor: '#1E293B',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    gap: 12,
  },
  modalTitle: { fontSize: 18, fontWeight: '800', color: '#FFFFFF' },
  modalSub: { fontSize: 13, color: '#CBD5E1' },
  proofBtn: {
    flex: 1,
    backgroundColor: '#334155',
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  proofBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 12 },
  stepBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    backgroundColor: '#334155',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepText: { color: '#FFFFFF', fontSize: 18, fontWeight: '800' },
  bottleCount: { color: '#FFFFFF', fontSize: 16, fontWeight: '800', marginHorizontal: 12 },
  cancelBtn: {
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#475569',
    alignItems: 'center',
  },
  cancelText: { color: '#E2E8F0', fontWeight: '700' },
  reasonChoice: {
    backgroundColor: '#334155',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  reasonChoiceText: { color: '#FFFFFF', fontWeight: '800', fontSize: 13 },
});
