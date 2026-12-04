import { useState } from 'react';
import { ArrowRight, Eye, EyeOff, LockKeyhole, Mail, ShieldCheck, Sparkles } from 'lucide-react';
import { supabase } from './supabase';
import BrandAsset from './components/BrandAsset.jsx';
import './Auth.css';

export default function Auth({ onAuthSuccess }) {
  const [isLogin, setIsLogin] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function handleSubmit(event) {
    event.preventDefault();
    setMessage('');
    setError('');

    if (!email.trim() || !password) {
      setError('Please enter your email and password.');
      return;
    }

    if (!isLogin && password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    setLoading(true);

    try {
      if (isLogin) {
        const { data, error } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });

        if (error) throw error;

        setMessage('Login successful!');
        onAuthSuccess?.(data.user);
      } else {
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
        });

        if (error) throw error;

        if (data.session) {
          setMessage('Account created successfully!');
          onAuthSuccess?.(data.user);
        } else {
          setMessage('Account created. Please login to continue.');
          setIsLogin(true);
          setPassword('');
        }
      }
    } catch (err) {
      setError(err.message || 'Something went wrong. Please try again.');
    } finally {
      setLoading(false);
    }
  }

  async function handleForgotPassword() {
    setError('');
    setMessage('');

    if (!email.trim()) {
      setError('Please enter your email address first.');
      return;
    }

    setResetLoading(true);

    try {
      const { error } = await supabase.auth.resetPasswordForEmail(
        email.trim(),
        {
          redirectTo: 'https://expense-nest-opal.vercel.app',
        }
      );

      if (error) throw error;

      setMessage(
        'If your account exists, a password reset email has been sent.'
      );
    } catch (err) {
      setError(err.message || 'Unable to send reset email.');
    } finally {
      setResetLoading(false);
    }
  }

  function switchMode() {
    setIsLogin(!isLogin);
    setPassword('');
    setError('');
    setMessage('');
    setShowPassword(false);
  }

  return (
    <div className="auth-page">
      <div className="auth-ambient auth-ambient-one" aria-hidden="true" />
      <div className="auth-ambient auth-ambient-two" aria-hidden="true" />
      <main className="auth-shell">
        <section className="auth-story" aria-label="ExpenseNest">
          <a className="auth-brand" href="/" aria-label="ExpenseNest home">
            <span className="auth-brand-mark"><BrandAsset alt="ExpenseNest" /></span>
            <span className="auth-brand-copy">
              <strong data-gujarati-preserve>ExpenseNest</strong>
              <small>Smart money · Better future</small>
            </span>
          </a>

          <div className="auth-story-copy">
            <span className="auth-story-kicker"><Sparkles size={15} /> A calmer way to manage money</span>
            <h2>Make every money decision feel clearer.</h2>
            <p>Bring your accounts, spending, and plans together in one thoughtfully designed space.</p>
          </div>

          <div className="auth-visual-card" aria-hidden="true">
            <div className="auth-visual-card-top"><span>Monthly overview</span><span className="auth-live-dot" /></div>
            <div className="auth-visual-graph">
              <span className="auth-graph-line line-one" />
              <span className="auth-graph-line line-two" />
              <span className="auth-graph-line line-three" />
              <div className="auth-graph-bars">
                <i /><i /><i /><i /><i /><i /><i /><i />
              </div>
              <svg viewBox="0 0 400 100" preserveAspectRatio="none">
                <path d="M4 76 C35 68 42 55 74 60 S119 72 151 49 S201 57 230 35 S280 43 308 25 S354 35 396 8" />
              </svg>
            </div>
            <div className="auth-visual-card-foot"><span>Built around your goals</span><span><ShieldCheck size={14} /> Private by design</span></div>
          </div>

          <div className="auth-story-foot"><ShieldCheck size={15} /><span>Your financial information is protected.</span></div>
        </section>

        <section className="auth-form-side">
          <div className="auth-form-wrap">
            <div className="auth-mobile-brand">
              <span className="auth-brand-mark"><BrandAsset alt="ExpenseNest" /></span>
              <span className="auth-brand-copy"><strong data-gujarati-preserve>ExpenseNest</strong><small>Smart money · Better future</small></span>
            </div>

            <div className="auth-heading">
              <span className="auth-heading-kicker">{isLogin ? 'YOUR FINANCIAL SPACE' : 'A BETTER MONEY HABIT STARTS HERE'}</span>
              <h1>{isLogin ? 'Welcome Back!' : 'Create Your Account'}</h1>
              <p>{isLogin ? 'Sign in to manage your money smarter.' : 'Start your journey towards smarter money management.'}</p>
            </div>

            <div className="auth-tabs" role="tablist" aria-label="Account access">
              <button type="button" role="tab" aria-selected={isLogin} className={isLogin ? 'active' : ''} onClick={() => { if (!isLogin) switchMode(); }}>Login</button>
              <button type="button" role="tab" aria-selected={!isLogin} className={!isLogin ? 'active' : ''} onClick={() => { if (isLogin) switchMode(); }}>Sign Up</button>
            </div>

            <form onSubmit={handleSubmit}>
              <div className="auth-field">
                <label htmlFor="auth-email">Email Address</label>
                <div className="auth-input-wrap">
                  <Mail className="auth-input-icon" size={18} aria-hidden="true" />
                  <input id="auth-email" type="email" placeholder="Enter your email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required />
                </div>
              </div>

              <div className="auth-field">
                <div className="auth-label-row">
                  <label htmlFor="auth-password">Password</label>
                  {isLogin && <button type="button" className="forgot-btn" onClick={handleForgotPassword} disabled={resetLoading}>{resetLoading ? 'Sending...' : 'Forgot Password?'}</button>}
                </div>
                <div className="auth-input-wrap">
                  <LockKeyhole className="auth-input-icon" size={18} aria-hidden="true" />
                  <input id="auth-password" type={showPassword ? 'text' : 'password'} placeholder="Enter your password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={isLogin ? 'current-password' : 'new-password'} minLength={6} required />
                  <button type="button" className="password-toggle" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? 'Hide password' : 'Show password'}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button>
                </div>
                {!isLogin && <small className="auth-hint">Use at least 6 characters.</small>}
              </div>

              {error && <div className="auth-alert auth-error" role="alert">{error}</div>}
              {message && <div className="auth-alert auth-success" role="status">{message}</div>}

              <button type="submit" className="auth-submit" disabled={loading}>
                <span>{loading ? 'Please wait...' : isLogin ? 'Login to ExpenseNest' : 'Create My Account'}</span>
                {!loading && <ArrowRight size={18} />}
              </button>
            </form>

            <div className="auth-switch">
              <span>{isLogin ? "Don't have an account?" : 'Already have an account?'}</span>
              <button type="button" onClick={switchMode}>{isLogin ? 'Create Account' : 'Login'}</button>
            </div>

            <div className="auth-bottom"><ShieldCheck size={16} /><span>Your financial information is protected.</span></div>
            <div className="auth-admin-link"><span>Administrator?</span><a href="/admin"><ShieldCheck size={15} /> Admin Login</a></div>
          </div>
        </section>
      </main>
    </div>
  );
}
