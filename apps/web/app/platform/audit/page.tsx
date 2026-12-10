'use client';

import styles from '../platform.module.css';
import { AuditPanel } from '../support-portal';

export default function PlatformAuditPage() {
  return (
    <>
      <h1 className={styles.title}>Audit</h1>
      <AuditPanel />
    </>
  );
}
