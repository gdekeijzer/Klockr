'use client';

import styles from '../platform.module.css';
import { DeletedAccounts, Lifecycle } from '../support-portal';

export default function PlatformLifecyclePage() {
  return (
    <>
      <h1 className={styles.title}>Lifecycle</h1>
      <Lifecycle />
      <DeletedAccounts />
    </>
  );
}
