import { useState, useEffect } from 'react';
import { customersAPI } from '../../api';
import ClickableImage from '../../components/common/ClickableImage';
import Pagination from '../../components/common/Pagination';
import { useAuth } from '../../context/AuthContext';
import toast from 'react-hot-toast';
import { formatSize, formatColor } from '../../utils/variantFormat';
import { useTranslation } from '../../i18n/i18nContext';
import '../products/Products.css';

export default function CustomersPage() {
  const [customers, setCustomers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ phone: '', name: '', notes: '' });
  const [editingId, setEditingId] = useState(null);
  const [search, setSearch] = useState('');
  const [detail, setDetail] = useState(null);
  const [pagination, setPagination] = useState({ page: 1, limit: 50, total: 0, totalPages: 1 });
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(50);
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('sales', 'write');
  const { t, locale } = useTranslation();

  // Server-side search and paging: the customer book grows without bound, so the browser
  // holds one page. Debounced so typing a name is one request, not one per letter.
  useEffect(() => {
    const id = setTimeout(() => fetchCustomers(), 300);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, page, limit]);

  const fetchCustomers = async () => {
    try {
      setLoading(true);
      const params = { page, limit };
      if (search) params.search = search;
      const { data } = await customersAPI.list(params);
      setCustomers(data.data);
      if (data.pagination) setPagination(data.pagination);
    } catch { toast.error('Failed to load'); }
    finally { setLoading(false); }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    try {
      if (editingId) { await customersAPI.update(editingId, form); toast.success('Updated'); }
      else { await customersAPI.create(form); toast.success('Created'); }
      setShowForm(false); setEditingId(null);
      setForm({ phone: '', name: '', notes: '' });
      fetchCustomers();
    } catch (err) { toast.error(err.response?.data?.message || 'Failed'); }
  };

  const openDetail = async (id) => {
    try { const { data } = await customersAPI.getById(id); setDetail(data.data); }
    catch { toast.error('Failed'); }
  };

  // Typing resets to the first page — page 3 of the old search is meaningless under a
  // new one. The debounced effect above does the fetch.
  const handleSearch = (e) => { e.preventDefault(); setPage(1); fetchCustomers(); };
  const onSearchChange = (v) => { setSearch(v); setPage(1); };

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">{t('customers.title')}</h1>
        {canWrite && <button className="btn btn-primary" onClick={() => { setEditingId(null); setForm({ phone: '', name: '', notes: '' }); setShowForm(true); }}>{`+ ${t('customers.add_customer')}`}</button>}
      </div>

      {/* Search */}
      <form onSubmit={handleSearch} className="card" style={{ marginBottom: 'var(--spacing-lg)', display: 'flex', gap: 'var(--spacing-sm)', alignItems: 'flex-end' }}>
        <div className="form-group" style={{ flex: 1 }}>
          <label className="form-label">{t('customers.search_placeholder')}</label>
          <input className="form-input" data-testid="customer-search" value={search} placeholder={t('customers.search_placeholder')} onChange={(e) => onSearchChange(e.target.value)} />
        </div>
        <button type="submit" className="btn btn-secondary">{t('common.search')}</button>
      </form>

      {/* Create/Edit Modal */}
      {showForm && (
        <div className="modal-overlay" onClick={() => setShowForm(false)}>
          <div className="modal-content card" onClick={(e) => e.stopPropagation()}>
            <h2 style={{ marginBottom: 'var(--spacing-lg)' }}>{editingId ? t('common.edit') : t('common.create')} {t('sidebar.customers')}</h2>
            <form onSubmit={handleSubmit} className="product-form">
              <div className="form-row">
                <div className="form-group"><label className="form-label">{`${t('common.phone')} *`}</label>
                  <input className="form-input" required value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></div>
                <div className="form-group"><label className="form-label">{t('common.name')}</label>
                  <input className="form-input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
              </div>
              <div className="form-group"><label className="form-label">{t('common.notes')}</label>
                <textarea className="form-input" rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></div>
              <div className="form-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setShowForm(false)}>{t('common.cancel')}</button>
                <button type="submit" className="btn btn-primary">{editingId ? t('common.update') : t('common.create')}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Detail Modal */}
      {detail && (
        <div className="modal-overlay" onClick={() => setDetail(null)}>
          <div className="modal-content card" style={{ maxWidth: 700, maxHeight: '85vh', overflow: 'auto' }} onClick={(e) => e.stopPropagation()}>
            <h2>{detail.name || 'Unknown'}</h2>
            <p style={{ color: 'var(--color-text-secondary)' }}>{`${t('common.phone')}:`} <strong>{detail.phone}</strong></p>

            {/* DOES THIS PERSON OWE US ANYTHING — ABOVE THE HISTORY, NOT INSIDE IT.
                It is the first question asked when a customer walks back in, and until
                now the only screen that could answer it was the POS, after you had
                already selected them. The history below lists sale totals, which say
                nothing about what was actually paid. */}
            {detail.balance?.outstanding > 0 ? (
              <div
                data-testid="customer-owes"
                style={{
                  display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 8,
                  padding: 'var(--spacing-md)', marginBottom: 'var(--spacing-lg)',
                  borderRadius: 'var(--radius-md)',
                  background: 'rgba(220, 38, 38, 0.10)',
                  border: '1px solid var(--color-danger)',
                }}
              >
                <span style={{ color: 'var(--color-danger)', fontWeight: 700 }}>{t('customers.owes')}</span>
                <strong style={{ color: 'var(--color-danger)', fontSize: '1.3em' }}>
                  {detail.balance.outstanding.toLocaleString()} {t('common.currency')}
                </strong>
                <span style={{ color: 'var(--color-text-secondary)', fontSize: '0.9em' }}>
                  {t('customers.owes_across', { count: detail.balance.unpaid_count })}
                </span>
              </div>
            ) : (
              <p data-testid="customer-settled"
                style={{ color: 'var(--color-text-muted)', marginBottom: 'var(--spacing-lg)' }}>
                {t('customers.settled')}
              </p>
            )}

            <h3 style={{ marginBottom: 'var(--spacing-sm)' }}>{t('customers.total_purchases')} ({detail.sales?.length || 0})</h3>
            {detail.sales?.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacing-md)' }}>
                {detail.sales.map((s) => (
                  <div key={s.id} className="card" style={{ padding: 'var(--spacing-md)', border: '1px solid var(--color-border)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--spacing-sm)' }}>
                      <div>
                        <strong>{s.sale_number}</strong>
                        <span style={{ color: 'var(--color-text-muted)', marginInlineStart: 8, fontSize: '0.85em' }}>{s.store_name}</span>
                      </div>
                      <div style={{ textAlign: 'end' }}>
                        <strong>{parseFloat(s.final_amount).toLocaleString()} {t('common.currency')}</strong>
                        {/* WHICH sale is short, not just that something is. A customer
                            with eleven receipts and one unpaid needs to be pointed at
                            the one, and a part-payment has to show as a part-payment
                            rather than as nothing at all. */}
                        {s.due > 0.01 && (
                          <div data-testid="sale-due"
                            style={{ color: 'var(--color-danger)', fontSize: '0.8em', fontWeight: 600 }}>
                            {t('customers.due')}: {s.due.toLocaleString()} {t('common.currency')}
                            {s.paid > 0 && ` (${t('customers.paid')} ${s.paid.toLocaleString()})`}
                          </div>
                        )}
                        <div style={{ color: 'var(--color-text-muted)', fontSize: '0.8em' }}>{new Date(s.created_at).toLocaleDateString()}</div>
                      </div>
                    </div>
                    {s.items?.length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {s.items.map((item) => (
                          <div key={item.id} style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-sm)', padding: '6px 0', borderTop: '1px solid var(--color-border)', opacity: item.is_returned ? 0.5 : 1 }}>
                            {item.color_image_url ? (
                              <ClickableImage
                                src={item.color_image_url}
                                thumbSrc={item.color_image_thumb_url}
                                alt={formatColor(item) || item.product_name}
                                style={{ width: 44, height: 44, borderRadius: 6, objectFit: 'cover' }}
                              />
                            ) : (
                              <div style={{ width: 44, height: 44, borderRadius: 6, background: item.hex_code || 'var(--color-bg-secondary)', border: '1px solid var(--color-border)', flexShrink: 0 }} />
                            )}
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontWeight: 600, fontSize: '0.9em' }}>{item.brand} {item.product_name}</div>
                              <div style={{ color: 'var(--color-text-muted)', fontSize: '0.8em' }}>
                                {[item.product_code, formatColor(item), formatSize(item, locale)].filter(Boolean).join(' • ')}
                                {item.is_returned && <span style={{ color: 'var(--color-danger)', marginInlineStart: 6 }}>({t('common.returned')})</span>}
                              </div>
                            </div>
                            <div style={{ fontWeight: 600, fontSize: '0.9em', whiteSpace: 'nowrap' }}>
                              {parseFloat(item.sale_price).toLocaleString()} {t('common.currency')}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : <p style={{ color: 'var(--color-text-muted)' }}>{t('customers.no_customers')}</p>}
          </div>
        </div>
      )}

      {/* Table */}
      {loading ? <div className="loading-screen"><div className="spinner" /></div> : (
        <div className="table-container">
          <table className="table">
            <thead><tr><th>{t('common.phone')}</th><th>{t('common.name')}</th><th>{t('customers.owes')}</th><th>{t('common.notes')}</th><th>{t('common.actions')}</th></tr></thead>
            <tbody>
              {customers.length === 0 ? (
                <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--color-text-muted)' }}>{t('customers.no_customers')}</td></tr>
              ) : customers.map((c) => (
                <tr key={c.id} className="product-row" onClick={() => openDetail(c.id)}>
                  <td><strong>{c.phone}</strong></td>
                  <td>{c.name || '—'}</td>
                  {/* WHO OWES ME MONEY, READ OFF THE BOOK.
                      Without this the question could only be answered by opening every
                      profile in turn, which on a real customer list means it never gets
                      asked. A dash rather than "0" for the settled majority, so the few
                      that matter are what the eye lands on. */}
                  <td data-testid="customer-row-owes">
                    {Number(c.outstanding) > 0.01 ? (
                      <strong style={{ color: 'var(--color-danger)', whiteSpace: 'nowrap' }}>
                        {Number(c.outstanding).toLocaleString()} {t('common.currency')}
                      </strong>
                    ) : <span style={{ color: 'var(--color-text-muted)' }}>—</span>}
                  </td>
                  <td style={{ color: 'var(--color-text-muted)', maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.notes || '—'}</td>
                  <td>{canWrite && <button className="btn btn-sm btn-secondary" onClick={(e) => {
                    e.stopPropagation(); setForm({ phone: c.phone, name: c.name || '', notes: c.notes || '' }); setEditingId(c.id); setShowForm(true);
                  }}>{t('common.edit')}</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pagination
            pagination={pagination}
            onPage={setPage}
            onLimit={(n) => { setLimit(n); setPage(1); }}
          />
        </div>
      )}
    </div>
  );
}
