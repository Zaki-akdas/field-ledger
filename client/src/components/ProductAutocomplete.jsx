import { useMemo, useRef, useState } from 'react';
import { money } from '../lib/format.js';
import { useI18n } from '../lib/i18n.jsx';
import { cx } from './ui.jsx';

/**
 * Live multi-word product name autocomplete for Shortage, Return, and any
 * item-entry field. Activates as soon as the user types 2+ characters (or
 * focuses with matching text), ranking bill order items first, then prefix
 * matches, then live-stock SKUs from the synced ERP catalog.
 */
export default function ProductAutocomplete({
  value,
  onChange,
  onSelect,
  orderItems = [],
  catalog = [],
  placeholder,
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef(null);

  const suggestions = useMemo(() => {
    const q = String(value || '').trim().toLowerCase();
    if (q.length < 2) return [];
    const tokens = q.split(/\s+/).filter(Boolean);

    const pool = [];
    const seen = new Set();

    for (const it of orderItems) {
      const name = String(it.item_name || '').trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const qty = Number(it.qty) || 0;
      const amt = Number(it.amount) || 0;
      const rate = qty > 0 && amt > 0 ? Math.round((amt / qty) * 100) / 100 : Number(it.unit_price) || 0;
      pool.push({
        key: `ord-${it.id}`,
        name,
        rate,
        mrp: null,
        category: it.unit ? `${it.qty} ${it.unit}` : null,
        pcs_per_box: null,
        live_pcs: null,
        near_expiry: false,
        min_days_left: null,
        on_bill: true,
        erp_id: it.item_code || '',
      });
    }

    for (const p of catalog) {
      const name = String(p.name || '').trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      pool.push({
        key: `cat-${p.id}`,
        name,
        rate: Number(p.default_rate) || 0,
        mrp: p.mrp != null ? Number(p.mrp) : null,
        category: p.category || null,
        pcs_per_box: p.pcs_per_box ? Number(p.pcs_per_box) : null,
        live_pcs: p.live_pcs != null ? Number(p.live_pcs) : 0,
        near_expiry: Boolean(p.near_expiry),
        min_days_left: p.min_days_left ?? null,
        on_bill: false,
        erp_id: p.erp_id || '',
      });
    }

    const scored = [];
    for (const item of pool) {
      const hay = `${item.name} ${item.category || ''} ${item.erp_id || ''}`.toLowerCase();
      if (!tokens.every((tok) => hay.includes(tok))) continue;
      const nLower = item.name.toLowerCase();
      let score = 0;
      if (item.on_bill) score += 100;
      if (nLower.startsWith(q)) score += 60;
      else if (tokens.every((tok) => nLower.includes(tok))) score += 30;
      if (tokens.some((tok) => nLower.split(/\s+/).some((w) => w.startsWith(tok)))) score += 20;
      if ((item.live_pcs || 0) > 0) score += 10;
      scored.push({ item, score });
    }

    scored.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));
    return scored.slice(0, 10).map((s) => s.item);
  }, [value, orderItems, catalog]);

  const showMenu = open && String(value || '').trim().length >= 2 && suggestions.length > 0;

  const choose = (item) => {
    setOpen(false);
    setActiveIdx(0);
    onSelect?.(item);
  };

  const onKeyDown = (e) => {
    if (!showMenu) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => (i - 1 + suggestions.length) % suggestions.length);
    } else if (e.key === 'Enter' && suggestions[activeIdx]) {
      e.preventDefault();
      choose(suggestions[activeIdx]);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  return (
    <div className="relative">
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => {
          onChange?.(e.target.value);
          setOpen(true);
          setActiveIdx(0);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 140)}
        onKeyDown={onKeyDown}
        placeholder={placeholder || t('Type 2–3 letters or words to search…')}
        autoComplete="off"
        role="combobox"
        aria-expanded={showMenu}
        aria-autocomplete="list"
        className="input"
      />

      {showMenu && (
        <ul
          role="listbox"
          className="absolute inset-x-0 top-full z-40 mt-1 max-h-64 overflow-y-auto rounded-xl border border-line-strong bg-surface py-1 shadow-raise"
        >
          {suggestions.map((item, idx) => {
            const active = idx === activeIdx;
            return (
              <li
                key={item.key}
                role="option"
                aria-selected={active}
                onMouseDown={(e) => { e.preventDefault(); choose(item); }}
                onMouseEnter={() => setActiveIdx(idx)}
                className={cx(
                  'cursor-pointer px-3 py-2 text-left transition-colors',
                  active ? 'bg-paper text-ink' : 'hover:bg-paper/60',
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="min-w-0 flex-1 text-[13.5px] font-medium leading-snug text-ink">
                    {item.name}
                  </p>
                  {item.rate > 0 && (
                    <span className="num shrink-0 text-[12.5px] font-medium text-ink-soft">
                      ₹{money(item.rate)}
                    </span>
                  )}
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-faint">
                  {item.on_bill && (
                    <span className="rounded bg-settled-tint px-1.5 py-0.5 font-medium text-settled-deep">
                      {t('On bill')}
                    </span>
                  )}
                  {item.category && <span>{item.category}</span>}
                  {item.mrp != null && <span className="num">· MRP ₹{money(item.mrp)}</span>}
                  {item.pcs_per_box > 1 && <span className="num">· {item.pcs_per_box}/box</span>}
                  {item.live_pcs > 0 && <span className="num">· {Math.round(item.live_pcs).toLocaleString('en-IN')} pcs</span>}
                  {item.near_expiry && (
                    <span className="rounded bg-attention-tint px-1.5 py-0.5 font-medium text-attention-deep">
                      {t('Near expiry')}{item.min_days_left != null ? ` (${item.min_days_left}d)` : ''}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
