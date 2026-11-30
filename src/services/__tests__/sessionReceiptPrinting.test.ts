import { describe, it, expect } from "vitest";

import { sessionTicketFromWalletNote } from "../../utils/sessionReceiptPrinting";

/**
 * Transaction History reprints a session receipt off a wallet row, so this
 * parser decides BOTH whether a row is a performed session and which
 * ticket it was. Getting it wrong either hides the button on a real
 * session or offers it on a refund.
 */
describe("sessionTicketFromWalletNote", () => {
  it("reads the ticket number consumeSession writes", () => {
    expect(
      sessionTicketFromWalletNote(
        "Consumed 1 session of Acne Scar Treatment - 4 Sessions (Ticket #4)",
      ),
    ).toBe(4);
  });

  it("handles a package name containing digits, brackets and punctuation", () => {
    expect(
      sessionTicketFromWalletNote(
        "Consumed 1 session of Laser (Full Body) 6x - 2026 Offer (Ticket #12)",
      ),
    ).toBe(12);
  });

  it("rejects the refund row, which is also a package-tagged deduction", () => {
    // This is the row that made a plain referenceType==="package" check
    // unusable as the predicate — it removes wallet credit but no session
    // was performed, so there is nothing to print a receipt for.
    expect(
      sessionTicketFromWalletNote(
        "Wallet credit removed — 5 unused session(s) of Pigmentation & Melasma Package refunded via cash instead. Reason: dont want testing",
      ),
    ).toBeNull();
  });

  it("rejects every other wallet note", () => {
    expect(sessionTicketFromWalletNote("Package Credit: Bridal Glow Package")).toBeNull();
    expect(sessionTicketFromWalletNote("Standing wallet credit applied at Settle")).toBeNull();
    expect(sessionTicketFromWalletNote("Visit deposit — collected at check-in")).toBeNull();
  });

  it("is null for an absent, empty or malformed note", () => {
    expect(sessionTicketFromWalletNote(undefined)).toBeNull();
    expect(sessionTicketFromWalletNote("")).toBeNull();
    expect(sessionTicketFromWalletNote("Consumed 1 session of X (Ticket #)")).toBeNull();
    expect(sessionTicketFromWalletNote("Consumed 1 session of X (Ticket #abc)")).toBeNull();
    expect(sessionTicketFromWalletNote("Consumed 1 session of X (Ticket #0)")).toBeNull();
  });

  it("tolerates surrounding whitespace", () => {
    expect(
      sessionTicketFromWalletNote("  Consumed 1 session of X (Ticket #2)  "),
    ).toBe(2);
  });
});
