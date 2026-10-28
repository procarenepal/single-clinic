/**
 * Pure math for a supplier's running ledger balance.
 *
 * Before this, "current balance" was never actually computed — it was
 * whichever ledger entry happened to be CREATED last, trusting that one
 * entry's own cached `balanceAmount` field verbatim
 * (medicineService.getSupplierLedgerBalances). Two problems fell out of
 * that: entries were sequenced by when they were TYPED IN, not the
 * transaction date staff picked, so a backdated bill entered today landed
 * after payments that happened before it and inherited the wrong running
 * balance; and because the balance was a single trusted pointer rather
 * than a sum, any one wrong/stale entry poisoned the number every other
 * screen reads first.
 *
 * The fix: a supplier's balance is always derived, never trusted from a
 * cache. A sum is immune to both problems — it can't be corrupted by
 * entries existing in the "wrong" order (addition doesn't care what order
 * it happens in), and two entries created seconds apart by different
 * staff can't lose one, because each is counted independently rather than
 * computed from "whatever the other one left behind." The per-entry
 * running-balance snapshot (what's shown inline per row, and what "Pay
 * Bill" pre-fills) still needs a correct chronological order to mean
 * anything, which sortLedgerEntriesChronologically provides.
 */

// Every other pure-money core module in this codebase rounds to 2dp for
// exactly this reason (see paymentApplicationCore.ts's header comment) —
// this was the one that skipped it, so a long enough real purchase/payment
// history eventually lands a running total on something like
// 497.00000000000006, which then gets persisted as a ledger entry's
// balanceAmount and pre-filled verbatim into the "Pay Bill" amount field.
const round2 = (n: number) => Math.round(n * 100) / 100;

export interface LedgerEntryLike {
  id: string;
  transactionDate: Date;
  createdAt?: Date;
  debitAmount: number;
  creditAmount: number;
}

/**
 * The order a real ledger must read in: by when the transaction actually
 * happened, not when it was typed into the system. createdAt breaks ties
 * on the same calendar transaction date so the order stays deterministic
 * (Firestore doesn't guarantee a stable order for equal sort keys, and
 * neither does Array.sort across runs if every comparison returns 0).
 */
export function sortLedgerEntriesChronologically<T extends LedgerEntryLike>(
  entries: T[],
): T[] {
  return [...entries].sort((a, b) => {
    const dateDiff =
      (a.transactionDate?.getTime() || 0) - (b.transactionDate?.getTime() || 0);

    if (dateDiff !== 0) return dateDiff;

    return (a.createdAt?.getTime() || 0) - (b.createdAt?.getTime() || 0);
  });
}

/**
 * The running balance after each entry, walked in chronological
 * (transaction-date) order — a debit (purchase) raises what's owed, a
 * credit (payment) lowers it. Returns a Map keyed by entry id so callers
 * can look up "what should this specific entry's snapshot read" without
 * caring what order the input array arrived in.
 */
export function computeRunningBalances<T extends LedgerEntryLike>(
  entries: T[],
): Map<string, number> {
  const sorted = sortLedgerEntriesChronologically(entries);
  const result = new Map<string, number>();
  let running = 0;

  for (const entry of sorted) {
    running = round2(running + (entry.debitAmount || 0) - (entry.creditAmount || 0));
    result.set(entry.id, running);
  }

  return result;
}

/**
 * A supplier's current balance: the sum of every entry's debit minus
 * credit. Order-independent and race-immune by construction — see the
 * module comment above for why that matters here specifically.
 */
export function sumSupplierBalance(
  entries: Array<{ debitAmount: number; creditAmount: number }>,
): number {
  return round2(
    entries.reduce(
      (sum, entry) => sum + (entry.debitAmount || 0) - (entry.creditAmount || 0),
      0,
    ),
  );
}
