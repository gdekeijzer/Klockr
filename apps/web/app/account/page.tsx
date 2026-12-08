import type { Metadata } from 'next';
import { AccountOverview } from './account-overview';

export const metadata: Metadata = { title: 'Your Shows — KLOCKR' };

export default function AccountPage() {
  return <AccountOverview />;
}
