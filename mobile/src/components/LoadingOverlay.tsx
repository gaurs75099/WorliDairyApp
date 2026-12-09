import React, { createContext, useCallback, useContext, useState } from 'react';
import { ActivityIndicator, Modal, StyleSheet, Text, View } from 'react-native';

interface LoadingContextValue {
  isLoading: boolean;
  showLoading: (label?: string) => void;
  hideLoading: () => void;
  withLoading: <T>(label: string, fn: () => Promise<T>) => Promise<T>;
}

const LoadingContext = createContext<LoadingContextValue>({
  isLoading: false,
  showLoading: () => {},
  hideLoading: () => {},
  withLoading: async (_label, fn) => fn(),
});

export function useLoading() {
  return useContext(LoadingContext);
}

export function LoadingProvider({ children }: { children: React.ReactNode }) {
  const [activeCount, setActiveCount] = useState(0);
  const [label, setLabel] = useState('Processing...');

  const showLoading = useCallback((nextLabel = 'Processing...') => {
    setLabel(nextLabel);
    setActiveCount((c) => c + 1);
  }, []);

  const hideLoading = useCallback(() => {
    setActiveCount((c) => Math.max(0, c - 1));
  }, []);

  const withLoading = useCallback(
    async <T,>(nextLabel: string, fn: () => Promise<T>): Promise<T> => {
      showLoading(nextLabel);
      try {
        return await fn();
      } finally {
        hideLoading();
      }
    },
    [showLoading, hideLoading]
  );

  const visible = activeCount > 0;

  return (
    <LoadingContext.Provider value={{ isLoading: visible, showLoading, hideLoading, withLoading }}>
      {children}
      <Modal visible={visible} transparent animationType="fade" statusBarTranslucent>
        <View style={styles.backdrop}>
          <View style={styles.card}>
            <ActivityIndicator size="large" color="#1B6B3A" />
            <Text style={styles.label}>{label}</Text>
          </View>
        </View>
      </Modal>
    </LoadingContext.Provider>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  card: {
    minWidth: 210,
    maxWidth: 320,
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    paddingHorizontal: 24,
    paddingVertical: 20,
    alignItems: 'center',
    gap: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.2,
    shadowRadius: 12,
    elevation: 8,
  },
  label: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0F172A',
    textAlign: 'center',
  },
});
