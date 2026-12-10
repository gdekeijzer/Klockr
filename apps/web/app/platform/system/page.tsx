'use client';

import styles from '../platform.module.css';
import { SystemPanel } from '../support-portal';

export default function PlatformSystemPage() {
  return (
    <>
      <h1 className={styles.title}>System</h1>
      <SystemPanel />
    </>
  );
}
