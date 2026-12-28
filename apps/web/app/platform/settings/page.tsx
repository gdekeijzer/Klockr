'use client';

import type { PlatformSettingsDto } from '@klockr/contracts';
import { useEffect, useState } from 'react';
import {
  fetchPlatformSettings,
  setAnonymousCreation,
  setSelfServiceDemos,
  updateMaintenance,
} from '../../../lib/api';
import home from '../../home.module.css';
import { message, sessionGone, time, usePlatform } from '../platform-context';
import styles from '../platform.module.css';
import { ReasonForm } from '../reason-form';
import { useStepUp } from '../step-up';

/** A datetime-local value (local time) as epoch ms; null when empty. */
const fromLocal = (value: string) => (value === '' ? null : new Date(value).getTime());

/**
 * V1.1 slice 11e: Settings (§5.9) — operational switches only, not a feature-flag framework
 * (D9). Self-service demos (ADR-0015) can be paused where demos exist. A maintenance banner for Operator/Master/Event views (never on Speaker or Public Boards)
 * and "pause anonymous creation" for an abuse emergency. Changing is `platform.settings`.
 */
export default function PlatformSettingsPage() {
  const { version, sessionEnded, can, refresh, me } = usePlatform();
  const [settings, setSettings] = useState<PlatformSettingsDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [confirming, setConfirming] = useState<'banner' | 'clear' | 'pause' | 'demos' | null>(null);
  const { withStepUp, dialog } = useStepUp();

  useEffect(() => {
    fetchPlatformSettings().then(setSettings, (e: unknown) => {
      if (sessionGone(e)) sessionEnded();
      else setError(message(e, 'Could not load settings'));
    });
  }, [version, sessionEnded]);

  /** Changing a switch needs a fresh second factor (ADR-0014): the dialog asks when needed. */
  const done = (action: () => Promise<PlatformSettingsDto>) => {
    withStepUp(action).then(
      (next) => {
        setSettings(next);
        setConfirming(null);
        setError(null);
        setText('');
        setEndsAt('');
        refresh();
      },
      (e: unknown) => {
        if (sessionGone(e)) sessionEnded();
        else setError(message(e, 'Could not save the setting'));
      },
    );
  };

  if (!settings) return error ? <p className={home.error}>{error}</p> : null;
  const editable = can('platform.settings');
  const banner = settings.maintenance;
  const paused = settings.anonymousCreationPaused;
  const demosPaused = settings.selfServiceDemosPaused;
  const changed = (c: PlatformSettingsDto['changed']['maintenance']) =>
    c ? `Last changed ${time(c.at)} by ${c.by}` : 'Never changed';

  return (
    <>
      <h1 className={styles.title}>Settings</h1>
      {error && <p className={home.error}>{error}</p>}
      {dialog}
      <section
        className={styles.panel}
        aria-label="Maintenance banner"
        data-testid="settings-banner"
      >
        <span className="label">Maintenance banner</span>
        <p className={styles.muted}>
          Shown in Operator, Master and Event views. Never on Speaker or Public Boards.
        </p>
        <p data-testid="banner-current">
          {banner
            ? `“${banner.text}”${banner.endsAt !== null ? ` · until ${time(banner.endsAt)}` : ''}`
            : 'No banner'}
        </p>
        <p className={styles.muted}>{changed(settings.changed.maintenance)}</p>
        {editable && (
          <form
            className={styles.confirm}
            onSubmit={(e) => {
              e.preventDefault();
              setConfirming('banner');
            }}
          >
            <input
              className={home.textInput}
              value={text}
              maxLength={200}
              required
              placeholder="e.g. Maintenance tonight 22:00–22:30, timers keep running"
              aria-label="Banner text"
              onChange={(e) => {
                setText(e.target.value);
              }}
            />
            <label className={styles.muted}>
              Ends (optional){' '}
              <input
                type="datetime-local"
                className={home.textInput}
                value={endsAt}
                aria-label="Banner end time"
                onChange={(e) => {
                  setEndsAt(e.target.value);
                }}
              />
            </label>
            <button type="submit" className={home.primary}>
              {banner ? 'Replace banner…' : 'Show banner…'}
            </button>
            {banner && (
              <button
                type="button"
                className={home.secondary}
                onClick={() => {
                  setConfirming('clear');
                }}
              >
                Remove banner…
              </button>
            )}
          </form>
        )}
        {(confirming === 'banner' || confirming === 'clear') && (
          <ReasonForm
            testId="banner-confirm"
            submitLabel={confirming === 'clear' ? 'Remove banner' : 'Show banner'}
            onSubmit={(reason) => {
              const clear = confirming === 'clear';
              done(() =>
                clear
                  ? updateMaintenance('', null, reason)
                  : updateMaintenance(text, fromLocal(endsAt), reason),
              );
            }}
            onCancel={() => {
              setConfirming(null);
            }}
          />
        )}
      </section>

      <section
        className={styles.panel}
        aria-label="Anonymous creation"
        data-testid="settings-anonymous"
      >
        <span className="label">Anonymous creation</span>
        <p data-testid="anonymous-state" data-state={paused ? 'paused' : 'open'}>
          {paused ? (
            <span className={styles.badgeWarning}>Paused</span>
          ) : (
            'Open: anyone can start a Quick Timer or Event without an account.'
          )}
        </p>
        <p className={styles.muted}>
          Pausing refuses new Quick Timers and Events from visitors without an account. Existing
          Shows keep running; signed-in users can still create.{' '}
          {changed(settings.changed.anonymousCreation)}
        </p>
        {editable && confirming !== 'pause' && (
          <div className={styles.actionsRow}>
            <button
              type="button"
              className={paused ? home.primary : home.secondary}
              onClick={() => {
                setConfirming('pause');
              }}
            >
              {paused ? 'Resume anonymous creation…' : 'Pause anonymous creation…'}
            </button>
          </div>
        )}
        {confirming === 'pause' && (
          <ReasonForm
            testId="anonymous-confirm"
            submitLabel={paused ? 'Resume' : 'Pause now'}
            onSubmit={(reason) => {
              done(() => setAnonymousCreation(!paused, reason));
            }}
            onCancel={() => {
              setConfirming(null);
            }}
          />
        )}
      </section>

      {me.demos && (
        <section
          className={styles.panel}
          aria-label="Self-service demos"
          data-testid="settings-demos"
        >
          <span className="label">Self-service demos</span>
          <p data-testid="demos-state" data-state={demosPaused ? 'paused' : 'open'}>
            {demosPaused ? (
              <span className={styles.badgeWarning}>Paused</span>
            ) : (
              'Open: the homepage offers visitors a demo of their own for 48 hours.'
            )}
          </p>
          <p className={styles.muted}>
            Pausing takes the line off the homepage. Demos that are running continue, and staff can
            still make demos. Pausing anonymous creation also stops new self-service demos.{' '}
            {changed(settings.changed.selfServiceDemos)}
          </p>
          {editable && confirming !== 'demos' && (
            <div className={styles.actionsRow}>
              <button
                type="button"
                className={demosPaused ? home.primary : home.secondary}
                onClick={() => {
                  setConfirming('demos');
                }}
              >
                {demosPaused ? 'Resume self-service demos…' : 'Pause self-service demos…'}
              </button>
            </div>
          )}
          {confirming === 'demos' && (
            <ReasonForm
              testId="demos-confirm"
              submitLabel={demosPaused ? 'Resume' : 'Pause now'}
              onSubmit={(reason) => {
                done(() => setSelfServiceDemos(!demosPaused, reason));
              }}
              onCancel={() => {
                setConfirming(null);
              }}
            />
          )}
        </section>
      )}
    </>
  );
}
