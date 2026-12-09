import React, { useEffect, useState } from 'react';
import { Plus, Edit3, CheckCircle, XCircle } from 'lucide-react';
import { useToast } from '../components/Toast';
import { apiFetch, formatINR } from '../lib/api';

interface Product {
  id: string;
  name: string;
  unit: string;
  pricePaise: number;
  category: 'MILK' | 'CURD' | 'PANEER' | 'GHEE' | 'BUTTER' | 'BUTTERMILK';
  description: string | null;
  usesGlassBottle: boolean;
  isActive: boolean;
}

const CATEGORIES = ['MILK', 'CURD', 'PANEER', 'GHEE', 'BUTTER', 'BUTTERMILK'] as const;

export function ProductsPage() {
  const { showToast } = useToast();
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);

  const [name, setName] = useState('');
  const [unit, setUnit] = useState('500 ml');
  const [priceRupees, setPriceRupees] = useState('60');
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>('MILK');
  const [description, setDescription] = useState('');
  const [usesGlassBottle, setUsesGlassBottle] = useState(false);
  const [saving, setSaving] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const res = await apiFetch<{ products: Product[] }>('/admin/products');
      setProducts(res.products);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  function openCreate() {
    setEditing(null);
    setName('');
    setUnit('500 ml');
    setPriceRupees('60');
    setCategory('MILK');
    setDescription('');
    setUsesGlassBottle(false);
    setModalOpen(true);
  }

  function openEdit(p: Product) {
    setEditing(p);
    setName(p.name);
    setUnit(p.unit);
    setPriceRupees(String(p.pricePaise / 100));
    setCategory(p.category);
    setDescription(p.description ?? '');
    setUsesGlassBottle(p.usesGlassBottle);
    setModalOpen(true);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const pricePaise = Math.round(Number(priceRupees) * 100);
      if (editing) {
        await apiFetch(`/admin/products/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ name, unit, pricePaise, category, description, usesGlassBottle }),
        });
        showToast(`Updated "${name}" successfully.`, 'success');
      } else {
        await apiFetch('/admin/products', {
          method: 'POST',
          body: JSON.stringify({ name, unit, pricePaise, category, description, usesGlassBottle }),
        });
        showToast(`Added product "${name}" to catalogue.`, 'success');
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save product', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive(p: Product) {
    try {
      await apiFetch(`/admin/products/${p.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !p.isActive }),
      });
      showToast(`${p.name} marked ${!p.isActive ? 'Active' : 'Inactive'}.`, 'info');
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update product status', 'error');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Dairy Catalogue</h2>
          <p className="text-sm text-slate-500">Add products, set prices, or mark items active/inactive.</p>
        </div>
        <button
          onClick={openCreate}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#1B6B3A] hover:bg-[#15552E] text-white text-sm font-semibold"
        >
          <Plus className="w-4 h-4" />
          Add Product
        </button>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-slate-500">Loading products...</div>
        ) : (
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold uppercase text-slate-500">
                <th className="py-3.5 px-5">Product</th>
                <th className="py-3.5 px-5">Category</th>
                <th className="py-3.5 px-5">Unit</th>
                <th className="py-3.5 px-5">Price</th>
                <th className="py-3.5 px-5">Glass Bottle</th>
                <th className="py-3.5 px-5">Status</th>
                <th className="py-3.5 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {products.map((p) => (
                <tr key={p.id} className={!p.isActive ? 'opacity-60 bg-slate-50/50' : ''}>
                  <td className="py-3.5 px-5">
                    <div className="font-semibold text-slate-900">{p.name}</div>
                    {p.description && <div className="text-xs text-slate-500">{p.description}</div>}
                  </td>
                  <td className="py-3.5 px-5">
                    <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-800">
                      {p.category}
                    </span>
                  </td>
                  <td className="py-3.5 px-5 text-slate-600">{p.unit}</td>
                  <td className="py-3.5 px-5 font-bold text-slate-900">{formatINR(p.pricePaise)}</td>
                  <td className="py-3.5 px-5 text-slate-600">{p.usesGlassBottle ? 'Yes (Returnable)' : 'No'}</td>
                  <td className="py-3.5 px-5">
                    <button
                      onClick={() => toggleActive(p)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold ${
                        p.isActive ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700'
                      }`}
                    >
                      {p.isActive ? <CheckCircle className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
                      {p.isActive ? 'Active' : 'Inactive'}
                    </button>
                  </td>
                  <td className="py-3.5 px-5 text-right">
                    <button
                      onClick={() => openEdit(p)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      Edit
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleSave}
            className="w-full max-w-md bg-white rounded-2xl p-6 space-y-4 shadow-xl"
          >
            <h3 className="text-lg font-bold text-slate-900">
              {editing ? 'Edit Product' : 'New Dairy Product'}
            </h3>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Product Name</label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Unit</label>
                <input
                  value={unit}
                  onChange={(e) => setUnit(e.target.value)}
                  required
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Price (₹)</label>
                <input
                  type="number"
                  step="0.5"
                  min="1"
                  value={priceRupees}
                  onChange={(e) => setPriceRupees(e.target.value)}
                  required
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Category</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as (typeof CATEGORIES)[number])}
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm bg-white"
              >
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Description</label>
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"
              />
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={usesGlassBottle}
                onChange={(e) => setUsesGlassBottle(e.target.checked)}
              />
              Delivered in returnable glass bottle
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-xl bg-[#1B6B3A] text-white text-sm font-semibold"
              >
                {saving ? 'Saving...' : 'Save Product'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
