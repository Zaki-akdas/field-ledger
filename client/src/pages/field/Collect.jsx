import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useApi, useTitle, fileToCompressedDataUrl, newId } from '../../lib/hooks.js';
import { useSync, useToast } from '../../lib/context.jsx';
import { api, ApiError } from '../../lib/api.js';
import { money, shiftISO, todayISO } from '../../lib/format.js';
import { originOf } from '../../lib/fieldBack.js';
import { useI18n } from '../../lib/i18n.jsx';
import DenomGrid, { decompose, totalOf } from '../../components/DenomGrid.jsx';
import UpiQr from '../../components/UpiQr.jsx';
import {
  Btn, Card, ErrorNote, Field, Input, Loading, Select, cx,
} from '../../components/ui.jsx';
import { FieldHeader } from '../../components/FieldLayout.jsx';

const MODES = [
  { key: 'cash', label: 'Cash' },
  { key: 'online', label: 'Online' },
  { key: 'cheque', label: 'Cheque' },
  { key: 'credit_note', label: 'Credit note' },
  { key: 'cash_discount', label: 'Cash discount (CD)' },
  { key: 'crd', label: 'CRD (Credit)' },
];

const CD_PCTS = [1, 2, 3, 5];
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const CN_REASONS = ['Rate difference', 'Returned empty crates', 'Scheme credit', 'Damaged goods adjustment', 'Other'];
const BANKS = ['HDFC Bank', 'ICICI Bank', 'State Bank of India', 'Axis Bank', 'Bank of India', 'Punjab National Bank', 'Kotak Mahindra Bank', 'Other'];

async function attach(file, online) {
  if (!file) return {};
  if (online) {
    try {
      const fd = new FormData();
      fd.append('file', file);
      const r = await api.upload('/attachments', fd);
      return { attachment: r.path };
    } catch (err) {
      if (!(err instanceof ApiError && err.offline)) throw err;
    }
  }
  return { attachment_data: await fileToCompressedDataUrl(file) };
}

