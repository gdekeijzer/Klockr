'use client';

import type { PlatformMeResponse, StartEnrolmentResponse } from '@klockr/contracts';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  confirmPlatformEnrolment,
  fetchPlatformMe,
  platformSignIn,
  startPlatformEnrolment,
} from '../../lib/api';
import { Logo } from '../../components/brand/Logo';
import home from '../home.module.css';
import styles from './platform.module.css';
import { CodeForm } from './code-form';
import { PlatformFrame } from './platform-frame';

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/**
 * V1.1 platform entry (ADR-0014): the portal opens only after a second factor on top of the
 * Account's own sign-in. States follow `GET /platform/me`: sign in → set up the authenticator
 * (invited staff or the bootstrap Owner) → enter a code → portal.
 */
export function PlatformGate(props: { readonly children: React.ReactNode }) {
  const [me, setMe] = useState<PlatformMeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Recovery codes right after enrolment: shown once, before the portal opens. */
  const [recoveryCodes, setRecoveryCodes] = useState<readonly string[] | null>(null);

  const reload = useCallback(() => {
    fetchPlatformMe().then(
      (next) => {
        setError(null);
        setMe(next);
      },
      (e: unknown) => {
        setError(message(e, 'Could not reach the KLOCKR server'));
      },
    );
  }, []);
  useEffect(reload, [reload]);

  if (error) {
    return (
      <Shell>
        <p className={home.error}>{error}</p>
      </Shell>
    );
  }
  if (!me) return <main className={home.page} aria-busy="true" />;

  if (recoveryCodes) {
    return (
      <RecoveryCodes
        codes={recoveryCodes}
        onDone={() => {
          setRecoveryCodes(null);
          reload();
        }}
      />
    );
  }

  switch (me.next) {
    case 'sign_in':
      return (
        <Shell title="Platform sign-in">
          <p className={home.lead}>Sign in with your KLOCKR account to open the platform portal.</p>
          <Link className={home.primary} href="/login?returnTo=/platform">
            Sign in
          </Link>
        </Shell>
      );
    case 'none':
      return (
        <Shell>
          <p className={home.lead} data-testid="support-denied">
            The platform portal is only available to KLOCKR platform staff.
          </p>
          <Link href="/">Back to KLOCKR</Link>
        </Shell>
      );
    case 'enrol':
      return me.configured ? <Enrol me={me} onEnrolled={setRecoveryCodes} /> : <NotConfigured />;
    case 'verify':
      return me.configured ? <Verify me={me} onSignedIn={reload} /> : <NotConfigured />;
    case 'ready':
      return (
        <PlatformFrame me={me} onSessionEnded={reload}>
          {props.children}
        </PlatformFrame>
      );
  }
}

function Shell(props: { readonly title?: string; readonly children: React.ReactNode }) {
  return (
    <main className={home.page}>
      <Link href="/" className={home.brand}>
        <Logo height={24} />
      </Link>
      <section className={home.card} aria-label={props.title ?? 'Platform'}>
        {props.title && <h1 className={home.title}>{props.title}</h1>}
        {props.children}
      </section>
    </main>
  );
}

function NotConfigured() {
  return (
    <Shell title="Platform sign-in unavailable">
      <p className={home.lead} data-testid="platform-not-configured">
        This environment has no KLOCKR_SECRET_KEY, so two-factor sign-in cannot be set up. Ask the
        operator of this installation to configure it.
      </p>
    </Shell>
  );
}

function Enrol(props: {
  readonly me: PlatformMeResponse;
  readonly onEnrolled: (codes: readonly string[]) => void;
}) {
  const [setup, setSetup] = useState<StartEnrolmentResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const role = props.me.staff?.role ?? 'owner';
  return (
    <Shell title="Set up two-factor sign-in">
      <p className={home.lead}>
        {props.me.bootstrap
          ? 'You are setting up the first platform Owner of this installation.'
          : `You were added to KLOCKR platform staff as ${role}.`}{' '}
        The platform portal needs a code from an authenticator app (for example 1Password, Google
        Authenticator or Microsoft Authenticator) on top of your account sign-in.
      </p>
      {!setup ? (
        <>
          <button
            type="button"
            className={home.primary}
            onClick={() => {
              setError(null);
              startPlatformEnrolment().then(setSetup, (e: unknown) => {
                setError(message(e, 'Could not start the set-up'));
              });
            }}
          >
            Set up authenticator
          </button>
          {error && <p className={home.error}>{error}</p>}
        </>
      ) : (
        <>
          <ol className={styles.steps}>
            <li>
              Add an account in your authenticator app with this setup key (time-based):
              <code className={styles.secret} data-testid="totp-secret">
                {setup.secret.replace(/(.{4})/g, '$1 ').trim()}
              </code>
              <a className={styles.quietLink} href={setup.otpauthUri}>
                Or open it in an authenticator app on this device
              </a>
            </li>
            <li>Enter the 6-digit code the app shows.</li>
          </ol>
          <CodeForm
            label="Authenticator code"
            submitLabel="Confirm and open the portal"
            allowRecovery={false}
            onSubmit={async (code) => {
              const confirmed = await confirmPlatformEnrolment(code);
              props.onEnrolled(confirmed.recoveryCodes);
            }}
          />
        </>
      )}
    </Shell>
  );
}

function Verify(props: { readonly me: PlatformMeResponse; readonly onSignedIn: () => void }) {
  return (
    <Shell title="Platform sign-in">
      <p className={home.lead}>
        Signed in as <strong>{props.me.account?.email}</strong>. Enter the code from your
        authenticator app, or one of your recovery codes.
      </p>
      <CodeForm
        label="Authenticator or recovery code"
        submitLabel="Open the portal"
        allowRecovery
        onSubmit={async (code) => {
          await platformSignIn(code);
          props.onSignedIn();
        }}
      />
      <p className={home.note}>
        Lost your authenticator? Use a recovery code, or ask a platform Owner to reset your
        two-factor sign-in.
      </p>
    </Shell>
  );
}

export function RecoveryCodes(props: {
  readonly codes: readonly string[];
  readonly onDone: () => void;
}) {
  const [saved, setSaved] = useState(false);
  return (
    <Shell title="Save your recovery codes">
      <p className={home.lead}>
        Each code opens the platform once if you lose your authenticator. They are shown only now:
        store them in your password manager.
      </p>
      <ul className={styles.codes} data-testid="recovery-codes">
        {props.codes.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ul>
      <label className={styles.check}>
        <input
          type="checkbox"
          checked={saved}
          onChange={(e) => {
            setSaved(e.target.checked);
          }}
        />
        I have stored these codes
      </label>
      <button type="button" className={home.primary} disabled={!saved} onClick={props.onDone}>
        Continue to the portal
      </button>
    </Shell>
  );
}
