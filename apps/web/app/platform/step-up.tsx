'use client';

import { useCallback, useRef, useState, type ReactNode } from 'react';
import { ApiError, platformStepUp } from '../../lib/api';
import home from '../home.module.css';
import { CodeForm } from './code-form';
import styles from './platform.module.css';

interface Pending {
  readonly retry: () => Promise<unknown>;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
}

/**
 * V1.1 step-up: dangerous platform actions need a second-factor confirmation younger than ten
 * minutes. `withStepUp(action)` runs the action; when the server answers `step_up_required` it
 * asks for a code, confirms it and runs the action once more.
 */
export function useStepUp(): {
  readonly withStepUp: <T>(action: () => Promise<T>) => Promise<T>;
  readonly dialog: ReactNode;
} {
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);

  const withStepUp = useCallback(<T,>(action: () => Promise<T>): Promise<T> => {
    return action().catch((error: unknown) => {
      if (!(error instanceof ApiError) || error.code !== 'step_up_required') throw error;
      return new Promise<T>((resolve, reject) => {
        const next: Pending = {
          retry: action,
          resolve: (v) => {
            resolve(v as T);
          },
          reject,
        };
        pendingRef.current = next;
        setPending(next);
      });
    });
  }, []);

  const dialog = pending ? (
    <div className={styles.confirm} role="dialog" aria-label="Confirm with your authenticator">
      <p>
        <strong>Confirm this action.</strong> Enter a code from your authenticator app (valid for
        the next ten minutes of dangerous actions).
      </p>
      <CodeForm
        label="Authenticator or recovery code"
        submitLabel="Confirm"
        allowRecovery
        onSubmit={async (code) => {
          await platformStepUp(code);
          const current = pendingRef.current;
          pendingRef.current = null;
          setPending(null);
          if (current) current.retry().then(current.resolve, current.reject);
        }}
      />
      <button
        type="button"
        className={home.secondary}
        onClick={() => {
          const current = pendingRef.current;
          pendingRef.current = null;
          setPending(null);
          current?.reject(new ApiError(0, 'cancelled', 'Cancelled'));
        }}
      >
        Cancel
      </button>
    </div>
  ) : null;

  return { withStepUp, dialog };
}
