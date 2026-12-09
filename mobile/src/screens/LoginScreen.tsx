import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLoading } from '../components/LoadingOverlay';
import { useToast } from '../components/Toast';
import { apiRequest, getApiBaseUrl, setApiBaseUrl, setAuthToken } from '../services/api';

export interface AuthUser {
  id: string;
  phone: string;
  name: string;
  role: 'CONSUMER' | 'RIDER' | 'ADMIN';
  address?: string | null;
}

interface Props {
  onLoginSuccess: (user: AuthUser) => void;
}

const DEMO_ACCOUNTS = [
  { label: 'Consumer (Active)', phone: '9876543210', sub: 'Streak 6d · ₹850 wallet' },
  { label: 'Consumer (New)', phone: '9876543211', sub: 'No subscription yet' },
  { label: 'Rider 1 (Ramesh)', phone: '9876543220', sub: 'Zone A route assigned' },
  { label: 'Rider 2 (Suresh)', phone: '9876543221', sub: 'Zone B route assigned' },
];

export function LoginScreen({ onLoginSuccess }: Props) {
  const insets = useSafeAreaInsets();
  const { showToast } = useToast();
  const { withLoading } = useLoading();
  const [phone, setPhone] = useState('9876543210');
  const [otp, setOtp] = useState('123456');
  const [name, setName] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [isExisting, setIsExisting] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showServerBox, setShowServerBox] = useState(false);
  const [serverUrl, setServerUrl] = useState('');
  const [serverSaved, setServerSaved] = useState(false);

  useEffect(() => {
    getApiBaseUrl().then(setServerUrl);
  }, []);

  async function handleRequestOtp() {
    setError(null);
    const cleanedPhone = phone.replace(/\D/g, '');
    if (cleanedPhone.length !== 10) {
      setError('Please enter a valid 10-digit Indian mobile number.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ isExistingUser: boolean }>('/auth/request-otp', {
        method: 'POST',
        body: JSON.stringify({ phone: cleanedPhone }),
      });
      setPhone(cleanedPhone);
      setIsExisting(res.isExistingUser);
      setOtpSent(true);
      showToast(`Mock OTP sent to ${cleanedPhone}. Use 123456.`, 'info');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to request OTP');
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyOtp(overridePhone?: string) {
    const rawPhone = overridePhone ?? phone;
    const targetPhone = rawPhone.replace(/\D/g, '');
    setError(null);
    if (targetPhone.length !== 10) {
      setError('Please enter a valid 10-digit mobile number.');
      return;
    }
    if (!overridePhone) {
      const cleanOtp = otp.trim();
      if (!/^\d{6}$/.test(cleanOtp)) {
        setError('Please enter a valid 6-digit OTP (use 123456).');
        return;
      }
      if (!isExisting && name.trim().length < 2) {
        setError('Please enter your full name (at least 2 characters).');
        return;
      }
    }
    setLoading(true);
    try {
      await withLoading('Signing in...', async () => {
        const res = await apiRequest<{ token: string; user: AuthUser }>('/auth/verify-otp', {
          method: 'POST',
          body: JSON.stringify({
            phone: targetPhone,
            otp: overridePhone ? '123456' : otp.trim(),
            ...(name.trim() ? { name: name.trim() } : {}),
          }),
        });
        await setAuthToken(res.token);
        onLoginSuccess(res.user);
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid OTP';
      setError(msg);
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }

  async function handleSaveServerUrl() {
    const cleaned = await setApiBaseUrl(serverUrl);
    setServerUrl(cleaned);
    setServerSaved(true);
    showToast(`Server URL updated to ${cleaned}`, 'success');
    setTimeout(() => setServerSaved(false), 2000);
  }

  const topPad =
    Math.max(insets.top, Platform.OS === 'android' ? (RNStatusBar.currentHeight ?? 24) : 12) + 20;

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerStyle={[
          styles.container,
          { paddingTop: topPad, paddingBottom: Math.max(insets.bottom, 24) + 20 },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.brandBox}>
          <View style={styles.logoCircle}>
            <Text style={styles.logoText}>🥛</Text>
          </View>
          <Text style={styles.title}>Worli Dairy</Text>
          <Text style={styles.subtitle}>Fresh Morning Milk &amp; Dairy · 5:00 – 7:00 AM IST</Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.label}>Phone Number</Text>
          <TextInput
            value={phone}
            onChangeText={(v) => {
              setPhone(v);
              setOtpSent(false);
            }}
            keyboardType="phone-pad"
            placeholder="10-digit mobile number"
            style={styles.input}
            maxLength={12}
          />

          {otpSent && !isExisting && (
            <>
              <Text style={styles.label}>Your Name (New Account)</Text>
              <TextInput
                value={name}
                onChangeText={setName}
                placeholder="e.g. Rohan Kumar"
                style={styles.input}
              />
            </>
          )}

          {otpSent && (
            <>
              <Text style={styles.label}>Mock OTP (Use 123456)</Text>
              <TextInput
                value={otp}
                onChangeText={setOtp}
                keyboardType="number-pad"
                placeholder="123456"
                style={styles.input}
                maxLength={6}
              />
            </>
          )}

          {error && <Text style={styles.errorText}>{error}</Text>}

          {!otpSent ? (
            <TouchableOpacity
              style={styles.primaryBtn}
              onPress={handleRequestOtp}
              disabled={loading}
            >
              {loading ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.primaryBtnText}>Send OTP</Text>
              )}
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              style={styles.primaryBtn}
              onPress={() => handleVerifyOtp()}
              disabled={loading}
            >
              {loading ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.primaryBtnText}>Verify &amp; Sign In</Text>
              )}
            </TouchableOpacity>
          )}
        </View>

        <View style={styles.demoSection}>
          <Text style={styles.demoHeading}>Quick Reviewer Logins (OTP: 123456)</Text>
          <View style={styles.demoGrid}>
            {DEMO_ACCOUNTS.map((acc) => (
              <TouchableOpacity
                key={acc.phone}
                style={styles.demoChip}
                onPress={() => {
                  setPhone(acc.phone);
                  setOtp('123456');
                  handleVerifyOtp(acc.phone);
                }}
              >
                <Text style={styles.demoChipTitle}>{acc.label}</Text>
                <Text style={styles.demoChipSub}>{acc.phone} · {acc.sub}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        <TouchableOpacity
          onPress={() => setShowServerBox((s) => !s)}
          style={styles.serverToggle}
        >
          <Text style={styles.serverToggleText}>
            {showServerBox ? 'Hide Backend Server URL' : 'Configure Backend Server URL'}
          </Text>
        </TouchableOpacity>

        {showServerBox && (
          <View style={styles.card}>
            <Text style={styles.label}>Backend API Base URL</Text>
            <TextInput
              value={serverUrl}
              onChangeText={setServerUrl}
              autoCapitalize="none"
              placeholder="http://localhost:4000/api"
              style={styles.input}
            />
            <TouchableOpacity style={styles.secondaryBtn} onPress={handleSaveServerUrl}>
              <Text style={styles.secondaryBtnText}>
                {serverSaved ? 'Saved!' : 'Save API URL'}
              </Text>
            </TouchableOpacity>
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: '#FBFBF7' },
  container: { padding: 20, paddingTop: 48, paddingBottom: 40 },
  brandBox: { alignItems: 'center', marginBottom: 24 },
  logoCircle: {
    width: 64,
    height: 64,
    borderRadius: 20,
    backgroundColor: '#1B6B3A',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
  },
  logoText: { fontSize: 30 },
  title: { fontSize: 26, fontWeight: '800', color: '#0F172A' },
  subtitle: { fontSize: 13, color: '#64748B', marginTop: 4 },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 18,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 18,
  },
  label: { fontSize: 12, fontWeight: '700', color: '#475569', marginBottom: 6, marginTop: 6 },
  input: {
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 15,
    color: '#0F172A',
    backgroundColor: '#F8FAFC',
    marginBottom: 10,
  },
  errorText: { color: '#DC2626', fontSize: 13, marginBottom: 10, fontWeight: '600' },
  primaryBtn: {
    backgroundColor: '#1B6B3A',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 4,
  },
  primaryBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  secondaryBtn: {
    backgroundColor: '#E7F5EC',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  secondaryBtnText: { color: '#1B6B3A', fontWeight: '700', fontSize: 13 },
  demoSection: { marginBottom: 16 },
  demoHeading: { fontSize: 12, fontWeight: '700', color: '#64748B', marginBottom: 8 },
  demoGrid: { gap: 8 },
  demoChip: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#D1FAE5',
    borderRadius: 12,
    padding: 12,
  },
  demoChipTitle: { fontSize: 14, fontWeight: '700', color: '#1B6B3A' },
  demoChipSub: { fontSize: 12, color: '#64748B', marginTop: 2 },
  serverToggle: { alignItems: 'center', paddingVertical: 8 },
  serverToggleText: { fontSize: 12, color: '#64748B', textDecorationLine: 'underline' },
});
