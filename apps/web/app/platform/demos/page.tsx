'use client';

import type { CreateDemoResponse, DemoLanguageDto, PlatformDemo } from '@klockr/contracts';
import { useEffect, useState } from 'react';
import {
  createPlatformDemo,
  demoUrl,
  extendPlatformDemo,
  fetchPlatformDemos,
  renewPlatformDemoLink,
  withdrawPlatformDemo,
} from '../../../lib/api';
import home from '../../home.module.css';
import { message, sessionGone, time, usePlatform } from '../platform-context';
import styles from '../platform.module.css';

interface IssuedLink {
  readonly customer: string;
  readonly url: string;
  /** Address it was mailed to, or null. */
  readonly mailedTo: string | null;
  readonly copied: boolean;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false; // The link stays on screen to copy by hand.
  }
}

/**
 * ADR-0015: offer a demo Event to a customer, by mail or as a link to copy, and extend or
 * withdraw it. A link is shown once, because only its hash is stored.
 */
export default function PlatformDemosPage() {
  const { version, sessionEnded, can, refresh, me } = usePlatform();
  const [demos, setDemos] = useState<readonly PlatformDemo[] | null>(null);
  const [loadedAt, setLoadedAt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [customer, setCustomer] = useState('');
  const [email, setEmail] = useState('');
  const [language, setLanguage] = useState<DemoLanguageDto>('nl');
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<IssuedLink | null>(null);
  const manage = can('platform.demo.manage');

  useEffect(() => {
    if (!me.demos) return;
    fetchPlatformDemos().then(
      (r) => {
        setDemos(r.demos);
        setLoadedAt(Date.now());
      },
      (e: unknown) => {
        if (sessionGone(e)) sessionEnded();
        else setError(message(e, 'Could not load demos'));
      },
    );
  }, [version, sessionEnded, me.demos]);

  /** Runs one change; true when it worked. */
  async function run(action: () => Promise<void>, failed: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await action();
      refresh();
      return true;
    } catch (e) {
      if (sessionGone(e)) sessionEnded();
      else setError(message(e, failed));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function show(r: CreateDemoResponse, mailedTo: string | null) {
    const url = demoUrl(r.token);
    const copied = mailedTo === null && (await copyText(url));
    setIssued({ customer: r.demo.customer ?? '', url, mailedTo, copied });
  }

  const create = () =>
    run(async () => {
      const to = email.trim() || null;
      await show(await createPlatformDemo(customer, to, language), to);
      setCustomer('');
      setEmail('');
    }, 'Could not make the demo');

  if (!me.demos) {
    return (
      <>
        <h1 className={styles.title}>Demos</h1>
        <p className={styles.muted}>Demos are switched off in this environment.</p>
      </>
    );
  }

  return (
    <>
      <h1 className={styles.title}>Demos</h1>
      {error && (
        <p role="alert" className={home.error}>
          {error}
        </p>
      )}
      {manage && (
        <section className={styles.panel} aria-label="New demo">
          <span className="label">New demo</span>
          <p className={styles.muted}>
            The customer gets their own copy of a trade day with four rooms. The day starts when
            they first open the link, and starts again when they open it after 48 hours. The link
            works for 14 days.
          </p>
          <form
            className={styles.form}
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <input
              className={home.textInput}
              value={customer}
              maxLength={80}
              required
              placeholder="Customer name"
              aria-label="Customer name"
              onChange={(e) => {
                setCustomer(e.target.value);
              }}
            />
            <input
              className={home.textInput}
              type="email"
              value={email}
              maxLength={254}
              placeholder="E-mail (optional)"
              aria-label="E-mail (optional)"
              autoComplete="off"
              onChange={(e) => {
                setEmail(e.target.value);
              }}
            />
            <select
              className={home.textInput}
              value={language}
              aria-label="Language of the demo and the mail"
              onChange={(e) => {
                setLanguage(e.target.value as DemoLanguageDto);
              }}
            >
              <option value="nl">Dutch</option>
              <option value="en">English</option>
            </select>
            <button type="submit" className={home.primary} disabled={busy}>
              {busy ? 'Working…' : email.trim() ? 'Create and send' : 'Create and copy link'}
            </button>
          </form>
        </section>
      )}
      {issued && (
        <div className={styles.confirm} data-testid="demo-issued">
          <p role="status">
            <strong>Demo for {issued.customer}.</strong>{' '}
            {issued.mailedTo !== null
              ? `The link is on its way to ${issued.mailedTo}.`
              : issued.copied
                ? 'The link is copied.'
                : 'Copy the link below.'}{' '}
            It is shown only now.
          </p>
          <input
            className={home.textInput}
            readOnly
            value={issued.url}
            aria-label="Demo link"
            data-testid="demo-link"
            onFocus={(e) => {
              e.target.select();
            }}
          />
          <button
            type="button"
            className={home.secondary}
            onClick={() => {
              void copyText(issued.url).then((copied) => {
                setIssued({ ...issued, mailedTo: null, copied });
              });
            }}
          >
            Copy link
          </button>
        </div>
      )}
      <section className={styles.panel} aria-label="Demos">
        <span className="label">Demos</span>
        {demos?.length === 0 && <p className={styles.muted}>No demos yet.</p>}
        <ul className={styles.list} data-testid="demo-list">
          {demos?.map((d) => (
            <DemoRow
              key={d.id}
              demo={d}
              ended={d.expiresAt <= loadedAt}
              manage={manage}
              busy={busy}
              onExtend={() =>
                run(async () => {
                  await extendPlatformDemo(d.id);
                }, 'Could not extend the demo')
              }
              onWithdraw={() =>
                run(async () => {
                  await withdrawPlatformDemo(d.id);
                  setIssued(null);
                }, 'Could not withdraw the demo')
              }
              onRenew={(to) =>
                run(async () => {
                  await show(await renewPlatformDemoLink(d.id, to), to);
                }, 'Could not make a new link')
              }
            />
          ))}
        </ul>
      </section>
    </>
  );
}

function DemoRow(props: {
  readonly demo: PlatformDemo;
  readonly ended: boolean;
  readonly manage: boolean;
  readonly busy: boolean;
  readonly onExtend: () => Promise<boolean>;
  readonly onWithdraw: () => Promise<boolean>;
  readonly onRenew: (email: string | null) => Promise<boolean>;
}) {
  const { demo, busy, ended } = props;
  const selfService = demo.customer === null;
  const name = demo.customer ?? 'Self-service';
  const [asking, setAsking] = useState<'link' | 'withdraw' | null>(null);
  const [to, setTo] = useState('');
  const close = (done: boolean) => {
    if (done) setAsking(null);
  };
  return (
    <li className={styles.row} data-testid="demo-row">
      <strong>{name}</strong>
      {demo.customerEmail && <span className={styles.muted}>{demo.customerEmail}</span>}
      <span className={styles.muted}>
        {demo.lastOpenedAt === null ? 'Not opened yet' : `Last opened ${time(demo.lastOpenedAt)}`}
      </span>
      <span className={styles.muted}>
        {ended ? 'Link ended' : 'Link ends'} {time(demo.expiresAt)}
      </span>
      <span className={styles.muted}>{demo.language === 'en' ? 'English' : 'Dutch'}</span>
      <span className={styles.muted}>
        {selfService ? 'Started from the homepage' : `Made by ${demo.createdBy}`}
      </span>
      {props.manage && asking === null && (
        <span className={styles.rowActions}>
          {!selfService && (
            <button
              type="button"
              className={home.secondary}
              disabled={busy}
              aria-label={`Extend the demo for ${name}`}
              title="14 days from today"
              onClick={() => void props.onExtend()}
            >
              Extend
            </button>
          )}
          {!selfService && !ended && (
            <button
              type="button"
              className={home.secondary}
              disabled={busy}
              aria-label={`New link… for ${name}`}
              onClick={() => {
                setTo(demo.customerEmail ?? '');
                setAsking('link');
              }}
            >
              New link…
            </button>
          )}
          <button
            type="button"
            className={home.secondary}
            disabled={busy}
            aria-label={`Withdraw… the demo for ${name}`}
            onClick={() => {
              setAsking('withdraw');
            }}
          >
            Withdraw…
          </button>
        </span>
      )}
      {asking === 'link' && (
        <form
          className={styles.confirm}
          onSubmit={(e) => {
            e.preventDefault();
            void props.onRenew(to.trim() || null).then(close);
          }}
        >
          <p>The current link and its QR codes stop working. The demo itself stays as it is.</p>
          <input
            className={home.textInput}
            type="email"
            value={to}
            maxLength={254}
            placeholder="E-mail (optional)"
            aria-label="Send the new link to (optional)"
            autoComplete="off"
            onChange={(e) => {
              setTo(e.target.value);
            }}
          />
          <button type="submit" className={home.primary} disabled={busy}>
            {to.trim() ? 'Send new link' : 'Copy new link'}
          </button>
          <button
            type="button"
            className={home.secondary}
            onClick={() => {
              setAsking(null);
            }}
          >
            Cancel
          </button>
        </form>
      )}
      {asking === 'withdraw' && (
        <div className={styles.confirm}>
          <p>
            The link and all screens of this demo stop now, also for someone who is using it. You
            cannot undo this here.
          </p>
          <button
            type="button"
            className={home.primary}
            disabled={busy}
            onClick={() => void props.onWithdraw().then(close)}
          >
            Withdraw demo
          </button>
          <button
            type="button"
            className={home.secondary}
            onClick={() => {
              setAsking(null);
            }}
          >
            Cancel
          </button>
        </div>
      )}
    </li>
  );
}
