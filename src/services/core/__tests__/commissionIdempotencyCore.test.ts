import { describe, it, expect } from "vitest";

import {
  commissionDocId,
  registrationAnchorId,
  sessionAnchorId,
} from "../commissionIdempotencyCore";

describe("commissionDocId", () => {
  it("is deterministic — same anchor+entity always gives the same id", () => {
    expect(commissionDocId("bill1", "doc1")).toBe(
      commissionDocId("bill1", "doc1"),
    );
  });

  it("differs across different anchors or entities, so distinct work never collides", () => {
    expect(commissionDocId("bill1", "doc1")).not.toBe(
      commissionDocId("bill2", "doc1"),
    );
    expect(commissionDocId("bill1", "doc1")).not.toBe(
      commissionDocId("bill1", "doc2"),
    );
  });

  it("is not just concatenation ambiguity — 'a1'+'b' can't collide with 'a'+'1b'", () => {
    // Both would naively concatenate to "a1_b" vs "a_1b" — different
    // strings, as intended; this just documents the separator is load-bearing.
    expect(commissionDocId("a1", "b")).not.toBe(commissionDocId("a", "1b"));
  });

  it("a referral bonus gets a distinct id from the SAME clinician's treating commission on the same invoice", () => {
    // Without `kind`, a doctor/expert who both treats a patient AND is
    // recorded as their own referrer on the same invoice computes the
    // identical id for both — the second write's idempotency-guard
    // transaction then sees "already exists" and silently skips it,
    // dropping the referral bonus with no error.
    const treating = commissionDocId("bill1", "doc1");
    const referral = commissionDocId("bill1", "doc1", "referral");

    expect(referral).not.toBe(treating);
  });

  it("omitting kind preserves the original id shape exactly (no migration break)", () => {
    expect(commissionDocId("bill1", "doc1", undefined)).toBe("bill1_doc1");
  });
});

describe("registrationAnchorId", () => {
  it("is deterministic per patient", () => {
    expect(registrationAnchorId("patient1")).toBe(
      registrationAnchorId("patient1"),
    );
  });

  it("differs across patients", () => {
    expect(registrationAnchorId("patient1")).not.toBe(
      registrationAnchorId("patient2"),
    );
  });

  it("can never collide with a real billing id anchor — reg_ prefix is reserved", () => {
    const realBillingAnchor = "bill123";
    const registrationAnchor = registrationAnchorId("bill123");

    expect(registrationAnchor).not.toBe(realBillingAnchor);
  });
});

describe("sessionAnchorId", () => {
  it("is deterministic per appointment — a retried settle/log-session call collides and no-ops", () => {
    expect(sessionAnchorId("appt1")).toBe(sessionAnchorId("appt1"));
  });

  it("differs across appointments, even for the same package", () => {
    expect(sessionAnchorId("appt1")).not.toBe(sessionAnchorId("appt2"));
  });

  it("never collides with registrationAnchorId's output for the same string", () => {
    expect(sessionAnchorId("x")).not.toBe(registrationAnchorId("x"));
  });

  it("never collides with a real billing id anchor — session_ prefix is reserved", () => {
    const realBillingAnchor = "bill123";

    expect(sessionAnchorId("bill123")).not.toBe(realBillingAnchor);
  });
});