export default function Collect() {
  const { id } = useParams();
  useTitle('Collect');
  const { t } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  // Where the salesman tapped the bill from — return there after saving,
  // and keep the origin on the bill link when backing out to the detail.
  const back = originOf(location);
  const { push } = useToast();
  const { online, save } = useSync();
  const { data, loading } = useApi(`/bills/${id}`);

  const [modes, setModes] = useState(['cash']);
  const [counts, setCounts] = useState({});
  const [change, setChange] = useState({ amount: '', mode: 'cash', note: '' });
  const [changeOpen, setChangeOpen] = useState(false);
  const [online_, setOnlineEntry] = useState({ amount: '', ref_no: '', note: '', file: null });
  const [cheque, setCheque] = useState({ amount: '', ref_no: '', bank: '', cheque_date: '', file: null });
  const [credit, setCredit] = useState({ amount: '', ref_no: '', note: '' });
  const [cd, setCd] = useState({ amount: '', note: '' });
  const [crd, setCrd] = useState({ due_date: shiftISO(todayISO(), 7), note: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [ratio, setRatio] = useState(null);        // cash % of the split — null = untouched
  const [usual, setUsual] = useState(null);        // this shop's learned payment pattern
  const [usualDone, setUsualDone] = useState(false); // auto-applied at most once per visit
  const collClientIdRef = useRef(newId());
  const crdClientIdRef = useRef(newId());
  const collSavedRef = useRef(false);

  const bill = data?.bill;
  const outstanding = bill ? Math.max(0, bill.expected_amount - bill.collected_amount) : 0;

  // This shop's usual payment mix, from its settled history — offered as a
  // one-tap chip and auto-filled the first time the screen opens.
  useEffect(() => {
    let alive = true;
    if (bill?.shop_id) {
      api.get(`/shops/${bill.shop_id}/payment-pattern`)
        .then((r) => { if (alive) setUsual(r.pattern); })
        .catch(() => { /* offline: the chips just lose the Usual option */ });
    }
    return () => { alive = false; };
  }, [bill?.shop_id]);

  const usualCashPct = usual && usual.total > 0 ? Math.round((usual.cash / usual.total) * 100) : null;

  // Auto-fill the usual split once, when the screen opens clean. A shop that
  // always pays cash gets no auto-fill (nothing to split); a revisit with a
  // draft in progress is never overwritten.
  useEffect(() => {
    if (!bill || usualDone) return;
    const touched = online_.amount || cheque.amount || credit.amount || cd.amount || change.amount
      || Object.values(counts).some((c) => Number(c) > 0);
    if (touched) { setUsualDone(true); return; }
    const pct = usualCashPct;
    if (pct == null || pct >= 100) return;
    const cashAmt = Math.ceil((outstanding * pct) / 100);
    const onlineAmt = outstanding - cashAmt;
    if (onlineAmt <= 0) return;
    setRatio(pct);
    setModes((m) => {
      const next = new Set(m);
      if (cashAmt > 0) next.add('cash');
      else next.delete('cash');
      next.add('online');
      return MODES.map((x) => x.key).filter((k) => next.has(k));
    });
    if (cashAmt > 0) setCounts(decompose(cashAmt));
    setOnlineEntry((o) => ({ ...o, amount: String(onlineAmt) }));
    setUsualDone(true);
    push(t('Usual here: {cashPct}% cash · {onlinePct}% online — filled it in.', { cashPct: pct, onlinePct: 100 - pct }), 'success');
  }, [bill, usualDone, usualCashPct, outstanding, counts, change.amount, online_, cheque, credit, cd, push, t]);

  const hasCash = modes.includes('cash');
  const hasOnline = modes.includes('online');
  const hasCheque = modes.includes('cheque');
  const hasCredit = modes.includes('credit_note');
  const hasCd = modes.includes('cash_discount');
  const hasCrd = modes.includes('crd');

  const cashReceived = useMemo(() => (hasCash ? totalOf(counts) : 0), [hasCash, counts]);
  const changeAmt = hasCash ? Math.max(0, round2(Number(change.amount) || 0)) : 0;
  const cashTotal = hasCash ? Math.max(0, round2(cashReceived - changeAmt)) : 0;
  const total = useMemo(
    () => round2(cashTotal
      + (hasOnline ? Number(online_.amount) || 0 : 0)
      + (hasCheque ? Number(cheque.amount) || 0 : 0)
      + (hasCredit ? Number(credit.amount) || 0 : 0)
      + (hasCd ? Number(cd.amount) || 0 : 0)),
    [cashTotal, hasOnline, hasCheque, hasCredit, hasCd, online_, cheque, credit, cd],
  );

  // Custom split at the chosen ratio: whatever the other modes haven't
  // covered is divided cash/online. The odd rupee goes to cash — notes and
  // coins absorb it more naturally than a bank transfer.
  const otherTotal = (hasCheque ? Number(cheque.amount) || 0 : 0)
    + (hasCredit ? Number(credit.amount) || 0 : 0)
    + (hasCd ? Number(cd.amount) || 0 : 0);
  const restOutstanding = Math.max(0, outstanding - otherTotal);
  const cashBalanceDue = Math.max(0, round2(outstanding - total + cashTotal));
  const cashExcess = hasCash && cashReceived > cashBalanceDue + 0.5 ? round2(cashReceived - cashBalanceDue) : 0;
  const changeChips = useMemo(() => {
    if (cashBalanceDue <= 0) return [];
    const cands = [
      Math.ceil(cashBalanceDue / 100) * 100,
      Math.ceil(cashBalanceDue / 500) * 500,
    ].filter((n) => n > cashBalanceDue + 0.5);
    return [...new Set(cands)].map((n) => ({ note: n, ret: round2(n - cashBalanceDue) }));
  }, [cashBalanceDue]);
  const changeBreakdown = useMemo(() => {
    if (changeAmt <= 0 || change.mode !== 'cash') return '';
    return Object.entries(decompose(changeAmt))
      .sort(([a], [b]) => Number(b) - Number(a))
      .map(([d, c]) => `${c}×₹${d}`)
      .join(' · ');
  }, [changeAmt, change.mode]);
  const pct = ratio ?? 50;
  const cashShare = Math.ceil((restOutstanding * pct) / 100);
  const onlineShare = restOutstanding - cashShare;
  const canSplit = restOutstanding > 1 && onlineShare > 0;
  const applySplit = () => {
    setModes((m) => {
      const next = new Set(m);
      if (cashShare > 0) next.add('cash');
      if (onlineShare > 0) next.add('online');
      return MODES.map((x) => x.key).filter((k) => next.has(k));
    });
    if (cashShare > 0) setCounts(decompose(cashShare));
    if (onlineShare > 0) setOnlineEntry((o) => ({ ...o, amount: String(onlineShare) }));
  };

  const toggleMode = (key) => setModes((m) => (m.includes(key) ? m.filter((x) => x !== key) : [...m, key]));

  const fillCash = (amount) => {
    setCounts(decompose(amount));
    setChange((c) => (c.amount ? { ...c, amount: '' } : c));
  };

  const applyRoundNote = (note, ret) => {
    setCounts(decompose(note));
    setChange((c) => ({ ...c, amount: String(ret) }));
    setChangeOpen(true);
  };

  const clearCash = () => {
    setCounts({});
    setChange({ amount: '', mode: 'cash', note: '' });
    setChangeOpen(false);
  };

  const crdBalance = hasCrd ? Math.max(0, round2(outstanding - total)) : 0;

  const validate = () => {
    if (hasCash && change.amount !== '' && Number(change.amount) < 0) {
      return t('Change returned cannot be negative.');
    }
    if (hasCash && changeAmt > 0 && cashReceived <= 0) {
      return t('Count the cash received before entering change returned.');
    }
    if (hasCash && changeAmt > 0 && changeAmt >= cashReceived) {
      return t('Change returned must be less than the cash received.');
    }
    if (hasOnline && online_.amount !== '' && Number(online_.amount) < 0) return t('Online amount cannot be negative.');
    if (hasCheque && cheque.amount !== '' && Number(cheque.amount) < 0) return t('Cheque amount cannot be negative.');
    if (hasCredit && credit.amount !== '' && Number(credit.amount) < 0) return t('Credit note amount cannot be negative.');
    if (hasCd && cd.amount !== '' && Number(cd.amount) < 0) return t('Cash discount amount cannot be negative.');
    if (total <= 0 && !hasCrd) return t('Enter an amount in at least one mode before saving.');
    if (hasCrd && crdBalance <= 0.5 && total <= 0) return t('This bill has no balance left to mark as CRD.');
    if (total > outstanding + 1) return t('You’ve entered ₹{entered} but only ₹{outstanding} is outstanding on this bill.', { entered: money(total), outstanding: money(outstanding) });
    if (modes.includes('cheque') && (Number(cheque.amount) || 0) > 0 && (!cheque.ref_no.trim() || !cheque.bank)) return t('Add the cheque number and the bank name.');
    if (modes.includes('credit_note') && (Number(credit.amount) || 0) > 0 && !credit.ref_no.trim()) return t('Add the credit note number.');
    return null;
  };

  const submit = async () => {
    const problem = validate();
    if (problem) { setError(problem); return; }
    setError(null);
    setBusy(true);
    try {
      const entries = [];
      if (hasCash && cashTotal > 0) {
        const cashEntry = {
          mode: 'cash',
          amount: cashTotal,
          denominations: Object.entries(counts)
            .filter(([, c]) => Number(c) > 0)
            .map(([denom, count]) => ({ denom: Number(denom), count: Number(count) })),
        };
        if (changeAmt > 0) {
          cashEntry.tendered_amount = cashReceived;
          cashEntry.change_returned = changeAmt;
          cashEntry.change_mode = change.mode === 'online' ? 'online' : 'cash';
          if (change.note.trim()) cashEntry.note = change.note.trim();
        }
        entries.push(cashEntry);
      }
      if (hasOnline && (Number(online_.amount) || 0) > 0) {
        entries.push({ mode: 'online', amount: Number(online_.amount), ref_no: online_.ref_no.trim(), note: online_.note.trim(), ...(await attach(online_.file, online)) });
      }
      if (hasCheque && (Number(cheque.amount) || 0) > 0) {
        entries.push({
          mode: 'cheque', amount: Number(cheque.amount), ref_no: cheque.ref_no.trim(),
          bank: cheque.bank, cheque_date: cheque.cheque_date || null, ...(await attach(cheque.file, online)),
        });
      }
      if (hasCredit && (Number(credit.amount) || 0) > 0) {
        entries.push({ mode: 'credit_note', amount: Number(credit.amount), ref_no: credit.ref_no.trim(), note: credit.note });
      }
      if (hasCd && (Number(cd.amount) || 0) > 0) {
        entries.push({ mode: 'cash_discount', amount: Number(cd.amount), note: cd.note.trim() || 'Cash discount (CD)' });
      }

      let queuedAny = false;
      if (entries.length > 0 && !collSavedRef.current) {
        const payload = { bill_id: Number(id), entries, client_id: collClientIdRef.current };
        const result = await save({
          type: 'collection',
          payload,
          label: `Collection · ${bill?.invoice_no} · ₹${money(total)}`,
        });
        collSavedRef.current = true;
        if (result.queued) queuedAny = true;
      }

      const shouldMarkCrd = hasCrd && crdBalance > 0.5;
      if (shouldMarkCrd) {
        const crdResult = await save({
          type: 'bill-crd',
          payload: {
            bill_id: Number(id),
            crd_amount: crdBalance,
            due_date: crd.due_date || null,
            note: crd.note.trim() || null,
            client_id: crdClientIdRef.current,
          },
          label: `CRD · ${bill?.invoice_no} · ₹${money(crdBalance)}`,
        });
        if (crdResult.queued) queuedAny = true;
      }

      collClientIdRef.current = newId();
      crdClientIdRef.current = newId();
      collSavedRef.current = false;

      if (queuedAny) {
        push(t(shouldMarkCrd && entries.length === 0 ? 'No signal — CRD bill saved on this phone.' : 'No signal — collection saved on this phone. It will sync on its own.'), 'success');
      } else if (shouldMarkCrd && entries.length === 0) {
        push(t('Marked CRD — ₹{amount} on credit for {invoice}.', { amount: money(crdBalance), invoice: bill?.invoice_no }), 'success');
      } else if (shouldMarkCrd) {
        push(t('Saved ₹{amount} + ₹{crd} marked CRD against {invoice}.', { amount: money(total), crd: money(crdBalance), invoice: bill?.invoice_no }), 'success');
      } else {
        push(t('Collection saved — ₹{amount} against {invoice}.', { amount: money(total), invoice: bill?.invoice_no }), 'success');
      }
      navigate(back ?? '/field/collect', { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <Loading label={t('Opening bill…')} />;
  if (!bill) return <div className="py-10"><ErrorNote>{t('Bill not found.')}</ErrorNote></div>;

  const shortfall = outstanding - total;

  return (
    <div className="pb-28">
      <FieldHeader title={bill ? t('Collect · {invoice}', { invoice: bill.invoice_no }) : t('Collect')} back={`/field/bills/${id}`} backState={back ? { back } : undefined} />

      <Card className="p-4">
        <p className="num text-[13.5px] text-ink-soft">{bill.invoice_no}</p>
        <p className="mt-0.5 text-[17px] font-semibold leading-tight tracking-tight">{bill.shop_name}</p>
        <div className="mt-3 flex items-end justify-between gap-3 border-t border-line pt-3">
          <div>
            <p className="text-[11.5px] uppercase tracking-wider text-ink-faint">{t('To collect')}</p>
            <p className="num text-[26px] leading-none font-medium">₹{money(outstanding)}</p>
          </div>
          {(bill.collected_amount || 0) > 0 && (
            <p className="num text-[12.5px] text-settled">{t('₹{amount} already in', { amount: money(bill.collected_amount) })}</p>
          )}
        </div>
      </Card>

      <div className="mt-5">
        <p className="label">{t('How was this paid?')}</p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-1.5">
          {MODES.map((m) => {
            const on = modes.includes(m.key);
            return (
              <button
                key={m.key}
                type="button"
                onClick={() => toggleMode(m.key)}
                aria-pressed={on}
                className={cx(
                  'flex h-12 items-center justify-center rounded-lg border px-2 text-center text-[13.5px] font-medium leading-tight transition-colors active:scale-[0.97] sm:h-11 sm:text-[12.5px]',
                  on ? 'border-ink bg-ink text-paper' : 'border-line bg-surface text-ink-soft hover:border-line-strong active:bg-paper',
                )}
              >
                {t(m.label)}
              </button>
            );
          })}
        </div>
        <p className="mt-1.5 text-[12px] text-ink-faint">{t('Pick any combination — most bills are split.')}</p>
        {canSplit && (
          <div className="anim-fade mt-2.5 rounded-lg border border-line bg-surface p-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {[...new Set([25, 50, 75, ...(usualCashPct != null ? [usualCashPct] : [])])].sort((a, b) => a - b).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setRatio(p)}
                  aria-pressed={pct === p}
                  className={cx(
                    'num h-9 rounded-full border px-3 text-[12.5px] font-medium transition-colors active:scale-[0.97]',
                    pct === p ? 'border-ink bg-ink text-paper' : 'border-line bg-paper text-ink-soft hover:border-line-strong active:bg-paper',
                  )}
                >
                  {usualCashPct === p ? t('Usual {cash}/{online}', { cash: p, online: 100 - p }) : `${p}/${100 - p}`}
                </button>
              ))}
              <span className="ml-auto text-[11.5px] text-ink-faint">{t('cash / online')}</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={pct}
              onChange={(e) => setRatio(Number(e.target.value))}
              aria-label={t('Cash share of the split')}
              className="mt-3 w-full accent-ink"
            />
            <div className="flex justify-between text-[11px] text-ink-faint">
              <span>{t('all cash')}</span>
              <span className="num">{pct}/{100 - pct}</span>
              <span>{t('all online')}</span>
            </div>
            <Btn size="sm" variant="ghost" block className="mt-2.5" onClick={applySplit}>
              {t('Split {cash}/{online} · ₹{cashAmt} cash + ₹{onlineAmt} online', {
                cash: pct,
                online: 100 - pct,
                cashAmt: money(cashShare),
                onlineAmt: money(onlineShare),
              })}
            </Btn>
          </div>
        )}
      </div>

      {modes.includes('cash') && (
        <Card className="mt-4 p-4">
          <div className="flex items-end justify-between gap-3">
            <div>
              <p className="text-[13px] font-semibold uppercase tracking-wider text-ink-soft">{t('Cash')}</p>
              <p className="text-[12px] text-ink-faint">{t('Count the bundle — notes, then coins')}</p>
            </div>
            <div className="text-right">
              <p className="num text-[22px] leading-none font-medium">₹{money(cashTotal)}</p>
              {changeAmt > 0 && (
                <p className="num mt-1 text-[11.5px] text-ink-faint">
                  {t('₹{received} − ₹{change}', { received: money(cashReceived), change: money(changeAmt) })}
                </p>
              )}
            </div>
          </div>

          <DenomGrid counts={counts} onChange={setCounts} className="mt-3.5" />

          {cashExcess > 0 && Math.abs(changeAmt - cashExcess) > 0.5 && (
            <div className="anim-fade mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-attention/30 bg-attention-tint px-3 py-2.5">
              <p className="text-[12.5px] text-ink">
                {t('₹{received} received — ₹{extra} extra for change?', { received: money(cashReceived), extra: money(cashExcess) })}
              </p>
              <Btn
                size="sm"
                onClick={() => {
                  setChange((c) => ({ ...c, amount: String(cashExcess) }));
                  setChangeOpen(true);
                }}
              >
                {t('Return ₹{amount} change', { amount: money(cashExcess) })}
              </Btn>
            </div>
          )}

          {(changeOpen || changeAmt > 0) && (
            <div className="anim-fade mt-3.5 rounded-lg border border-line bg-paper p-3 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-[12.5px] font-semibold text-ink">{t('Change returned')}</p>
                  <p className="text-[11.5px] text-ink-faint">{t('Shopkeeper gave a bigger note? Enter the change returned so only the net amount hits the bill.')}</p>
                </div>
                {changeAmt > 0 && (
                  <button
                    type="button"
                    className="shrink-0 text-[12px] text-ink-soft underline underline-offset-2 hover:text-ink"
                    onClick={() => setChange({ amount: '', mode: 'cash', note: '' })}
                  >
                    {t('Clear')}
                  </button>
                )}
              </div>

              {changeChips.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {changeChips.map((chip) => (
                    <button
                      key={chip.note}
                      type="button"
                      onClick={() => applyRoundNote(chip.note, chip.ret)}
                      className={cx(
                        'num h-8 rounded-full border px-3 text-[12px] font-medium transition-colors active:scale-[0.97]',
                        cashReceived === chip.note && Math.abs(changeAmt - chip.ret) < 0.5
                          ? 'border-ink bg-ink text-paper'
                          : 'border-line bg-surface text-ink-soft hover:border-line-strong hover:text-ink',
                      )}
                    >
                      {t('₹{note} · return ₹{ret}', { note: money(chip.note), ret: money(chip.ret) })}
                    </button>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <Field label={t('Change returned (₹)')}>
                  <Input
                    mono
                    inputMode="decimal"
                    value={change.amount}
                    onChange={(e) => setChange((c) => ({ ...c, amount: e.target.value }))}
                    placeholder="0"
                  />
                </Field>
                <Field label={t('Change given via')}>
                  <Select value={change.mode} onChange={(e) => setChange((c) => ({ ...c, mode: e.target.value }))}>
                    <option value="cash">{t('Cash')}</option>
                    <option value="online">{t('Online / UPI')}</option>
                  </Select>
                </Field>
              </div>

              <Field label={t('Note (optional)')}>
                <Input
                  value={change.note}
                  onChange={(e) => setChange((c) => ({ ...c, note: e.target.value }))}
                  placeholder={t('e.g. Returned ₹70 via GPay')}
                />
              </Field>

              {changeAmt > 0 && change.mode === 'cash' && changeBreakdown && (
                <p className="num text-[12px] text-ink-soft">
                  {t('Give back ₹{amount}: {breakdown}', { amount: money(changeAmt), breakdown: changeBreakdown })}
                </p>
              )}

              {changeAmt > 0 && cashReceived > 0 && (
                <p className={cx('num text-[12.5px] font-medium', changeAmt >= cashReceived ? 'text-attention' : 'text-settled')}>
                  {changeAmt >= cashReceived
                    ? t('Change returned must be less than the cash received.')
                    : t('Received ₹{received} − Change ₹{change} = Net cash ₹{net}', {
                      received: money(cashReceived),
                      change: money(changeAmt),
                      net: money(cashTotal),
                    })}
                </p>
              )}
            </div>
          )}

          <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <Btn size="sm" onClick={() => fillCash(outstanding)}>{t('Fill ₹{amount}', { amount: money(outstanding) })}</Btn>
            <Btn size="sm" onClick={() => fillCash(cashBalanceDue)}>{t('Fill balance ₹{amount}', { amount: money(cashBalanceDue) })}</Btn>
            <Btn
              size="sm"
              variant={changeOpen || changeAmt > 0 ? 'primary' : 'secondary'}
              onClick={() => setChangeOpen((o) => !o)}
              aria-pressed={changeOpen || changeAmt > 0}
            >
              {t('Return change')}
            </Btn>
            <Btn size="sm" variant="ghost" onClick={clearCash}>{t('Clear')}</Btn>
          </div>
        </Card>
      )}

      {modes.includes('online') && (
        <Card className="mt-4 p-4 space-y-3">
          <div className="flex items-end justify-between">
            <p className="text-[13px] font-semibold uppercase tracking-wider text-ink-soft">{t('Online')}</p>
            <p className="num text-[20px] leading-none">₹{money(Number(online_.amount) || 0)}</p>
          </div>
          <UpiQr amount={Number(online_.amount) || 0} note={bill?.invoice_no || ''} />
          <Field label={t('Amount')}>
            <Input mono inputMode="decimal" value={online_.amount} onChange={(e) => setOnlineEntry({ ...online_, amount: e.target.value })} placeholder="0" />
          </Field>
          <Field label={t('UTR / reference number (optional)')} hint={t('Optional — helps the office match this against the bank statement.')}>
            <Input mono value={online_.ref_no} onChange={(e) => setOnlineEntry({ ...online_, ref_no: e.target.value })} placeholder="UTR123456789012" autoCapitalize="characters" />
          </Field>
          <Field label={t('Method (optional)')}>
            <Select value={online_.note} onChange={(e) => setOnlineEntry({ ...online_, note: e.target.value })}>
              <option value="">{t('Select…')}</option>
              <option>UPI — GPay</option>
              <option>UPI — PhonePe</option>
              <option>UPI — Paytm</option>
              <option>NEFT</option>
              <option>IMPS</option>
              <option>RTGS</option>
            </Select>
          </Field>
          <Field label={t('Screenshot (optional)')} hint={online ? '' : t('Photos attach after sync if there’s no signal.')}>
            <input
              type="file"
              accept="image/*"
              className="block w-full text-[13px] text-ink-soft file:mr-3 file:rounded-md file:border-0 file:bg-paper file:px-3 file:py-2 file:text-[13px] file:font-medium file:text-ink"
              onChange={(e) => setOnlineEntry({ ...online_, file: e.target.files?.[0] || null })}
            />
          </Field>
        </Card>
      )}

      {modes.includes('cheque') && (
        <Card className="mt-4 p-4 space-y-3">
          <div className="flex items-end justify-between">
            <p className="text-[13px] font-semibold uppercase tracking-wider text-ink-soft">{t('Cheque')}</p>
            <p className="num text-[20px] leading-none">₹{money(Number(cheque.amount) || 0)}</p>
          </div>
          <Field label={t('Amount')}>
            <Input mono inputMode="decimal" value={cheque.amount} onChange={(e) => setCheque({ ...cheque, amount: e.target.value })} placeholder="0" />
          </Field>
          <Field label={t('Cheque number')}>
            <Input mono value={cheque.ref_no} onChange={(e) => setCheque({ ...cheque, ref_no: e.target.value })} placeholder="000123" inputMode="numeric" />
          </Field>
          <Field label={t('Bank')}>
            <Select value={cheque.bank} onChange={(e) => setCheque({ ...cheque, bank: e.target.value })}>
              <option value="">{t('Select bank…')}</option>
              {BANKS.map((b) => <option key={b} value={b}>{t(b)}</option>)}
            </Select>
          </Field>
          <Field label={t('Cheque date')}>
            <Input type="date" mono value={cheque.cheque_date} onChange={(e) => setCheque({ ...cheque, cheque_date: e.target.value })} />
          </Field>
          <Field label={t('Photo of the cheque (optional)')}>
            <input
              type="file"
              accept="image/*"
              className="block w-full text-[13px] text-ink-soft file:mr-3 file:rounded-md file:border-0 file:bg-paper file:px-3 file:py-2 file:text-[13px] file:font-medium file:text-ink"
              onChange={(e) => setCheque({ ...cheque, file: e.target.files?.[0] || null })}
            />
          </Field>
        </Card>
      )}

      {modes.includes('credit_note') && (
        <Card className="mt-4 p-4 space-y-3">
          <div className="flex items-end justify-between">
            <p className="text-[13px] font-semibold uppercase tracking-wider text-ink-soft">{t('Credit note')}</p>
            <p className="num text-[20px] leading-none">₹{money(Number(credit.amount) || 0)}</p>
          </div>
          <Field label={t('Amount')}>
            <Input mono inputMode="decimal" value={credit.amount} onChange={(e) => setCredit({ ...credit, amount: e.target.value })} placeholder="0" />
          </Field>
          <Field label={t('Credit note number')}>
            <Input mono value={credit.ref_no} onChange={(e) => setCredit({ ...credit, ref_no: e.target.value })} placeholder="CN/2026/1042" />
          </Field>
          <Field label={t('Reason')}>
            <Select value={credit.note} onChange={(e) => setCredit({ ...credit, note: e.target.value })}>
              <option value="">{t('Select reason…')}</option>
              {CN_REASONS.map((r) => <option key={r} value={r}>{t(r)}</option>)}
            </Select>
          </Field>
        </Card>
      )}

      {modes.includes('cash_discount') && (
        <Card className="mt-4 p-4 space-y-3">
          <div className="flex items-end justify-between">
            <div>
              <p className="text-[13px] font-semibold uppercase tracking-wider text-ink-soft">{t('Cash discount (CD)')}</p>
              <p className="text-[12px] text-ink-faint">{t('Discount allowed on prompt or cash payment')}</p>
            </div>
            <p className="num text-[20px] leading-none">₹{money(Number(cd.amount) || 0)}</p>
          </div>
          {outstanding > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {CD_PCTS.map((p) => {
                const amt = Math.round(((outstanding * p) / 100) * 100) / 100;
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setCd({ amount: String(amt), note: `${p}% CD` })}
                    className="num h-8 rounded-full border border-line bg-paper px-3 text-[12px] font-medium text-ink-soft hover:border-line-strong hover:text-ink"
                  >
                    {p}% · ₹{money(amt)}
                  </button>
                );
              })}
            </div>
          )}
          <Field label={t('Discount amount')}>
            <Input mono inputMode="decimal" value={cd.amount} onChange={(e) => setCd({ ...cd, amount: e.target.value })} placeholder="0" />
          </Field>
          <Field label={t('Note (optional)')}>
            <Input value={cd.note} onChange={(e) => setCd({ ...cd, note: e.target.value })} placeholder={t('e.g. 2% CD on spot cash')} />
          </Field>
        </Card>
      )}

      {modes.includes('crd') && (
        <Card className="mt-4 p-4 space-y-3 border-attention/35">
          <div className="flex items-end justify-between gap-2">
            <div>
              <p className="text-[13px] font-semibold uppercase tracking-wider text-attention-deep">{t('CRD (Credit bill)')}</p>
              <p className="text-[12px] text-ink-faint">{t('Leave remaining balance on credit — tracked separately in CRD bills report.')}</p>
            </div>
            <p className="num text-[20px] leading-none font-semibold text-attention">₹{money(crdBalance)}</p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {[7, 15, 30].map((d) => {
              const targetDate = shiftISO(todayISO(), d);
              const active = crd.due_date === targetDate;
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => setCrd((c) => ({ ...c, due_date: targetDate }))}
                  className={cx(
                    'num h-8 rounded-full border px-3 text-[12px] font-medium transition-colors',
                    active ? 'border-ink bg-ink text-paper' : 'border-line bg-paper text-ink-soft hover:border-line-strong',
                  )}
                >
                  +{d} {t('days')}
                </button>
              );
            })}
          </div>
          <Field label={t('CRD due date')}>
            <Input type="date" mono value={crd.due_date} onChange={(e) => setCrd((c) => ({ ...c, due_date: e.target.value }))} />
          </Field>
          <Field label={t('Credit note / promise (optional)')}>
            <Input
              value={crd.note}
              onChange={(e) => setCrd((c) => ({ ...c, note: e.target.value }))}
              placeholder={t('e.g. Will pay next Tuesday')}
              maxLength={200}
            />
          </Field>
        </Card>
      )}

      <ErrorNote className="mt-4">{error}</ErrorNote>

      {/* Sticky total + the one action that matters. Sits just above the
          bottom nav — whose height grows at lg (larger tab padding), so the
          offset follows it there. */}
      <div className="fixed inset-x-0 bottom-[calc(64px+env(safe-area-inset-bottom))] z-30 border-t border-line bg-surface/95 backdrop-blur lg:bottom-[calc(88px+env(safe-area-inset-bottom))]">
        <div className="mx-auto max-w-[560px] px-4 py-3 lg:max-w-[760px]">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <span className="text-[12.5px] text-ink-soft">{t('Collecting')}</span>
            <span className="flex items-baseline gap-2">
              <span className="num text-[20px] font-medium">₹{money(total)}</span>
              <span className="num text-[12.5px] text-ink-faint">{t('of ₹{amount}', { amount: money(outstanding) })}</span>
            </span>
          </div>
          {hasCash && changeAmt > 0 && cashReceived > 0 && (
            <p className="num mb-1.5 text-[12px] text-ink-soft">
              {t('Cash received ₹{received} − Change ₹{change}', { received: money(cashReceived), change: money(changeAmt) })}
            </p>
          )}
          {total > 0 && shortfall > 1 && !hasCrd && (
            <p className="mb-2 text-[12.5px] text-attention">
              {t('₹{amount} will stay outstanding on this bill.', { amount: money(shortfall) })}
            </p>
          )}
          {hasCrd && crdBalance > 0.5 && (
            <p className="mb-2 text-[12.5px] text-attention-deep">
              {t('₹{amount} will be saved under CRD bills (due {date}).', { amount: money(crdBalance), date: crd.due_date || '—' })}
            </p>
          )}
          <Btn
            variant={hasCrd && total <= 0 ? 'primary' : 'settled'}
            size="lg"
            block
            disabled={busy || (total <= 0 && !hasCrd)}
            onClick={submit}
          >
            {busy
              ? t('Saving…')
              : hasCrd && total <= 0
                ? t('Mark CRD · ₹{amount}', { amount: money(crdBalance > 0 ? crdBalance : outstanding) })
                : hasCrd && crdBalance > 0.5
                  ? t('Save ₹{paid} + CRD ₹{crd}', { paid: money(total), crd: money(crdBalance) })
                  : t('Save collection · ₹{amount}', { amount: money(total) })}
          </Btn>
        </div>
      </div>
    </div>
  );
}
