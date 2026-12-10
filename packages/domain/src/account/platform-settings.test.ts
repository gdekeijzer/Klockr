import { describe, expect, it } from 'vitest';
import {
  activeBanner,
  backupHealth,
  BACKUP_STALE_MS,
  canCreateShows,
  DEFAULT_PLATFORM_SETTINGS,
  MAINTENANCE_TEXT_MAX,
  normalizeBannerText,
  type BackupStatus,
} from './platform-settings';

describe('platform settings (V1.1 slice 11e)', () => {
  it('normalizes banner text and refuses empty or long text', () => {
    expect(normalizeBannerText('  Maintenance\n tonight\u0007 22:00  ')).toBe(
      'Maintenance tonight 22:00',
    );
    expect(normalizeBannerText('   ')).toBeNull();
    expect(normalizeBannerText('x'.repeat(MAINTENANCE_TEXT_MAX + 1))).toBeNull();
  });

  it('shows a banner until its end time', () => {
    const settings = { ...DEFAULT_PLATFORM_SETTINGS, maintenance: { text: 'Hi', endsAt: 100 } };
    expect(activeBanner(settings, 99)?.text).toBe('Hi');
    expect(activeBanner(settings, 100)).toBeNull();
    expect(
      activeBanner({ ...settings, maintenance: { text: 'Hi', endsAt: null } }, 1e15),
    ).not.toBeNull();
    expect(activeBanner(DEFAULT_PLATFORM_SETTINGS, 0)).toBeNull();
  });

  it('pausing anonymous creation still lets signed-in users create', () => {
    const paused = { ...DEFAULT_PLATFORM_SETTINGS, anonymousCreationPaused: true };
    expect(canCreateShows(paused, false)).toBe(false);
    expect(canCreateShows(paused, true)).toBe(true);
    expect(canCreateShows(DEFAULT_PLATFORM_SETTINGS, false)).toBe(true);
  });

  it('rates backups: unknown, ok, stale, failed', () => {
    const ok: BackupStatus = {
      kind: 'backup',
      lastRunAt: 0,
      lastOk: true,
      lastSuccessAt: 0,
      file: 'klockr-x.dump',
      sizeBytes: 10,
      detail: null,
    };
    expect(backupHealth(null, 0)).toBe('unknown');
    expect(backupHealth(ok, BACKUP_STALE_MS)).toBe('ok');
    expect(backupHealth(ok, BACKUP_STALE_MS + 1)).toBe('stale');
    expect(backupHealth({ ...ok, lastOk: false, lastRunAt: 5 }, 10)).toBe('failed');
    expect(backupHealth({ ...ok, lastSuccessAt: null, lastOk: false }, 10)).toBe('failed');
  });
});
