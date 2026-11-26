import { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import { shiftsAPI } from '../../api';
import { useAuth } from '../../context/AuthContext';
import { useTranslation } from '../../i18n/i18nContext';

/**
 * Warns the cashier when this till has NO drawer open, and lets them open one.
 *
 * SELLING WITHOUT A SHIFT IS ALLOWED
 *
 * Blocking it would stop a shop trading because of paperwork, which is never the right
 * trade. But that money then belongs to no cash-up and nothing checks it, so the state
 * has to be visible at the till rather than discovered a week later in a report.
 *
 * Hence a strip in that case only, with a button; opening takes one number — what is in
 * the drawer right now. An open till renders nothing: it is the ordinary state, there is
 * nothing to act on, and the banner that used to announce it also put the drawer total
 * on a screen that faces the counter.
 */
export default function ShiftBanner({ storeId, onChange }) {
  const { t } = useTranslation();
  const { hasPermission } = useAuth();
  const canRun = hasPermission('shifts', 'write');

  const [shift, setShift] = useState(null);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState(false);
  const [float, setFloat] = useState('');

  const load = useCallback(async () => {
    if (!storeId) { setShift(null); setLoading(false); return; }
    try {
      const { data } = await shiftsAPI.current(storeId);
      setShift(data.data);
      onChange?.(data.data);
    } catch {
      setShift(null);
    } finally {
      setLoading(false);
    }
  }, [storeId, onChange]);

  useEffect(() => { load(); }, [load]);

  const open = async () => {
    const value = Number(float);
    if (!Number.isFinite(value) || value < 0) { toast.error(t('shifts.float_required')); return; }
    try {
      await shiftsAPI.open({ store_id: storeId, opening_float: value });
      toast.success(t('shifts.opened'));
      setOpening(false);
      setFloat('');
      await load();
    } catch (err) {
      toast.error(err.response?.data?.message || t('common.failed'));
    }
  };

  if (loading || !storeId) return null;

  // AN OPEN TILL DRAWS NOTHING.
  //
  // This used to be a green strip naming the shift and printing the drawer total. Two
  // things were wrong with it: an open till is the ordinary state, so a banner that is
  // on screen all day stops being read; and the POS screen faces the counter, so that
  // total sat in front of whoever was being served. Removed on request. The till page
  // is one click away in the menu and still holds the figure and the cash-up.
  //
  // The component is NOT removed with it. POSPage reads the shift back through onChange
  // to decide whether a sale needs a seller passcode, so this still has work to do with
  // nothing to show.
  if (shift) return null;

  return (
    <div className="pos-shift-strip pos-shift-strip--closed" data-testid="pos-shift-closed">
      <span>{t('shifts.none_open_here')}</span>
      {canRun && (opening ? (
        <span className="pos-shift-open-inline">
          <input type="number" step="0.01" min="0" className="form-input"
            placeholder={t('shifts.float_placeholder')} data-testid="pos-shift-float"
            value={float} onChange={(e) => setFloat(e.target.value)} />
          <button className="btn btn-sm btn-primary" onClick={open} data-testid="pos-shift-open-submit">
            {t('shifts.start_shift')}
          </button>
          <button className="btn btn-sm btn-secondary" onClick={() => setOpening(false)}>
            {t('common.cancel')}
          </button>
        </span>
      ) : (
        <button className="btn btn-sm btn-primary" onClick={() => setOpening(true)}
          data-testid="pos-shift-start">
          {t('shifts.start_shift')}
        </button>
      ))}
    </div>
  );
}
