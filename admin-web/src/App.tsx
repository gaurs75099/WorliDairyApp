import { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  ClipboardList,
  Package,
  Users,
  Truck,
  Tag,
  MessageSquareWarning,
  Settings,
  LogOut,
  Milk,
} from 'lucide-react';
import { apiFetch, getToken, setToken } from './lib/api';
import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { DemandPage } from './pages/DemandPage';
import { ProductsPage } from './pages/ProductsPage';
import { CustomersPage } from './pages/CustomersPage';
import { RidersPage } from './pages/RidersPage';
import { OffersPage } from './pages/OffersPage';
import { ComplaintsPage } from './pages/ComplaintsPage';
import { SettingsPage } from './pages/SettingsPage';

type TabKey =
  | 'dashboard'
  | 'demand'
  | 'products'
  | 'customers'
  | 'riders'
  | 'offers'
  | 'complaints'
  | 'settings';

const NAV_ITEMS: Array<{ key: TabKey; label: string; icon: typeof LayoutDashboard }> = [
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { key: 'demand', label: 'Demand Sheet', icon: ClipboardList },
  { key: 'products', label: 'Products', icon: Package },
  { key: 'customers', label: 'Customers', icon: Users },
  { key: 'riders', label: 'Riders & Routes', icon: Truck },
  { key: 'offers', label: 'Offers', icon: Tag },
  { key: 'complaints', label: 'Complaints', icon: MessageSquareWarning },
  { key: 'settings', label: 'Settings', icon: Settings },
];

export function App() {
  const [adminUser, setAdminUser] = useState<{ id: string; name: string; email: string | null } | null>(
    null
  );
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [tab, setTab] = useState<TabKey>('dashboard');

  useEffect(() => {
    const token = getToken();
    if (!token) {
      setCheckingAuth(false);
      return;
    }
    apiFetch<{ user: { id: string; name: string; email: string | null; role: string } }>('/auth/me')
      .then((res) => {
        if (res.user.role === 'ADMIN') {
          setAdminUser(res.user);
        } else {
          setToken(null);
        }
      })
      .catch(() => setToken(null))
      .finally(() => setCheckingAuth(false));
  }, []);

  if (checkingAuth) {
    return (
      <div className="min-h-screen flex items-center justify-center text-slate-500">
        Verifying admin session...
      </div>
    );
  }

  if (!adminUser) {
    return <LoginPage onLoggedIn={(u) => setAdminUser(u)} />;
  }

  return (
    <div className="min-h-screen flex bg-[#FBFBF7]">
      {/* Sidebar */}
      <aside className="w-64 bg-white border-r border-slate-200 flex flex-col justify-between shrink-0">
        <div>
          <div className="p-5 border-b border-slate-100 flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#1B6B3A] text-white flex items-center justify-center">
              <Milk className="w-5 h-5" />
            </div>
            <div>
              <div className="font-bold text-slate-900 leading-tight">Worli Dairy</div>
              <div className="text-xs text-slate-500">Operations Admin</div>
            </div>
          </div>

          <nav className="p-3 space-y-1">
            {NAV_ITEMS.map(({ key, label, icon: Icon }) => {
              const active = tab === key;
              return (
                <button
                  key={key}
                  onClick={() => setTab(key)}
                  className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition ${
                    active
                      ? 'bg-emerald-50 text-[#1B6B3A] font-semibold'
                      : 'text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  {label}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="p-4 border-t border-slate-100 space-y-3">
          <div className="text-xs">
            <div className="font-semibold text-slate-800">{adminUser.name}</div>
            <div className="text-slate-500 truncate">{adminUser.email}</div>
          </div>
          <button
            onClick={() => {
              setToken(null);
              setAdminUser(null);
            }}
            className="w-full inline-flex items-center justify-center gap-2 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 p-6 lg:p-8 overflow-y-auto">
        {tab === 'dashboard' && <DashboardPage />}
        {tab === 'demand' && <DemandPage />}
        {tab === 'products' && <ProductsPage />}
        {tab === 'customers' && <CustomersPage />}
        {tab === 'riders' && <RidersPage />}
        {tab === 'offers' && <OffersPage />}
        {tab === 'complaints' && <ComplaintsPage />}
        {tab === 'settings' && <SettingsPage />}
      </main>
    </div>
  );
}
export default App;
