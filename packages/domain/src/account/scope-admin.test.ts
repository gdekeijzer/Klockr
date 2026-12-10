import { describe, expect, it } from 'vitest';
import { AccountId } from '../ids';
import { canAccountSignIn, isAccountDeleted } from './account';
import {
  checkAccountDeletion,
  checkOwnershipTransfer,
  checkScopeDeletion,
  type OwnedScope,
} from './scope-admin';

const staff = AccountId('staff-1');
const jan = AccountId('jan');
const piet = AccountId('piet');

describe('scope administration rules', () => {
  it('soft-deletes standalone Shows and Events, never a Show inside an Event', () => {
    expect(checkScopeDeletion({ kind: 'show', eventId: null, deletedAt: null })).toBeNull();
    expect(checkScopeDeletion({ kind: 'event', eventId: null, deletedAt: null })).toBeNull();
    expect(checkScopeDeletion({ kind: 'show', eventId: 'e1', deletedAt: null })).toBe('in_event');
    expect(checkScopeDeletion({ kind: 'show', eventId: null, deletedAt: 5 })).toBe(
      'already_deleted',
    );
  });

  it('transfers a saved scope from an owner to another usable account', () => {
    const base = { ownership: 'account', fromIsOwner: true, from: jan } as const;
    expect(checkOwnershipTransfer({ ...base, to: { id: piet } })).toBeNull();
    expect(checkOwnershipTransfer({ ...base, ownership: 'anonymous', to: { id: piet } })).toBe(
      'anonymous',
    );
    expect(checkOwnershipTransfer({ ...base, fromIsOwner: false, to: { id: piet } })).toBe(
      'not_owner',
    );
    expect(checkOwnershipTransfer({ ...base, to: { id: jan } })).toBe('same_account');
    expect(checkOwnershipTransfer({ ...base, to: { id: piet, blockedAt: 1 } })).toBe(
      'target_unavailable',
    );
    expect(checkOwnershipTransfer({ ...base, to: { id: piet, deletedAt: 1 } })).toBe(
      'target_unavailable',
    );
  });
});

describe('account deletion rules', () => {
  const owned: OwnedScope[] = [
    { kind: 'show', id: 's1', title: 'Keynote', soleOwner: true },
    { kind: 'event', id: 'e1', title: 'Congress', soleOwner: false },
  ];
  const base = { actorId: staff, target: { id: jan }, targetIsStaff: false, owned };

  it('needs a decision for every scope the account owns alone', () => {
    expect(checkAccountDeletion({ ...base, plan: [] })).toBe('plan_incomplete');
    expect(
      checkAccountDeletion({ ...base, plan: [{ kind: 'show', id: 's1', action: 'delete' }] }),
    ).toBeNull();
    expect(
      checkAccountDeletion({
        ...base,
        plan: [{ kind: 'show', id: 's1', action: 'transfer', to: piet }],
      }),
    ).toBeNull();
  });

  it('refuses self, staff, unknown scopes, transfers to the deleted account and repeats', () => {
    const plan = [{ kind: 'show', id: 's1', action: 'delete' }] as const;
    expect(checkAccountDeletion({ ...base, actorId: jan, plan })).toBe('self');
    expect(checkAccountDeletion({ ...base, targetIsStaff: true, plan })).toBe('staff');
    expect(
      checkAccountDeletion({ ...base, plan: [{ kind: 'show', id: 'x', action: 'delete' }] }),
    ).toBe('plan_unknown_scope');
    expect(
      checkAccountDeletion({
        ...base,
        plan: [{ kind: 'show', id: 's1', action: 'transfer', to: jan }],
      }),
    ).toBe('transfer_to_self');
    expect(checkAccountDeletion({ ...base, target: { id: jan, deletedAt: 3 }, plan })).toBe(
      'already_deleted',
    );
  });

  it('a deleted account cannot sign in', () => {
    expect(isAccountDeleted({ deletedAt: 1 })).toBe(true);
    expect(canAccountSignIn({ deletedAt: 1 })).toBe(false);
    expect(canAccountSignIn({ blockedAt: 1 })).toBe(false);
    expect(canAccountSignIn({})).toBe(true);
  });
});
