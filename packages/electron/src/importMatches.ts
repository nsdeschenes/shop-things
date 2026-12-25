import type {ImportReview, ImportRow} from '@shop-things/contract';
import type {ImportCustomer} from '@shop-things/db';

type Group = ImportReview['matchGroups'][number];
type Contact = Pick<ImportRow['values'], 'email' | 'phone'>;
type Reason = keyof Contact;
type ContactGroup = Group & {reason: Reason};

function matchKeys(contact: Contact): [Reason, string][] {
  const email = contact.email.trim().toLowerCase();
  const phone = contact.phone.replace(/\D/g, '');
  const keys: [Reason, string][] = [];
  if (email) {
    keys.push(['email', email]);
  }

  if (phone) {
    keys.push(['phone', phone]);
  }

  return keys;
}

// Shared groups keep reviews linear even when all 10,000 rows share a signal.
export function matchCustomerImportRows(
  rows: ImportRow[],
  saved: ImportCustomer[]
): Pick<ImportReview, 'rows' | 'matchGroups'> {
  const index = {
    email: new Map<string, ContactGroup>(),
    phone: new Map<string, ContactGroup>(),
  };
  const groups: Group[] = [];
  const rowGroups = rows.map(row =>
    matchKeys(row.values).map(([reason, value]) => {
      let group = index[reason].get(value);
      if (!group) {
        group = {id: JSON.stringify([reason, value]), reason, targets: []};
        index[reason].set(value, group);
        groups.push(group);
      }

      group.targets.push({kind: 'csv', recordNumber: row.recordNumber});
      return group;
    })
  );

  for (const customer of saved) {
    const {id, customerNumber, firstName, lastName} = customer;
    for (const [reason, value] of matchKeys(customer)) {
      index[reason]
        .get(value)
        ?.targets.push({kind: 'customer', id, customerNumber, firstName, lastName});
    }
  }

  return {
    matchGroups: groups.filter(group => group.targets.length > 1),
    rows: rows.map((row, position) => {
      const matches: string[] = [];
      const collisionFields = new Set(row.collisionFields);
      for (const {targets, id, reason} of rowGroups[position]!) {
        if (targets.length < 2) {
          continue;
        }

        matches.push(id);
        collisionFields.add(reason);
      }

      return {
        ...row,
        ...(collisionFields.size ? {collisionFields: [...collisionFields]} : {}),
        matches,
        choice: matches.length ? 'unresolved' : 'include',
      };
    }),
  };
}

function targetKey(target: Group['targets'][number]) {
  return target.kind === 'csv' ? `csv:${target.recordNumber}` : `customer:${target.id}`;
}

// Each target occurs once per group. Compare membership once, regardless of row order.
export function unchangedMatchIds(previous: Group[], current: Group[]) {
  const byId = new Map(previous.map(group => [group.id, group]));
  const unchanged = new Set<string>();
  for (const group of current) {
    const prior = byId.get(group.id);
    if (prior?.reason !== group.reason || prior.targets.length !== group.targets.length) {
      continue;
    }

    const targets = new Set(prior.targets.map(targetKey));
    if (group.targets.every(target => targets.has(targetKey(target)))) {
      unchanged.add(group.id);
    }
  }

  return unchanged;
}

export function summarizeCustomerImport(review: ImportReview): ImportReview {
  const includedCount = review.rows.filter(
    row => row.choice === 'include' || row.choice === 'add'
  ).length;
  const skippedCount = review.rows.filter(row => row.choice === 'skip').length;
  const unresolvedCount = review.rows.filter(row => row.choice === 'unresolved').length;
  return {
    ...review,
    includedCount,
    skippedCount,
    unresolvedCount,
    choicesResolved: unresolvedCount === 0,
  };
}
