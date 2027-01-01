import { useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/context.jsx';
import { useDarkMode } from '../lib/hooks.js';
import { LangToggle, useI18n } from '../lib/i18n.jsx';
import { BrandMark, Btn, ErrorNote, Field, Input, cx } from '../components/ui.jsx';
import { IconCheck, IconEye, IconEyeOff, IconMoon, IconSun } from '../components/icons.jsx';

export default function Login() {
  const { login, register, user } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const { dark, toggle: toggleDark } = useDarkMode();
  const [mode, setMode] = useState('signin');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [showPw, setShowPw] = useState(false);

  if (user) return <Navigate to={user.role === 'admin' ? '/admin' : '/field/start'} replace />;

  const land = (u) => {
    const intended = location.state?.from;
    const home = u.role === 'admin' ? '/admin' : '/field/start';
    const allowed = intended && (u.role === 'admin' ? intended.startsWith('/admin') : intended.startsWith('/field'));
    navigate(allowed ? intended : home, { replace: true });
  };

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'signin') {
        land(await login(code.trim(), password));
      } else {
        land(await register({ code: code.trim(), name: name.trim(), password }));
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-dvh flex flex-col lg:grid lg:grid-cols-2 bg-surface">
      {/* Quiet top bar on mobile so the screen reads as a product, not a raw form. */}
      <header className="flex items-center justify-between border-b border-line px-4 py-3 lg:hidden">
        <div className="flex items-center gap-2">
          <BrandMark size="sm" />
          <span className="text-[13.5px] font-semibold tracking-tight text-ink">{t('Field Ledger')}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <LangToggle />
          <button
            type="button"
            onClick={toggleDark}
            className="h-8 w-8 flex items-center justify-center rounded-lg text-ink-faint hover:text-ink hover:bg-paper transition-colors"
            aria-label={dark ? t('Switch to light mode') : t('Switch to dark mode')}
          >
            {dark ? <IconSun size={16} /> : <IconMoon size={16} />}
          </button>
        </div>
      </header>

      <section className="relative flex-1 flex items-center justify-center px-5 py-8 sm:px-10 sm:py-10">
        <div className="hidden lg:flex items-center gap-2 absolute right-6 top-5">
          <LangToggle />
          <button
            type="button"
            onClick={toggleDark}
            className="h-8 w-8 flex items-center justify-center rounded-lg text-ink-faint hover:text-ink hover:bg-paper transition-colors"
            aria-label={dark ? t('Switch to light mode') : t('Switch to dark mode')}
          >
            {dark ? <IconSun size={16} /> : <IconMoon size={16} />}
          </button>
        </div>
        <div className="anim-rise w-full max-w-sm">
          {/* Semantic page heading on both mobile and desktop */}
          <div className="mb-7">
            <p className="text-[12px] font-medium uppercase tracking-[0.18em] text-ink-faint lg:hidden">{t('Field Ledger')}</p>
            <h1 className="mt-1 text-[24px] font-semibold tracking-tight text-ink lg:text-[26px]">
              {mode === 'signin' ? t('Sign in') : t('Create your login')}
            </h1>
            <p className="mt-1 hidden text-[13.5px] text-ink-soft lg:block">
              {mode === 'signin' ? t('Enter your office code to open your book.') : t('Set up a field salesman account in seconds.')}
            </p>
          </div>

          <form onSubmit={submit} className="space-y-5">
            {/* Mode toggle — above the fields so switching feels like changing screens. */}
            <div className="flex rounded-lg border border-line bg-surface/60 p-0.5" role="tablist" aria-label={t('Sign in or create a login')}>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'signin'}
                onClick={() => { setMode('signin'); setError(null); setCode(''); setPassword(''); setName(''); }}
                className={cx(
                  'flex-1 rounded-md px-3 py-2.5 text-[13.5px] font-medium transition-colors min-h-[44px] flex items-center justify-center',
                  mode === 'signin' ? 'bg-ink text-paper' : 'text-ink-soft hover:bg-paper hover:text-ink'
                )}
              >
                {t('Sign in')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'signup'}
                onClick={() => { setMode('signup'); setError(null); setCode(''); setPassword(''); setName(''); }}
                className={cx(
                  'flex-1 rounded-md px-3 py-2.5 text-[13.5px] font-medium transition-colors min-h-[44px] flex items-center justify-center',
                  mode === 'signup' ? 'bg-ink text-paper' : 'text-ink-soft hover:bg-paper hover:text-ink'
                )}
              >
                {t('Create login')}
              </button>
            </div>

            <Field label={t('Login code')} hint={mode === 'signup' ? t('3-20 letters, numbers or dashes — e.g. RAMESH-S') : t('Your office gave you this.')}>
              <Input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="SLM-01"
                className="uppercase placeholder:normal-case"
                mono
                required
                autoFocus
              />
            </Field>

            {mode === 'signup' && (
              <Field label={t('Your name')}>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoComplete="name"
                  placeholder={t('Ramesh Yadav')}
                  maxLength={60}
                  required
                />
              </Field>
            )}

            <Field label={t('Password')} hint={mode === 'signup' ? t('At least 6 characters.') : undefined}>
              <div className="relative">
                <Input
                  type={showPw ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                  placeholder="••••••••"
                  minLength={mode === 'signup' ? 6 : undefined}
                  className="pr-11"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPw((v) => !v)}
                  aria-label={showPw ? t('Hide password') : t('Show password')}
                  className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-paper hover:text-ink"
                >
                  {showPw ? <IconEyeOff size={16} /> : <IconEye size={16} />}
                </button>
              </div>
            </Field>

            <ErrorNote>{error}</ErrorNote>

            <Btn type="submit" variant="primary" size="lg" block disabled={busy}>
              {busy ? (mode === 'signin' ? t('Signing in…') : t('Creating…')) : (mode === 'signin' ? t('Sign in') : t('Create login'))}
            </Btn>
          </form>

          <p className="mt-6 text-center text-[13px] text-ink-soft">
            {mode === 'signin' ? (
              <>
                <button type="button" onClick={() => { setMode('signup'); setError(null); setCode(''); setPassword(''); setName(''); }} className="font-medium text-ink underline underline-offset-4 hover:opacity-80">
                  {t('New salesman? Create your own login')}
                </button>
                <br />
                <span className="block mt-2 text-[12.5px] text-ink-faint">{t('Lost your login? Ask the back office to reset it.')}</span>
              </>
            ) : (
              <button type="button" onClick={() => { setMode('signin'); setError(null); setCode(''); setPassword(''); setName(''); }} className="font-medium text-ink underline underline-offset-4 hover:opacity-80">
                {t('Already have a login? Sign in')}
              </button>
            )}
          </p>

          {/* Footer hint — present on both modes so the screen doesn't feel naked. */}
          <p className="mt-5 text-[11.5px] text-ink-faint text-center">
            {t('Signup creates field accounts only. Office logins are provisioned privately.')}
          </p>
          <p className="mt-3 text-[11px] tracking-wide text-ink-faint/70 text-center">
            Made by Zaki
          </p>
        </div>
      </section>

      {/* Desktop side statement — bespoke ledger grid & highlights. */}
      <section className="ledger-grid-bg relative hidden lg:flex flex-col justify-between overflow-hidden bg-ink px-12 py-14 text-paper">
        <div>
          <div className="flex items-center gap-3">
            <BrandMark inverted />
            <p className="text-[14px] font-semibold uppercase tracking-[0.16em] text-paper/90">{t('Field Ledger')}</p>
          </div>
          <h2 className="mt-10 max-w-md text-[36px] font-semibold leading-[1.12] tracking-tight">
            {t('Every rupee and every invoice, traceable.')}
          </h2>
          <p className="mt-4 max-w-md text-[15px] leading-relaxed text-paper/75">
            {t('Salesmen log delivery, collection, cancellation and shortage from the shop counter. The back office sees what is expected, what is collected, and exactly what is outstanding.')}
          </p>
          <ul className="mt-8 space-y-2.5 text-[13.5px] text-paper/85">
            {[
              t('Denomination cash counting with automatic change calculation'),
              t('Offline-first sync queue so zero entries are lost without signal'),
              t('Live bank statement UTR matching and Excel/PDF exports'),
            ].map((line) => (
              <li key={line} className="flex items-center gap-2.5">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-settled/25 text-settled">
                  <IconCheck size={12} strokeWidth={2.6} />
                </span>
                <span>{line}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="max-w-md">
          <p className="text-[11.5px] font-medium uppercase tracking-[0.14em] text-paper/55">{t('The whole product, in one line')}</p>
          <pre className="num mt-3 whitespace-pre-wrap rounded-xl border border-paper/15 bg-paper/5 p-4 text-[13px] leading-relaxed text-paper/90 backdrop-blur-sm">
            {t('Expected = Bills − Cancelled − Short\nActual   = Cash + Online + Cheque + Credit note\nVariance = Expected − Actual')}
          </pre>
        </div>
      </section>
    </div>
  );
}
