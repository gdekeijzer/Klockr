'use client';

import styles from '../platform.module.css';
import { Shows } from '../support-portal';

export default function PlatformShowsPage() {
  return (
    <>
      <h1 className={styles.title}>Shows</h1>
      <Shows />
    </>
  );
}
