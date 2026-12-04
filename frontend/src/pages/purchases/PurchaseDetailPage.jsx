import { useState, useEffect, useMemo, useRef, lazy, Suspense } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { purchasesAPI, productsAPI, storesAPI, suppliersAPI, boxTemplatesAPI } from '../../api';
import { useAuth } from '../../context/AuthContext';
import toast from 'react-hot-toast';
import { formatSize, compareSize, formatColor } from '../../utils/variantFormat';
import { today } from '../../utils/dates';
import useProductCategory from '../../hooks/useProductCategory';
import useIsNarrow from '../../hooks/useIsNarrow';
import QuantityStepper from '../../components/common/QuantityStepper';
import SizeValueInput from '../../components/catalog/SizeValueInput';
import SizeRunPicker from '../../components/catalog/SizeRunPicker';
import SearchableSelect from '../../components/common/SearchableSelect';
import ColorThumb from '../../components/catalog/ColorThumb';
import ImageViewerModal from '../../components/common/ImageViewerModal';
import { useTranslation } from '../../i18n/i18nContext';
import useQueueOffer from '../../hooks/useQueueOffer';
import '../products/Products.css';

const PrintLabelsModal = lazy(() => import('../../components/barcode/PrintLabelsModal'));
const ReceivedStockLabelFlow = lazy(() => import('../../components/barcode/ReceivedStockLabelFlow'));

