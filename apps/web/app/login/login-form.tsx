'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { ApiError, requestMagicLink } from '../../lib/api';
import styles from '../home.module.css';
import { Logo } from '../../components/brand/Logo';

/**
 * Magic link login (ADR-0012). The answer is the same for every address; the link arrives by
 * e-mail and returns the user to `returnTo` (a same-origin path, validated by the server).
 */
export function LoginForm() {
  const params = useSearchParams();
  const returnTo = params.get('returnTo') ?? undefined;
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await requestMagicLink(email.trim(), returnTo);
      setSent(true);
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 429
          ? 'Too many requests. Wait a minute and try again.'
          : e instanceof ApiError
            ? e.message
            : 'Could not send the login link',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className={styles.page}>
      <Link href="/" className={styles.brand}>
        <Logo height={22} />
      </Link>
      <section className={styles.card} aria-labelledby="sign-in">
        <h1 id="sign-in" className={styles.title}>
          Sign in
        </h1>
        {sent ? (
          <div role="status" data-testid="magic-link-sent">
            <p className={styles.lead}>
              Check your e-mail. If <strong>{email.trim()}</strong> can sign in, a link is on its
              way. It works once and expires in 15 minutes.
            </p>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => {
                setSent(false);
              }}
            >
              Use another address
            </button>
          </div>
        ) : (
          <form
            className={styles.form}
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <p className={styles.lead}>
              We send you a sign-in link. No password. Your first sign-in creates your account.
            </p>
            <label className="label" htmlFor="email">
              E-mail address
            </label>
            <input
              id="email"
              type="email"
              className={styles.textInput}
              value={email}
              autoComplete="email"
              required
              onChange={(e) => {
                setEmail(e.target.value);
              }}
            />
            <button type="submit" className={styles.primary} disabled={busy || !email.trim()}>
              {busy ? 'Sending…' : 'Send sign-in link'}
            </button>
            {error && (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            )}
          </form>
        )}
        <p className={styles.note}>
          You do not need an account for a Quick Timer. An account keeps your Shows and Events
          beyond 7 days and works from any browser.
        </p>
      </section>
    </main>
  );
}
