'use client';

import { useState, type ReactNode } from 'react';
import home from '../home.module.css';
import styles from './platform.module.css';

/**
 * V1.1 portal: confirmation of a staff action. Every action states a reason (5–200 characters);
 * `children` explains the impact and may hold extra fields.
 */
export function ReasonForm(props: {
  readonly submitLabel: string;
  readonly onSubmit: (reason: string) => void;
  readonly onCancel: () => void;
  readonly children?: ReactNode;
  readonly testId?: string;
}) {
  const [reason, setReason] = useState('');
  return (
    <form
      className={styles.confirm}
      data-testid={props.testId ?? 'reason-form'}
      onSubmit={(e) => {
        e.preventDefault();
        props.onSubmit(reason);
      }}
    >
      {props.children}
      <input
        className={home.textInput}
        value={reason}
        minLength={5}
        maxLength={200}
        required
        placeholder="Reason, e.g. ticket number"
        aria-label="Reason"
        onChange={(e) => {
          setReason(e.target.value);
        }}
      />
      <button type="submit" className={home.primary}>
        {props.submitLabel}
      </button>
      <button type="button" className={home.secondary} onClick={props.onCancel}>
        Cancel
      </button>
    </form>
  );
}
