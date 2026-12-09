import React, { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ErrorBoundary } from './src/components/ErrorBoundary';
import { LoadingProvider } from './src/components/LoadingOverlay';
import { ToastProvider, useToast } from './src/components/Toast';
import { apiRequest, getAuthToken, setAuthToken } from './src/services/api';
import { AuthUser, LoginScreen } from './src/screens/LoginScreen';
import { ConsumerShell } from './src/screens/consumer/ConsumerShell';
import { RiderShell } from './src/screens/rider/RiderShell';

function AppRoot() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checking, setChecking] = useState(true);
  const { showToast } = useToast();

  useEffect(() => {
    (async () => {
      try {
        const token = await getAuthToken();
        if (token) {
          const res = await apiRequest<{ user: AuthUser }>('/auth/me');
          setUser(res.user);
        }
      } catch {
        await setAuthToken(null);
      } finally {
        setChecking(false);
      }
    })();
  }, []);

  async function handleLogout() {
    await setAuthToken(null);
    setUser(null);
    showToast('Signed out successfully.', 'info');
  }

  function handleLoginSuccess(loggedInUser: AuthUser) {
    setUser(loggedInUser);
    showToast(`Welcome, ${loggedInUser.name}!`, 'success');
  }

  if (checking) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color="#1B6B3A" />
        <Text style={styles.loadingText}>Starting Worli Dairy...</Text>
      </View>
    );
  }

  if (!user) {
    return (
      <>
        <StatusBar style="dark" />
        <LoginScreen onLoginSuccess={handleLoginSuccess} />
      </>
    );
  }

  if (user.role === 'RIDER') {
    return (
      <>
        <StatusBar style="light" />
        <RiderShell user={user} onLogout={handleLogout} />
      </>
    );
  }

  return (
    <>
      <StatusBar style="dark" />
      <ConsumerShell user={user} onLogout={handleLogout} />
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <SafeAreaProvider>
        <ToastProvider>
          <LoadingProvider>
            <AppRoot />
          </LoadingProvider>
        </ToastProvider>
      </SafeAreaProvider>
    </ErrorBoundary>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#FBFBF7',
    gap: 10,
  },
  loadingText: { fontSize: 13, color: '#64748B' },
});
