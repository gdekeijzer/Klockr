'use client';

import styles from '../platform.module.css';
import { usePlatform } from '../platform-context';
import { StaffPanel } from '../staff-panel';

export default function PlatformStaffPage() {
  const { me, can, refresh } = usePlatform();
  return (
    <>
      <h1 className={styles.title}>Staff</h1>
      {can('platform.staff.manage') && me.account ? (
        <StaffPanel selfId={me.account.id} onChange={refresh} />
      ) : (
        <p className={styles.muted}>Only platform Owners manage staff.</p>
      )}
    </>
  );
}