export default function PurchaseDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission, filterStores } = useAuth();
  const canWrite = hasPermission('purchases', 'write');
  const { t, locale } = useTranslation();
  // Drives the tappable quantity stepper in the box-items rows; see that cell.
  const isNarrow = useIsNarrow();

  const [invoice, setInvoice] = useState(null);
  const [products, setProducts] = useState([]);
  const [stores, setStores] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('boxes');
  const fileInputRef = useRef(null);

  // Box form
  const [showBoxForm, setShowBoxForm] = useState(false);
  const [boxForm, setBoxForm] = useState({
    product_id: '', product_color_id: '', box_cost: '', total_items: '', destination_store_id: '', notes: '',
  });


  // Box items form
  const [editingBoxId, setEditingBoxId] = useState(null);
  // Box whose labels are being printed.
  const [labelBoxId, setLabelBoxId] = useState(null);
  // Box just completed, offered to the print queue. Separate state because the two are
  // different offers: one prints now, the other remembers for later.
  const [queueBoxId, setQueueBoxId] = useState(null);
  const { canQueue, shouldOffer } = useQueueOffer();
  const [boxItems, setBoxItems] = useState([{ size_eu: '', size_us: '', size_uk: '', size_cm: '', quantity: '' }]);

  // Payment form
  const [showPaymentForm, setShowPaymentForm] = useState(false);
  const [paymentForm, setPaymentForm] = useState({
    total_amount: '', payment_method: 'cash', payment_date: today(), reference_no: '', notes: '',
  });

  // Edit Invoice Form
  const [showEditInvoice, setShowEditInvoice] = useState(false);
  const [editInvoiceForm, setEditInvoiceForm] = useState({
    total_amount: '', discount_amount: '', invoice_date: '', notes: ''
  });

  // View Image Modal
  const [viewerImage, setViewerImage] = useState(null);

  // Box Templates
  const [templates, setTemplates] = useState([]);
  const [showSaveTemplate, setShowSaveTemplate] = useState(false);
  const [saveTemplateName, setSaveTemplateName] = useState('');

  useEffect(() => { fetchAll(); }, [id]);

  const fetchAll = async () => {
    try {
      setLoading(true);
      const [inv, prods, strs, tmpls] = await Promise.all([
        purchasesAPI.getInvoice(id),
        productsAPI.list(),
        storesAPI.list(),
        boxTemplatesAPI.list(),
      ]);
      setInvoice(inv.data.data);
      setProducts(prods.data.data);
      setStores(filterStores(strs.data.data));
      setTemplates(tmpls.data.data);
    } catch {
      toast.error(t('purchases.failed_to_load'));
      navigate('/purchases');
    } finally { setLoading(false); }
  };

  // --- Apply template: convert template items → colorGroups + auto-map colors ---
  const applyTemplate = (templateId, currentColorOptions) => {
    const tmpl = templates.find(t => t.id === templateId);
    if (!tmpl) return;

    // Group template items by color_label
    const labelMap = {};
    tmpl.items.forEach(item => {
      const label = item.color_label || '__default__';
      if (!labelMap[label]) labelMap[label] = [];
      labelMap[label].push({ size_eu: item.size, size_us: '', size_uk: '', size_cm: '', quantity: String(item.quantity) });
    });

    // Smart auto-map: try to match color_label to a product color by name
    const groups = Object.entries(labelMap).map(([label, sizes]) => {
      let color_id = '';
      if (label !== '__default__' && currentColorOptions.length > 0) {
        const match = currentColorOptions.find(c =>
          c.color_name.toLowerCase() === label.toLowerCase()
        );
        if (match) color_id = match.id;
      }
      return { color_id, sizes };
    });

    setColorGroups(groups);

    // Auto-calc total_items
    const total = tmpl.items.reduce((sum, i) => sum + i.quantity, 0);
    setBoxForm(prev => ({ ...prev, total_items: String(total) }));

    toast.success(`${tmpl.name} (${total} ${t('common.items')})`);
  };

  // --- Save current colorGroups as a new template ---
  const handleSaveAsTemplate = async () => {
    if (!saveTemplateName.trim()) { toast.error(t('common.error')); return; }
    try {
      const items = colorGroups.flatMap(group => {
        const colorObj = editingCategory.colors.find(c => c.id === group.color_id);
        const colorLabel = colorObj ? colorObj.color_name : '';
        return group.sizes.filter(s => s.size_eu && s.quantity).map(s => ({
          size: s.size_eu,
          quantity: parseInt(s.quantity),
          color_label: colorLabel || null,
        }));
      });
      if (items.length === 0) { toast.error(t('common.error')); return; }

      const productId = editBoxDetails?.product_id || boxForm?.product_id || null;
      await boxTemplatesAPI.create({
        name: saveTemplateName.trim(),
        product_id: productId || null,
        items,
      });
      toast.success(t('common.success'));
      setShowSaveTemplate(false);
      setSaveTemplateName('');
      // Refresh templates list
      const { data } = await boxTemplatesAPI.list();
      setTemplates(data.data);
    } catch (err) {
      toast.error(err.response?.data?.message || t('common.error'));
    }
  };

  // --- Load colors when product changes ---
  const handleProductChange = async (productId) => {
    loadSuggestion(productId, { prefillForm: true });
    setBoxForm({ ...boxForm, product_id: productId });
    // The colours arrive from useProductCategory(boxForm.product_id) alongside the size
    // list, so there is nothing to load here beyond clearing what was typed.
    setColorGroups([{ color_id: '', sizes: [{ size_eu: '', size_us: '', size_uk: '', size_cm: '', quantity: '' }] }]);
  };

  // --- Add Box ---
  const handleAddBox = async (e) => {
    e.preventDefault();
    try {
      // Input Validation
      const totalItemsEntered = colorGroups.reduce((acc, g) => 
        acc + g.sizes.reduce((sum, s) => sum + (parseInt(s.quantity) || 0), 0)
      , 0);

      const payload = {
        ...boxForm,
        product_id: boxForm.product_id || null,
        destination_store_id: boxForm.destination_store_id || null,
        // The box price is what was typed. `cost_per_item` is the server's to
        // derive, so that one definition of it exists rather than two that drift.
        box_cost: parseFloat(boxForm.box_cost),
        total_items: totalItemsEntered > 0 ? totalItemsEntered : parseInt(boxForm.total_items),
      };

      // 1. Create the box
      const res = await purchasesAPI.addBox(id, payload);
      const newBox = res.data.data;

      // 2. Attach items if provided
      if (totalItemsEntered > 0 && newBox.product_id) {
        const itemsToSave = colorGroups.flatMap(group => 
          group.sizes.filter(s => s.size_eu && s.quantity).map(s => ({
            product_color_id: group.color_id || null,
            size_eu: s.size_eu,
            size_us: s.size_us || null,
            size_uk: s.size_uk || null,
            size_cm: s.size_cm !== '' ? parseFloat(s.size_cm) : null,
            quantity: parseInt(s.quantity),
          }))
        );
        if (itemsToSave.length > 0) {
          await purchasesAPI.setBoxItems(newBox.id, itemsToSave);
        }
      }

      toast.success(t('common.success'));
      setShowBoxForm(false);
      setBoxForm({ product_id: '', box_cost: '', total_items: '', destination_store_id: '', notes: '' });
      setColorGroups([{ color_id: '', sizes: [{ size_eu: '', size_us: '', size_uk: '', size_cm: '', quantity: '' }] }]);
      fetchAll();
    } catch (err) {
      toast.error(err.response?.data?.message || t('common.error'));
    }
  };

  // --- Delete Box ---
  const handleDeleteBox = async (boxId) => {
    if (!confirm(t('common.are_you_sure'))) return;
    try {
      await purchasesAPI.deleteBox(boxId);
      toast.success(t('common.success'));
      fetchAll();
    } catch (err) {
      toast.error(err.response?.data?.message || t('common.error'));
    }
  };

  // --- Set Box Items & Details ---
  const [editBoxDetails, setEditBoxDetails] = useState({ product_id: '', destination_store_id: '' });
  const [colorGroups, setColorGroups] = useState([]);

  /**
   * What one pair comes to, shown while the box price is being typed.
   *
   * Four decimal places, because the point of entering the box price is that the
   * division is usually not exact — 1000 across twelve is 83.3333, and showing 83.33
   * here would be the very rounding this screen exists to avoid. The pairs themselves
   * are costed by the server, which spreads the box price to the piastre so they add
   * back up to what was paid.
   *
   * Null rather than zero when either figure is missing: "—" says nothing is known
   * yet, where "0.00" would look like an answer.
   */
  const perItemPreview = useMemo(() => {
    const cost = parseFloat(boxForm.box_cost);
    const typed = colorGroups.reduce((acc, g) => (
      acc + g.sizes.reduce((sum, sz) => sum + (parseInt(sz.quantity, 10) || 0), 0)
    ), 0);
    const qty = typed > 0 ? typed : parseInt(boxForm.total_items, 10);
    if (!Number.isFinite(cost) || !Number.isFinite(qty) || qty <= 0) return null;
    const per = cost / qty;
    // Trailing zeros dropped: 50 reads better than 50.0000, and 83.3333 still shows
    // every place that matters.
    return String(Number(per.toFixed(4)));
  }, [boxForm.box_cost, boxForm.total_items, colorGroups]);

  // Which colour the size-run picker is adding to.
  const [boxGenColor, setBoxGenColor] = useState('');

  // What the last box of this product looked like. Offered, never applied on its own.
  const [suggestion, setSuggestion] = useState(null);
  const [suggestionDismissed, setSuggestionDismissed] = useState(false);

  // The category of whichever product is being edited, so the size column knows what a
  // size looks like here instead of assuming EU shoe sizes.
  const editingCategory = useProductCategory(editBoxDetails.product_id || null);
  const formCategory = useProductCategory(boxForm.product_id || null);
  
  const startEditItems = async (box) => {
    setEditingBoxId(box.id);
    setEditBoxDetails({
      product_id: box.product_id || '',
      destination_store_id: box.destination_store_id || '',
    });

    setSuggestionDismissed(false);
    if (box.product_id) loadSuggestion(box.product_id);

    if (box.items && box.items.length > 0) {
      // Group by color
      const groups = {};
      box.items.forEach(i => {
        const cId = i.product_color_id || 'unassigned';
        if (!groups[cId]) groups[cId] = [];
        groups[cId].push({
          size_eu: i.size_eu, size_us: i.size_us || '', size_uk: i.size_uk || '',
          size_cm: i.size_cm != null ? i.size_cm : '', quantity: i.quantity,
        });
      });
      const newGroups = Object.keys(groups).map(k => ({
        color_id: k === 'unassigned' ? '' : k,
        sizes: groups[k]
      }));
      setColorGroups(newGroups);
    } else {
      setColorGroups([{ color_id: '', sizes: [{ size_eu: '', size_us: '', size_uk: '', size_cm: '', quantity: '' }] }]);
    }
  };

  /**
   * Look up what the last box of this product looked like.
   *
   * Prefills the cost and count only when they are still empty — overwriting a number
   * the user has already typed would be the system arguing with them.
   */
  const loadSuggestion = async (productId, { prefillForm = false } = {}) => {
    setSuggestion(null);
    setSuggestionDismissed(false);
    if (!productId) return;
    try {
      const { data } = await purchasesAPI.boxSuggestion(productId);
      const last = data.data;
      if (!last) return;
      setSuggestion(last);
      if (prefillForm) {
        setBoxForm((f) => ({
          ...f,
          // The previous box's PRICE, not its unit cost — same figure the form asks for.
          box_cost: f.box_cost || String(Number(last.box_cost ?? (Number(last.total_items || 0) * Number(last.cost_per_item || 0)))),
          total_items: f.total_items || String(last.total_items),
        }));
      }
    } catch { /* a suggestion is a convenience; its absence changes nothing */ }
  };

  const handleEditProductChange = (productId) => {
    setEditBoxDetails({ ...editBoxDetails, product_id: productId });
  };

  /**
   * Turn the generated rows into colour groups.
   *
   * Sizes already present in the group are skipped rather than duplicated — a second
   * run over an overlapping range should top up what is missing, not create a second
   * row for the same size.
   */
  const applyGeneratedSizes = (rows) => {
    if (!rows.length) return;
    const updated = JSON.parse(JSON.stringify(colorGroups));
    const withSizeFields = rows.map((r) => ({
      size_eu: r.size_eu, size_us: '', size_uk: '', size_cm: '', quantity: r.quantity,
    }));

    let groupIdx = updated.findIndex((g) => g.color_id === boxGenColor);
    if (groupIdx === -1) {
      // Drop the untouched empty group rather than leaving it above the new one.
      if (updated.length === 1 && updated[0].color_id === '' && updated[0].sizes.length === 1 && !updated[0].sizes[0].size_eu) {
        updated.pop();
      }
      updated.push({ color_id: boxGenColor, sizes: withSizeFields });
    } else {
      const existing = new Set(updated[groupIdx].sizes.map((x) => x.size_eu));
      updated[groupIdx].sizes.push(...withSizeFields.filter((x) => !existing.has(x.size_eu)));
      updated[groupIdx].sizes.sort(compareSize);
    }
    setColorGroups(updated);
  };

  /** Fill the editor from the last box of this product. Everything stays editable. */
  const applySuggestedItems = () => {
    if (!suggestion?.items?.length) return;
    const groups = new Map();
    for (const i of suggestion.items) {
      const key = i.product_color_id || '';
      if (!groups.has(key)) groups.set(key, { color_id: key, sizes: [] });
      groups.get(key).sizes.push({
        size_eu: i.size_eu, size_us: i.size_us || '', size_uk: i.size_uk || '',
        size_cm: i.size_cm != null ? i.size_cm : '', quantity: String(i.quantity),
      });
    }
    setColorGroups([...groups.values()]);
    toast.success(t('purchases.suggestion_applied'));
  };

  const addColorGroup = () => {
    setColorGroups([...colorGroups, { color_id: '', sizes: [{ size_eu: '', size_us: '', size_uk: '', size_cm: '', quantity: '' }] }]);
  };

  const removeColorGroup = (idx) => {
    setColorGroups(colorGroups.filter((_, i) => i !== idx));
  };

  const updateColorGroupColor = (idx, colorId) => {
    const updated = [...colorGroups];
    updated[idx].color_id = colorId;
    setColorGroups(updated);
  };

  const addSizeRow = (groupIdx) => {
    const updated = JSON.parse(JSON.stringify(colorGroups));
    updated[groupIdx].sizes.push({ size_eu: '', size_us: '', size_uk: '', size_cm: '', quantity: '' });
    setColorGroups(updated);
  };

  const removeSizeRow = (groupIdx, rowIdx) => {
    const updated = JSON.parse(JSON.stringify(colorGroups));
    updated[groupIdx].sizes = updated[groupIdx].sizes.filter((_, i) => i !== rowIdx);
    setColorGroups(updated);
  };

  const updateSizeRow = (groupIdx, rowIdx, field, value) => {
    const updated = JSON.parse(JSON.stringify(colorGroups));
    updated[groupIdx].sizes[rowIdx][field] = value;
    setColorGroups(updated);
  };

  /**
   * Copy a box and its items. A shipment is usually several identical boxes, and each
   * one was being typed out from nothing.
   */
  /**
   * The size scale of a box's product, for displaying box items.
   *
   * box_items carry only a size string, so without this the formatter falls back to
   * its legacy assumption and a sock box reads "EU KIDS". products.list already
   * returns the prefix, suffix and has_sizes, so no extra request is needed.
   */
  const scaleOfProduct = (productId) => {
    const p = products.find((x) => x.id === productId);
    if (!p) return {};
    return {
      size_prefix: p.display_prefix ?? '',
      size_suffix: p.display_suffix ?? '',
      has_sizes: p.has_sizes,
    };
  };

  const handleDuplicateBox = async (boxId) => {
    // THE CATCH COVERS THE REQUEST, AND NOTHING AFTER IT.
    //
    // This used to wrap the refresh too, and the refresh called `fetchInvoice()` — a
    // function that does not exist anywhere in this app. The ReferenceError landed in
    // the catch, so the user was told the duplicate had failed while the copy sat in
    // the database, invisible until the page was reloaded by hand.
    //
    // Keeping the boundary here means a refresh that fails can never again be reported
    // as a duplicate that failed. They are different facts and the user acts on them
    // differently: one is "try again", the other is "you already have it".
    try {
      await purchasesAPI.duplicateBox(boxId);
    } catch (err) {
      toast.error(err.response?.data?.message || t('common.error'));
      return;
    }
    toast.success(t('purchases.box_duplicated'));
    fetchAll();
  };

  const handleSaveBoxAll = async () => {
    try {
      // 1. Save Box Details (product, store)
      await purchasesAPI.updateBox(editingBoxId, {
        product_id: editBoxDetails.product_id || null,
        destination_store_id: editBoxDetails.destination_store_id || null,
      });

      // 2. Save Items (sizes & colors)
      const items = colorGroups.flatMap(group => 
        group.sizes.filter(s => s.size_eu && s.quantity).map(s => ({
          product_color_id: group.color_id || null,
          size_eu: s.size_eu,
          size_us: s.size_us || null,
          size_uk: s.size_uk || null,
          size_cm: s.size_cm !== '' ? parseFloat(s.size_cm) : null,
          quantity: parseInt(s.quantity),
        }))
      );
      await purchasesAPI.setBoxItems(editingBoxId, items);
      
      toast.success(t('common.success'));
      setEditingBoxId(null);
      fetchAll();
    } catch (err) {
      toast.error(err.response?.data?.message || t('common.error'));
    }
  };

  // --- Complete Box ---
  const handleCompleteBox = async (boxId) => {
    if (!confirm(t('common.are_you_sure'))) return;
    try {
      await purchasesAPI.completeBox(boxId);
      toast.success(t('common.success'));
      await fetchAll();
      // Offer the labels immediately: the stock is on the bench right now, which is the
      // one moment anybody knows exactly what arrived.
      //
      // Which offer depends on the shop, and there are three answers, not two:
      //
      //   uses the queue           -> offer the queue
      //   uses it, asked not to    -> offer NOTHING. "Don't ask me again" has to mean
      //                               that; substituting a different dialog is still
      //                               being asked. The labels are a click away on the
      //                               box row whenever they are wanted.
      //   cannot use the queue     -> the old straight-to-print dialog, unchanged, so
      //                               nothing is taken from a shop that does not use it.
      if (shouldOffer) setQueueBoxId(boxId);
      else if (!canQueue) setLabelBoxId(boxId);
    } catch (err) {
      toast.error(err.response?.data?.message || t('common.error'));
    }
  };

  // --- Payment ---
  const handleCreatePayment = async (e) => {
    e.preventDefault();
    try {
      await purchasesAPI.createPayment({
        supplier_id: invoice.supplier_id,
        total_amount: parseFloat(paymentForm.total_amount),
        payment_method: paymentForm.payment_method,
        payment_date: paymentForm.payment_date,
        reference_no: paymentForm.reference_no || null,
        notes: paymentForm.notes || null,
      });
      toast.success(t('common.success'));
      setShowPaymentForm(false);
      setPaymentForm({ total_amount: '', payment_method: 'cash', payment_date: today(), reference_no: '', notes: '' });
      fetchAll();
    } catch (err) {
      toast.error(err.response?.data?.message || t('common.error'));
    }
  };

  // --- Upload Attached Image (Images Tab) ---
  const handleImageUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const formData = new FormData();
    formData.append('image', file);
    try {
      await purchasesAPI.uploadInvoiceImage(id, formData);
      toast.success(t('common.success'));
      fetchAll();
    } catch { toast.error(t('common.error')); }
    e.target.value = '';
  };

  // --- Delete Attached Image ---
  const handleDeleteAttachedImage = async (e, imageId) => {
    e.stopPropagation();
    if (!confirm(t('common.are_you_sure'))) return;
    try {
      await purchasesAPI.deleteInvoiceImage(id, imageId);
      toast.success(t('common.success'));
      fetchAll();
    } catch { toast.error(t('common.error')); }
  };

  const handleUpdateInvoice = async (e) => {
    e.preventDefault();
    try {
      await purchasesAPI.updateInvoice(id, {
        total_amount: parseFloat(editInvoiceForm.total_amount),
        discount_amount: parseFloat(editInvoiceForm.discount_amount) || 0,
        invoice_date: editInvoiceForm.invoice_date,
        notes: editInvoiceForm.notes || null,
      });

      // Handle primary image upload if a new file is chosen in the edit modal
      if (fileInputRef.current?.files?.[0]) {
        const formData = new FormData();
        formData.append('image', fileInputRef.current.files[0]);
        await purchasesAPI.uploadPrimaryImage(id, formData);
        fileInputRef.current.value = '';
      }

      toast.success(t('common.success'));
      setShowEditInvoice(false);
      fetchAll();
    } catch (err) {
      toast.error(err.response?.data?.message || t('common.error'));
    }
  };

  // --- Remove Primary Document ---
  const handleRemovePrimaryDocument = async () => {
    if (!confirm(t('common.are_you_sure'))) return;
    try {
      await purchasesAPI.updateInvoice(id, { invoice_image_url: null });
      toast.success(t('common.success'));
      fetchAll();
    } catch { toast.error(t('common.error')); }
  };

  if (loading) return <div className="loading-screen"><div className="spinner" /></div>;
  if (!invoice) return null;

  const statusColors = { pending: 'badge-warning', partial: 'badge-info', paid: 'badge-success' };
  const boxStatusColors = { pending: 'badge-warning', partial: 'badge-info', complete: 'badge-success' };
  const owed = parseFloat(invoice.total_amount) - (parseFloat(invoice.discount_amount) || 0) - parseFloat(invoice.paid_amount);
  const invoiceGross = parseFloat(invoice.total_amount) || 0;
  // One definition of what a box cost, matching the server's: the figure that was
  // typed, falling back to the old shape for boxes entered before it existed.
  const boxCostOf = (b) => (b.box_cost !== null && b.box_cost !== undefined && b.box_cost !== ''
    ? Number(b.box_cost) || 0
    : (Number(b.total_items) || 0) * (Number(b.cost_per_item) || 0));
  const boxesTotal = (invoice.boxes || []).reduce((sum, b) => sum + boxCostOf(b), 0);
  const boxesFullyDocumented = invoiceGross > 0 && Math.abs(boxesTotal - invoiceGross) < 0.01;

  return (
    <div className="product-detail">
      {/* Header */}
      <div className="page-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div>
          <button className="btn btn-secondary btn-sm" onClick={() => navigate('/purchases')} style={{ marginBottom: 8 }}>
            ← {t('common.back')}
          </button>
          <h1 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            {invoice.invoice_number}
            <span className={`badge ${statusColors[invoice.status]}`}>{t(`purchases.${invoice.status}`)}</span>
          </h1>
          <p style={{ color: 'var(--color-text-secondary)', marginTop: 4 }}>
            {t('purchases.supplier')}: <strong>{invoice.supplier_name}</strong> &nbsp;•&nbsp;
            {t('common.date')}: {new Date(invoice.invoice_date).toLocaleDateString()} &nbsp;•&nbsp;
            {t('common.total')}: <strong>{parseFloat(invoice.total_amount).toLocaleString()} {t('common.currency')}</strong> 
            {parseFloat(invoice.discount_amount) > 0 && ` (${t('purchases.discount')}: ${parseFloat(invoice.discount_amount).toLocaleString()} ${t('common.currency')})`} &nbsp;•&nbsp;
            {t('purchases.paid_amount')}: {parseFloat(invoice.paid_amount).toLocaleString()} {t('common.currency')} &nbsp;•&nbsp;
            <span style={{ color: owed > 0 ? 'var(--color-danger)' : 'var(--color-success)' }}>
              {t('purchases.remaining')}: {owed.toLocaleString()} {t('common.currency')}
            </span>
          </p>
          <p style={{ marginTop: 4, fontSize: '0.9em' }}>
            {t('purchases.boxes_total')}: <strong>{boxesTotal.toLocaleString()} / {invoiceGross.toLocaleString()} {t('common.currency')}</strong>
            {boxesFullyDocumented && <span style={{ color: 'var(--color-success)', fontWeight: 700, marginInlineStart: 8 }}>✓ {t('purchases.fully_documented')}</span>}
          </p>
          {invoice.notes && <p style={{ color: 'var(--color-text-muted)', fontSize: '0.9em', marginTop: 4 }}>{t('common.notes')}: {invoice.notes}</p>}
        </div>
        <div style={{ display: 'flex', gap: 'var(--spacing-sm)', alignItems: 'center' }}>
          {invoice.invoice_image_url && (
            <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
              <button 
                className="btn btn-secondary btn-sm" 
                title={t('common.view')}
                onClick={() => setViewerImage({ url: invoice.invoice_image_url, title: t('purchases.invoice_number') })}
              >
                📄 {t('common.view')}
              </button>
              {canWrite && (
                <button className="btn btn-danger btn-sm" title={t('common.delete')} onClick={handleRemovePrimaryDocument}>
                  ✖
                </button>
              )}
            </div>
          )}
          {canWrite && (
            <button className="btn btn-secondary btn-sm" onClick={() => {
              setEditInvoiceForm({
                total_amount: invoice.total_amount,
                discount_amount: invoice.discount_amount || 0,
                invoice_date: new Date(invoice.invoice_date).toISOString().split('T')[0],
                notes: invoice.notes || '',
              });
              setShowEditInvoice(true);
            }}>
              ✎ {t('common.edit')}
            </button>
          )}
        </div>
      </div>

      {/* Edit Invoice Modal */}
      {showEditInvoice && (
        <div className="modal-overlay">
          <div className="modal-content" style={{ maxWidth: 500 }}>
            <h2>{t('common.edit')} {t('purchases.add_invoice')}</h2>
            <form onSubmit={handleUpdateInvoice} style={{ marginTop: 'var(--spacing-md)' }}>
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">{t('purchases.total_amount')} ({t('common.currency')})</label>
                  <input className="form-input" type="number" step="0.01" required value={editInvoiceForm.total_amount}
                    onChange={e => setEditInvoiceForm({...editInvoiceForm, total_amount: e.target.value})} />
                </div>
                <div className="form-group">
                  <label className="form-label">{t('purchases.discount')} ({t('common.currency')})</label>
                  <input className="form-input" type="number" step="0.01" min="0" value={editInvoiceForm.discount_amount}
                    onChange={e => setEditInvoiceForm({...editInvoiceForm, discount_amount: e.target.value})} />
                </div>
              </div>
              <div className="form-group">
                <label className="form-label">{t('purchases.invoice_date')}</label>
                <input className="form-input" type="date" required value={editInvoiceForm.invoice_date}
                  onChange={e => setEditInvoiceForm({...editInvoiceForm, invoice_date: e.target.value})} />
              </div>
              <div className="form-group">
                <label className="form-label">{t('common.notes')}</label>
                <textarea className="form-input" rows="2" value={editInvoiceForm.notes} placeholder={t('common.notes')}
                  onChange={e => setEditInvoiceForm({...editInvoiceForm, notes: e.target.value})} />
              </div>
              <div className="form-group">
                <label className="form-label">{t('purchases.upload_image')} ({t('common.optional')})</label>
                <input ref={fileInputRef} type="file" accept="image/*" className="form-input" />
              </div>
              
              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setShowEditInvoice(false)}>{t('common.cancel')}</button>
                <button type="submit" className="btn btn-primary">{t('common.save')}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="tabs">
        {['boxes', 'payments', 'images'].map((tab) => (
          <button key={tab} className={`tab ${activeTab === tab ? 'tab--active' : ''}`} onClick={() => setActiveTab(tab)}>
            {tab === 'boxes' ? `${t('purchases.boxes')} (${invoice.boxes.length})` : tab === 'payments' ? `${t('purchases.payments')} (${invoice.allocations.length})` : `${t('products.images')} (${invoice.images.length})`}
          </button>
        ))}
      </div>

      {/* === BOXES TAB === */}
      {activeTab === 'boxes' && (
        <div className="tab-content">
          {canWrite && (
            <div style={{ marginBottom: 'var(--spacing-lg)', display: 'flex', gap: 'var(--spacing-sm)' }}>
              <button className="btn btn-primary" onClick={() => setShowBoxForm(true)}>+ {t('purchases.add_box')}</button>
            </div>
          )}

          {/* Add Box Form */}
          {showBoxForm && (
            <div className="card" style={{ marginBottom: 'var(--spacing-lg)' }}>
              <h3 style={{ marginBottom: 'var(--spacing-md)' }}>{t('purchases.add_box')}</h3>
              <form onSubmit={handleAddBox} className="product-form">
                <div className="form-row">
                  <div className="form-group">
                    <label className="form-label">{t('products.title')} <span style={{ color: 'var(--color-text-muted)', fontSize: '0.8em' }}>({t('common.optional')})</span></label>
                    <SearchableSelect
                      options={[
                        { value: '', label: t('common.select') },
                        ...products.map(p => ({ value: p.id, label: `${p.product_code} — ${p.model_name}` }))
                      ]}
                      value={boxForm.product_id}
                      onChange={(e) => handleProductChange(e.target.value)}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label">{t('stores.title')}</label>
                    <SearchableSelect
                      options={[
                        { value: '', label: t('common.select') },
                        ...stores.map((s) => ({ value: s.id, label: s.name }))
                      ]}
                      value={boxForm.destination_store_id}
                      onChange={(e) => setBoxForm({ ...boxForm, destination_store_id: e.target.value })}
                    />
                  </div>
                </div>
                {/* Template Picker */}
                <div className="form-row">
                  <div className="form-group">
                    <label className="form-label">📦 {t('common.select')} <span style={{ color: 'var(--color-text-muted)', fontSize: '0.8em' }}>({t('products.smart_generator')})</span></label>
                    <SearchableSelect
                      options={[
                        { value: '', label: `— ${t('common.none')} —` },
                        ...(boxForm.product_id
                          ? templates.filter(tmpl => tmpl.product_id === boxForm.product_id).map(tmpl => ({ value: tmpl.id, label: `⭐ ${tmpl.name} (${tmpl.items.reduce((s,i) => s+i.quantity,0)} ${t('common.items')})` }))
                          : []
                        ),
                        ...templates.filter(tmpl => !tmpl.product_id || tmpl.product_id !== boxForm.product_id).map(tmpl => ({ value: tmpl.id, label: `${tmpl.name} (${tmpl.items.reduce((s,i) => s+i.quantity,0)} ${t('common.items')})${tmpl.product_name ? ' — ' + tmpl.product_name : ''}` }))
                      ]}
                      value=""
                      onChange={(e) => { if (e.target.value) applyTemplate(e.target.value, formCategory.colors); }}
                    />
                  </div>
                </div>
                <div className="form-row">
                  {/* A box is bought as a box — "twelve pairs, 1000 EGP" — so that is
                      what gets typed. The unit cost is arithmetic, and the screen does
                      it rather than making somebody divide at the counter and round. */}
                  <div className="form-group">
                    <label className="form-label">{t('purchases.box_cost')} ({t('common.currency')}) *</label>
                    <input className="form-input" type="number" step="0.01" min="0" required
                      data-testid="box-cost" value={boxForm.box_cost}
                      onChange={(e) => setBoxForm({ ...boxForm, box_cost: e.target.value })} />
                  </div>
                  <div className="form-group">
                    <label className="form-label">{t('common.quantity')} *</label>
                    <input className="form-input" type="number" min="1" required
                      data-testid="box-quantity" value={boxForm.total_items}
                      onChange={(e) => setBoxForm({ ...boxForm, total_items: e.target.value })} />
                  </div>
                  <div className="form-group">
                    <label className="form-label">{t('purchases.per_item_derived')}</label>
                    {/* Read-only on purpose: it is the consequence of the two figures
                        beside it, and a third editable box would invite them to
                        disagree. Shown to four places because 83.3333 rounded to 83.33
                        is the error this whole change exists to stop. */}
                    <div className="form-input" data-testid="box-per-item"
                      style={{ display: 'flex', alignItems: 'center', background: 'var(--color-bg-secondary)' }}>
                      {perItemPreview === null
                        ? <span style={{ color: 'var(--color-text-secondary)' }}>—</span>
                        : <strong>{perItemPreview} {t('common.currency')}</strong>}
                    </div>
                  </div>
                </div>
                <div className="form-actions">
                  <button type="button" className="btn btn-secondary" onClick={() => setShowBoxForm(false)}>{t('common.cancel')}</button>
                  <button type="submit" className="btn btn-primary">{t('purchases.add_box')}</button>
                </div>
              </form>
            </div>
          )}

          {/* Box List */}
          {invoice.boxes.length === 0 ? (
            <div className="card" style={{ textAlign: 'center', color: 'var(--color-text-muted)', padding: 'var(--spacing-2xl)' }}>
              {t('purchases.no_purchases')}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacing-lg)' }}>
              {invoice.boxes.map((box, idx) => (
                <div key={box.id} className="card" style={{ position: 'relative', width: '100%' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--spacing-md)' }}>
                    <h3 style={{ margin: 0 }}>{t('purchases.boxes')} #{idx + 1}</h3>
                    <span className={`badge ${boxStatusColors[box.detail_status]}`}>{t(`purchases.${box.detail_status === 'complete' ? 'paid' : box.detail_status}`)}</span>
                  </div>
                  <div style={{ color: 'var(--color-text-secondary)', fontSize: 'var(--font-size-sm)', display: 'grid', gap: 4 }}>
                    <div>{t('products.title')}: <strong>{box.product_name ? `${box.product_code} — ${box.product_name}` : t('common.none')}</strong></div>
                    {/* The box price leads, because that is the figure on the supplier's
                        invoice and the one somebody will check against it. The unit cost
                        follows as the derived detail it now is. */}
                    <div data-testid={`box-summary-${box.id}`}>
                      <strong>{boxCostOf(box).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {t('common.currency')}</strong>
                      {' · '}{box.total_items} {t('common.items')}
                      {Number(box.total_items) > 0 && (
                        <span style={{ color: 'var(--color-text-secondary)' }}>
                          {' · '}{Number((boxCostOf(box) / Number(box.total_items)).toFixed(4))} {t('common.currency')}/{t('purchases.each')}
                        </span>
                      )}
                    </div>
                    <div>{t('stores.title')}: <strong>{box.store_name || t('common.none')}</strong></div>
                  </div>

                  {/* Box Items */}
                  {box.items && box.items.length > 0 && (
                    <div style={{ marginTop: 'var(--spacing-md)' }}>
                      <div style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)', marginBottom: 6 }}>{t('products.size_generic')} & {t('products.colors')}:</div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {box.items.map((item, i) => (
                          <span key={i} className="badge badge-neutral" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            {formatColor(item) && <strong style={{color: 'var(--color-primary)'}}>{formatColor(item)}</strong>}
                            {formatSize({ ...item, ...scaleOfProduct(box.product_id) }, locale)} ×{item.quantity}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Actions */}
                  {canWrite && box.detail_status !== 'complete' && (
                    <div style={{ marginTop: 'var(--spacing-md)', display: 'flex', gap: 'var(--spacing-sm)', flexWrap: 'wrap' }}>
                      {/* A shipment is usually several identical boxes. */}
                      <button className="btn btn-sm btn-secondary" data-testid={`duplicate-box-${box.id}`}
                        title={t('purchases.duplicate_box')} onClick={() => handleDuplicateBox(box.id)}>
                        ⧉ {t('purchases.duplicate_box')}
                      </button>
                      <button className="btn btn-sm btn-secondary" onClick={() => startEditItems(box)}>
                        {box.items?.length ? t('common.edit') : `+ ${t('purchases.box_items')}`}
                      </button>
                      {box.product_id && box.destination_store_id && box.items?.length > 0 && (
                        <button className="btn btn-sm btn-primary" onClick={() => handleCompleteBox(box.id)}>
                          ✓ {t('purchases.complete_box')}
                        </button>
                      )}
                      <button className="btn btn-sm btn-danger" onClick={() => handleDeleteBox(box.id)}>{t('common.delete')}</button>
                    </div>
                  )}
                  {box.detail_status === 'complete' && (
                    <div style={{ marginTop: 'var(--spacing-md)', display: 'flex', alignItems: 'center', gap: 'var(--spacing-md)', flexWrap: 'wrap' }}>
                      <span style={{ color: 'var(--color-success)', fontWeight: 600, fontSize: 'var(--font-size-sm)' }}>
                        ✓ {t('purchases.complete_box')}
                      </span>
                      {/* A completed box is the one most worth duplicating: it arrived,
                          and the next identical one is on the same lorry. The copy is
                          created incomplete, so it creates no inventory by itself. */}
                      {canWrite && (
                        <button className="btn btn-sm btn-secondary" data-testid={`duplicate-box-${box.id}`}
                          onClick={() => handleDuplicateBox(box.id)}>
                          ⧉ {t('purchases.duplicate_box')}
                        </button>
                      )}
                      <button
                        className="btn btn-sm btn-secondary"
                        onClick={() => setLabelBoxId(box.id)}
                        data-testid={`box-print-labels-${box.id}`}
                      >
                        🏷 {t('barcode.print_labels')}
                      </button>
                    </div>
                  )}

                  {/* Edit Items Inline */}
                  {editingBoxId === box.id && (
                    <div className="card" style={{ marginTop: 'var(--spacing-lg)', borderTop: '4px solid var(--color-primary)', backgroundColor: 'var(--color-bg-secondary)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--spacing-md)' }}>
                        <h4 style={{ margin: 0 }}>{t('common.edit')} {t('purchases.box_items')}</h4>
                        <div className="form-group" style={{ margin: 0, minWidth: 280 }}>
                          <SearchableSelect
                            options={[
                              { value: '', label: `📦 ${t('common.select')}...` },
                              ...(editBoxDetails.product_id
                                ? templates.filter(tmpl => tmpl.product_id === editBoxDetails.product_id).map(tmpl => ({ value: tmpl.id, label: `⭐ ${tmpl.name} (${tmpl.items.reduce((s,i) => s+i.quantity,0)} ${t('common.items')})` }))
                                : []
                              ),
                              ...templates.filter(tmpl => !tmpl.product_id || tmpl.product_id !== editBoxDetails.product_id).map(tmpl => ({ value: tmpl.id, label: `${tmpl.name} (${tmpl.items.reduce((s,i) => s+i.quantity,0)} ${t('common.items')})${tmpl.product_name ? ' — ' + tmpl.product_name : ''}` }))
                            ]}
                            value=""
                            onChange={(e) => { if (e.target.value) applyTemplate(e.target.value, editingCategory.colors); }}
                          />
                        </div>
                      </div>
                      
                      <div className="form-row" style={{ marginBottom: 'var(--spacing-md)' }}>
                        <div className="form-group">
                          <label className="form-label">{t('products.title')}</label>
                          <SearchableSelect
                            options={[
                              { value: '', label: t('common.select') },
                              ...products.map(p => ({ value: p.id, label: `${p.product_code} — ${p.model_name}` }))
                            ]}
                            value={editBoxDetails.product_id}
                            onChange={(e) => handleEditProductChange(e.target.value)}
                          />
                        </div>
                        <div className="form-group" style={{ flex: 1 }}>
                          <label className="form-label">{t('stores.title')}</label>
                          <SearchableSelect
                            options={[
                              { value: '', label: t('common.select') },
                              ...stores.map((s) => ({ value: s.id, label: s.name }))
                            ]}
                            value={editBoxDetails.destination_store_id}
                            onChange={(e) => setEditBoxDetails({ ...editBoxDetails, destination_store_id: e.target.value })}
                          />
                        </div>
                      </div>

                      {/* Offered from the last box of this product. Nothing is applied
                          until the button is pressed, and everything stays editable. */}
                      {suggestion?.items?.length > 0 && !suggestionDismissed && (
                        <div className="card" data-testid="box-suggestion" style={{
                          marginBottom: 'var(--spacing-md)', padding: 'var(--spacing-md)',
                          background: 'var(--color-bg-secondary)', border: '1px dashed var(--color-primary)',
                        }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: '.9em' }}>
                              {t('purchases.suggestion_from', {
                                invoice: suggestion.invoice_number || '—',
                                items: suggestion.items.reduce((n, i) => n + i.quantity, 0),
                              })}
                            </span>
                            <span style={{ display: 'flex', gap: 6 }}>
                              <button type="button" className="btn btn-sm btn-primary" data-testid="apply-suggestion"
                                onClick={applySuggestedItems}>{t('purchases.use_last_box')}</button>
                              <button type="button" className="btn btn-sm btn-secondary"
                                onClick={() => setSuggestionDismissed(true)}>{t('common.dismiss')}</button>
                            </span>
                          </div>
                        </div>
                      )}

                      {/* Only where there is a size to pick. A bag has one row and no
                          size column, so a generator would have nothing to generate. */}
                      {editingCategory.hasSizes && (
                        <SizeRunPicker
                          colors={editingCategory.colors}
                          colorId={boxGenColor}
                          onColorChange={setBoxGenColor}
                          hasColors={editingCategory.hasColors}
                          sizeValues={editingCategory.sizeValues}
                          isNumeric={editingCategory.isNumeric}
                          locale={locale}
                          onGenerate={applyGeneratedSizes}
                        />
                      )}

                      <h4 style={{ marginBottom: 'var(--spacing-sm)', fontSize: '1em' }}>{t('purchases.box_items')} ({t('common.total')}: {box.total_items})</h4>
                      
                      {colorGroups.map((group, gIdx) => (
                        <div key={gIdx} style={{ marginBottom: 'var(--spacing-md)', padding: 'var(--spacing-md)', backgroundColor: 'var(--color-bg-base)', borderRadius: 8, border: '1px solid var(--color-border)', overflowX: 'auto' }}>
                          <div style={{ display: 'flex', gap: 'var(--spacing-md)', alignItems: 'center', marginBottom: 'var(--spacing-sm)', minWidth: 600 }}>
                            {/* A category with no colours resolves to its placeholder
                                server-side, so asking for one here would be a question
                                with no answer. */}
                            {editingCategory.hasColors ? (
                              /* The picker shows every colour as a photograph, and the
                                 chosen one again beside it, larger and openable.
                                 Unpacking a delivery means matching what is in the box
                                 to a name in a list — and whoever is unpacking did not
                                 choose the names. A picture settles it. */
                              <div className="form-group" style={{ margin: 0, width: 330 }}>
                               {/* The row lives in its own element rather than on the
                                   .form-group, which is a flex COLUMN. Overriding that
                                   by specificity would make the layout depend on which
                                   stylesheet the bundler emitted last. */}
                               <div className="color-pick">
                                <div className="color-pick__select">
                                  <SearchableSelect
                                    required
                                    options={[
                                      { value: '', label: `${t('products.color_name')}...` },
                                      ...editingCategory.colors.map((c) => ({ value: c.id, label: c.color_name, color: c }))
                                    ]}
                                    value={group.color_id}
                                    onChange={(e) => updateColorGroupColor(gIdx, e.target.value)}
                                    style={{ borderColor: 'var(--color-primary)' }}
                                    formatOptionLabel={(opt) => (
                                      <span className="color-option">
                                        {opt.color && <ColorThumb color={opt.color} size="sm" />}
                                        <span className="color-option__name">{opt.label}</span>
                                      </span>
                                    )}
                                  />
                                </div>
                                {/* Only once something is picked — an empty tile beside
                                    an empty select is noise, not a preview. */}
                                {group.color_id && (
                                  <ColorThumb
                                    size="lg"
                                    zoomable
                                    color={editingCategory.colors.find((c) => c.id === group.color_id)}
                                  />
                                )}
                               </div>
                              </div>
                            ) : (
                              <span style={{ color: 'var(--color-text-secondary)' }}>
                                {t('products.no_colors_product')}
                              </span>
                            )}
                            {colorGroups.length > 1 && (
                              <button className="btn btn-sm btn-danger" onClick={() => removeColorGroup(gIdx)}>{t('common.delete')}</button>
                            )}
                          </div>

                          <div className="table-responsive">
                            <table className="table" style={{ width: '100%', minWidth: 600 }}>
                              <thead>
                                <tr>
                                  {/* The size list's own unit, not a hardcoded "EU".
                                      A sock box asks for Kids / Teens / Adults. */}
                                  {editingCategory.hasSizes && (
                                    <th style={{ width: 90, padding: '0.5rem' }}>
                                      {t('products.size_generic')}
                                      {editingCategory.prefix || editingCategory.suffix
                                        ? ` (${editingCategory.prefix || editingCategory.suffix})` : ''} *
                                    </th>
                                  )}
                                  {/* The stepper needs room the bare input did not.
                                      Still inside the table's 600px minimum, so this
                                      widens a column rather than the table. */}
                                  <th style={{width: isNarrow ? 140 : 60, padding: '0.5rem'}}>{t('common.quantity')} *</th>
                                  {/* Shoe conversions only mean something on a shoe. */}
                                  {editingCategory.hasSizes && editingCategory.isNumeric && (
                                    <>
                                      <th style={{width: 55, padding: '0.5rem'}}>US</th>
                                      <th style={{width: 55, padding: '0.5rem'}}>UK</th>
                                      <th style={{width: 60, padding: '0.5rem'}}>CM</th>
                                    </>
                                  )}
                                  <th style={{width: 40, padding: '0.5rem'}}></th>
                                </tr>
                              </thead>
                              <tbody>
                                {group.sizes.map((item, rowIdx) => (
                                  <tr key={rowIdx}>
                                    {editingCategory.hasSizes && (
                                      <td style={{padding: '0.2rem 0.5rem'}}>
                                        <SizeValueInput
                                          required
                                          value={item.size_eu}
                                          sizeValues={editingCategory.sizeValues}
                                          locale={locale}
                                          style={{ padding: '0.4rem', minWidth: 70 }}
                                          onChange={(v) => updateSizeRow(gIdx, rowIdx, 'size_eu', v)}
                                        />
                                      </td>
                                    )}
                                    <td style={{padding: '0.2rem 0.5rem'}}>
                                      {/* TAPPABLE ON A PHONE, TYPED ON A DESKTOP.
                                          Unpacking a delivery is ones and twos per
                                          size, and tapping beats typing for those
                                          without raising the keyboard over the row.
                                          The same control as the stock sheet, so the
                                          two cannot drift apart.

                                          Narrow only: the stepper is three controls
                                          wide, and on a desktop this table already has
                                          a size column and three conversion columns to
                                          fit. A floor of 1, not 0 — a box item with no
                                          quantity is an incomplete row, so the row is
                                          deleted rather than zeroed. */}
                                      {isNarrow ? (
                                        <QuantityStepper
                                          compact
                                          required
                                          min={1}
                                          value={item.quantity}
                                          onChange={(raw) => updateSizeRow(gIdx, rowIdx, 'quantity', raw)}
                                          addLabel={t('common.add')}
                                          removeLabel={t('common.remove')}
                                        />
                                      ) : (
                                        <input className="form-input" required type="number" min="1" value={item.quantity} style={{ padding: '0.4rem', minWidth: 40 }}
                                          onChange={(e) => updateSizeRow(gIdx, rowIdx, 'quantity', e.target.value)} />
                                      )}
                                    </td>
                                    {/* A US/UK/CM conversion only means something
                                        on a shoe. A sock has no US size. */}
                                    {editingCategory.hasSizes && editingCategory.isNumeric && (
                                      <>
                                      <td style={{padding: '0.2rem 0.5rem'}}>
                                          <input className="form-input" value={item.size_us} style={{ padding: '0.4rem', minWidth: 40 }} 
                                          onChange={(e) => updateSizeRow(gIdx, rowIdx, 'size_us', e.target.value)} />
                                      </td>
                                      <td style={{padding: '0.2rem 0.5rem'}}>
                                          <input className="form-input" value={item.size_uk} style={{ padding: '0.4rem', minWidth: 40 }} 
                                          onChange={(e) => updateSizeRow(gIdx, rowIdx, 'size_uk', e.target.value)} />
                                      </td>
                                      <td style={{padding: '0.2rem 0.5rem'}}>
                                          <input className="form-input" type="number" step="0.1" value={item.size_cm} style={{ padding: '0.4rem', minWidth: 45 }} 
                                          onChange={(e) => updateSizeRow(gIdx, rowIdx, 'size_cm', e.target.value)} />
                                      </td>
                                      </>
                                    )}
                                    <td style={{padding: '0.2rem 0.5rem', textAlign: 'right'}}>
                                      {group.sizes.length > 1 && (
                                        <button className="btn btn-sm btn-danger" style={{ padding: '0.2rem 0.4rem' }} onClick={() => removeSizeRow(gIdx, rowIdx)}>✕</button>
                                      )}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          <button className="btn btn-sm btn-secondary" style={{ marginTop: 'var(--spacing-sm)' }} onClick={() => addSizeRow(gIdx)}>+ {t('products.size')}</button>
                        </div>
                      ))}

                      <div style={{ display: 'flex', gap: 'var(--spacing-sm)', marginTop: 'var(--spacing-md)', flexWrap: 'wrap' }}>
                        <button className="btn btn-sm btn-secondary" onClick={addColorGroup}>+ {t('products.color_name')}</button>
                        {!showSaveTemplate ? (
                          <button className="btn btn-sm btn-secondary" style={{ background: 'var(--color-bg-base)', border: '1px dashed var(--color-primary)' }} onClick={() => setShowSaveTemplate(true)}>💾 {t('common.save')}</button>
                        ) : (
                          <div style={{ display: 'flex', gap: 'var(--spacing-xs)', alignItems: 'center' }}>
                            <input className="form-input" placeholder={`${t('common.name')}...`} value={saveTemplateName} onChange={(e) => setSaveTemplateName(e.target.value)} style={{ padding: '0.3rem 0.5rem', width: 180 }} />
                            <button className="btn btn-sm btn-primary" onClick={handleSaveAsTemplate}>{t('common.save')}</button>
                            <button className="btn btn-sm btn-secondary" onClick={() => { setShowSaveTemplate(false); setSaveTemplateName(''); }}>✕</button>
                          </div>
                        )}
                        <div style={{ flex: 1 }} />
                        <button className="btn btn-sm btn-secondary" onClick={() => setEditingBoxId(null)}>{t('common.cancel')}</button>
                        <button className="btn btn-sm btn-primary" onClick={handleSaveBoxAll}>{t('common.save')}</button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* === PAYMENTS TAB === */}
      {activeTab === 'payments' && (
        <div className="tab-content">
          <div className="card" style={{ marginBottom: 'var(--spacing-lg)' }}>
            <h3 style={{ marginBottom: 'var(--spacing-sm)' }}>{t('purchases.payments')}</h3>
            <p style={{ color: 'var(--color-text-secondary)' }}>
              {t('common.total')}: <strong>{parseFloat(invoice.total_amount).toLocaleString()} {t('common.currency')}</strong> &nbsp;|&nbsp;
              {t('purchases.paid_amount')}: <strong>{parseFloat(invoice.paid_amount).toLocaleString()} {t('common.currency')}</strong> &nbsp;|&nbsp;
              <span style={{ color: owed > 0 ? 'var(--color-danger)' : 'var(--color-success)', fontWeight: 600 }}>
                {t('purchases.remaining')}: {owed.toLocaleString()} {t('common.currency')}
              </span>
            </p>
          </div>
          {canWrite && owed > 0 && (
            <div style={{ marginBottom: 'var(--spacing-lg)' }}>
              {!showPaymentForm ? (
                <button className="btn btn-primary" onClick={() => {
                  setPaymentForm({ ...paymentForm, total_amount: owed });
                  setShowPaymentForm(true);
                }}>+ {t('purchases.add_payment')}</button>
              ) : (
                <div className="card">
                  <h3 style={{ marginBottom: 'var(--spacing-md)' }}>{t('purchases.add_payment')} - {invoice.supplier_name}</h3>
                  <p style={{ color: 'var(--color-text-muted)', fontSize: 'var(--font-size-sm)', marginBottom: 'var(--spacing-md)' }}>
                    {t('suppliers.payment_allocation_note')}
                  </p>
                  <form onSubmit={handleCreatePayment} className="product-form">
                    <div className="form-row">
                      <div className="form-group">
                        <label className="form-label">{t('common.amount')} ({t('common.currency')}) *</label>
                        <input className="form-input" type="number" step="0.01" required value={paymentForm.total_amount}
                          onChange={(e) => setPaymentForm({ ...paymentForm, total_amount: e.target.value })} />
                      </div>
                      <div className="form-group">
                        <label className="form-label">{t('common.date')} *</label>
                        <input className="form-input" type="date" required value={paymentForm.payment_date}
                          onChange={(e) => setPaymentForm({ ...paymentForm, payment_date: e.target.value })} />
                      </div>
                      <div className="form-group">
                        <label className="form-label">{t('common.type')} *</label>
                        <SearchableSelect
                          required
                          options={[
                            { value: '', label: `${t('common.select')}...` },
                            { value: 'cash', label: t('common.cash') },
                            { value: 'bank_transfer', label: t('common.bank_transfer') },
                            { value: 'cheque', label: t('common.cheque') },
                            { value: 'instapay', label: t('common.instapay') },
                            { value: 'vodafone_cash', label: t('common.vodafone_cash') },
                            { value: 'other', label: t('common.other') }
                          ]}
                          value={paymentForm.payment_method}
                          onChange={(e) => setPaymentForm({ ...paymentForm, payment_method: e.target.value })}
                        />
                      </div>
                    </div>
                    <div className="form-group">
                      <label className="form-label">{t('common.reference_no')}</label>
                      <input className="form-input" value={paymentForm.reference_no}
                        onChange={(e) => setPaymentForm({ ...paymentForm, reference_no: e.target.value })} />
                    </div>
                    <div className="form-actions">
                      <button type="button" className="btn btn-secondary" onClick={() => setShowPaymentForm(false)}>{t('common.cancel')}</button>
                      <button type="submit" className="btn btn-primary">{t('purchases.add_payment')}</button>
                    </div>
                  </form>
                </div>
              )}
            </div>
          )}

          {invoice.allocations.length > 0 ? (
            <div className="table-container">
              <table className="table">
                <thead>
                  <tr><th>{t('common.date')}</th><th>{t('common.type')}</th><th>{t('common.amount')}</th><th>{t('common.reference_no')}</th></tr>
                </thead>
                <tbody>
                  {invoice.allocations.map((a) => (
                    <tr key={a.id}>
                      <td>{new Date(a.payment_date).toLocaleDateString()}</td>
                      <td><span className="badge badge-neutral">{a.payment_method}</span></td>
                      <td><strong>{parseFloat(a.allocated_amount).toLocaleString()} {t('common.currency')}</strong></td>
                      <td>{a.reference_no || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="card" style={{ textAlign: 'center', color: 'var(--color-text-muted)' }}>
              {t('purchases.no_purchases')}
            </div>
          )}
        </div>
      )}

      {/* === IMAGES TAB === */}
      {activeTab === 'images' && (
        <div className="tab-content">
          {canWrite && (
            <div style={{ marginBottom: 'var(--spacing-lg)' }}>
              <button className="btn btn-primary" onClick={() => fileInputRef.current?.click()}>+ {t('purchases.upload_image')}</button>
              <input ref={fileInputRef} type="file" accept="image/*" hidden onChange={handleImageUpload} />
            </div>
          )}

          {invoice.images.length > 0 ? (
            <div className="color-images" style={{ gap: 'var(--spacing-md)' }}>
              {invoice.images.map((img) => (
                <div 
                  key={img.id} 
                  style={{ width: 200, borderRadius: 'var(--radius-md)', overflow: 'hidden', border: '1px solid var(--color-border)', position: 'relative', cursor: 'pointer' }}
                  onClick={() => setViewerImage({ url: img.image_url, title: img.original_name })}
                >
                  <img
                    src={img.thumb_url || img.image_url}
                    alt={img.original_name}
                    loading="lazy"
                    decoding="async"
                    style={{ width: '100%', display: 'block' }}
                  />
                  <div style={{ padding: 6, fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ textOverflow: 'ellipsis', whiteSpace: 'nowrap', overflow: 'hidden' }} title={img.original_name}>{img.original_name}</span>
                    {canWrite && (
                      <button className="btn btn-danger btn-sm" style={{ padding: '2px 6px', fontSize: '10px' }} onClick={(e) => handleDeleteAttachedImage(e, img.id)} title={t('common.delete')}>✖</button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="card" style={{ textAlign: 'center', color: 'var(--color-text-muted)' }}>
              {t('purchases.no_purchases')}
            </div>
          )}
        </div>
      )}
      {/* Image Viewer Modal */}
      {viewerImage && (
        <ImageViewerModal 
          imageUrl={viewerImage.url} 
          title={viewerImage.title} 
          onClose={() => setViewerImage(null)} 
        />
      )}

      {labelBoxId && (
        <Suspense fallback={null}>
          <PrintLabelsModal
            invoiceBoxId={labelBoxId}
            title={t('purchases.box_items')}
            onClose={() => setLabelBoxId(null)}
          />
        </Suspense>
      )}

      {queueBoxId && (
        <Suspense fallback={null}>
          <ReceivedStockLabelFlow
            sourceType="purchase_box"
            sourceId={queueBoxId}
            title={invoice?.invoice_number}
            onClose={() => setQueueBoxId(null)}
          />
        </Suspense>
      )}
    </div>
  );
}
