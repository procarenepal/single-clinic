import { Button } from "@heroui/button";
import { Card, CardBody, CardHeader } from "@heroui/card";
import { IoPrintOutline } from "react-icons/io5";

/**
 * Embedded billing/IRD user manual — required by IRD's Electronic Billing
 * Procedure ("a help file or user manual available in Nepali or English,
 * both in print and embedded within the software"). This page is both:
 * printable (via the Print button, using the browser's native print) and
 * embedded (reachable from within the app itself — the sidebar's "Billing
 * Help" item, and a link on Settings > Clinic — not an external document).
 *
 * Every button label, page path, and field name below was verified directly
 * against the current screens, not written from memory — keep it that way
 * if the UI changes: a manual that names a button that no longer exists is
 * worse than no manual at all.
 */
export default function BillingHelpPage() {
  return (
    <div className="max-w-3xl mx-auto px-4 py-6">
      <div className="flex items-center justify-between mb-4 print:hidden">
        <h1 className="text-xl font-semibold">Billing &amp; IRD Sync — User Manual</h1>
        <Button
          color="primary"
          startContent={<IoPrintOutline />}
          variant="flat"
          onPress={() => window.print()}
        >
          Print
        </Button>
      </div>

      <Card>
        <CardHeader className="flex-col items-start gap-1">
          <p className="text-xs font-semibold uppercase tracking-wide text-default-500">
            Hair and Skin Care Laser Hospital Pvt. Ltd.
          </p>
          <h2 className="text-lg font-semibold">Billing &amp; IRD (CBMS) Sync — User Manual</h2>
          <p className="text-sm text-default-500">
            Covers IRD/CBMS setup, invoice creation, synchronization, reprints,
            cancellation, and credit notes/returns across Appointment Billing,
            Pathology, and Pharmacy.
          </p>
        </CardHeader>
        <CardBody className="space-y-6 text-sm leading-relaxed">
          <section className="rounded-lg border border-default-200 bg-default-50 p-4">
            <h3 className="font-semibold mb-1">For Administrators: Configuring IRD/CBMS</h3>
            <p>
              Go to <strong>Settings → Clinic Information</strong>, then{" "}
              <strong>Edit Information</strong>. Under the heading{" "}
              <strong>IRD CBMS Configuration</strong> (this same manual is
              linked right next to it), set:
            </p>
            <ul className="list-disc pl-5 mt-2 space-y-1">
              <li>
                <strong>PAN / VAT Number</strong> — this clinic's real PAN.
                Invoices filed under a placeholder or test PAN are not valid
                tax documents.
              </li>
              <li>
                <strong>Clinic is VAT-registered</strong> — leave checked for
                a normal VAT-registered clinic. Uncheck only if this clinic
                is registered for income tax but not VAT; invoices then print
                IRD's plain "Invoice" format instead of a Tax Invoice.
              </li>
              <li>
                <strong>Enable IRD CBMS Sync</strong> — turns on automatic
                submission to IRD for every invoice created from this point
                on.
              </li>
              <li>
                <strong>IRD Environment</strong> — Mock (Dev), Sandbox
                (Test), or Live (Production). Only <strong>Live</strong>{" "}
                actually files real invoices with IRD; Mock/Sandbox are for
                testing and must never be left on once the clinic is
                operating for real.
              </li>
              <li>
                <strong>IRD API URL / API Username / API Password</strong> —
                the clinic's real Taxpayer Portal credentials for Live mode
                (the URL auto-fills per environment and can be left as-is).
              </li>
            </ul>
            <p className="mt-2">
              Saving pushes this configuration to the billing server. If that
              push fails, a warning appears saying sync credentials didn't
              reach the billing backend — real IRD sync will not work until
              that's resolved, even though the settings page itself shows
              saved.
            </p>
          </section>

          <section>
            <h3 className="font-semibold mb-1">1. Creating an Invoice</h3>
            <p>
              A visit's consultation, any lab tests, and any medicines are
              billed together as <strong>one invoice with one IRD number</strong>{" "}
              from the <strong>Billing Counter</strong>. The "New Invoice"
              button on Appointment Billing or Pathology, and "New Sale" /
              "Fulfill Sale" on Pharmacy, all open the same Billing Counter —
              it can also be reached directly from the sidebar. Pick{" "}
              <strong>Service</strong>, <strong>Lab Test</strong>, or{" "}
              <strong>Medicine</strong> to add each line, then{" "}
              <strong>Create one invoice</strong> to finalize it.
            </p>
            <p className="mt-2">
              Each invoice is assigned a sequential invoice number in the
              format <code>INV-{"{fiscal year}"}-{"{0000}"}</code>, unique
              per clinic and Nepali fiscal year. Invoice numbers are never
              reused or skipped, and are assigned automatically — staff do
              not choose or edit them.
            </p>
            <p className="mt-2">
              Once created, an invoice shows up in the matching module's own
              list — Appointment Billing, Pathology, or Pharmacy — where it
              can be printed, paid, or reversed (see below).
            </p>
          </section>

          <section>
            <h3 className="font-semibold mb-1">2. IRD Synchronization</h3>
            <p>
              If IRD sync is enabled (see Administrator Setup above), every
              finalized invoice is sent to the Government of Nepal's Central
              Billing Monitoring System (CBMS) automatically at the moment of
              creation. Each invoice's <strong>IRD Status</strong> shows one
              of: <strong>✅ Synced</strong>, <strong>⚠️ Failed</strong> (with
              the reason), or <strong>➖ N/A</strong> (sync not enabled or
              not yet attempted) — with a <strong>History</strong> link to
              every attempt.
            </p>
            <p className="mt-2">
              If a sync attempt fails (e.g. network issue, IRD outage), the
              system automatically retries with increasing delays (1 minute,
              5 minutes, 30 minutes, 2 hours, then 12 hours). After 5 failed
              attempts, the invoice is flagged{" "}
              <strong>&quot;Needs Manual Review&quot;</strong> and stops
              retrying automatically — a staff member should click{" "}
              <strong>Retry Sync</strong> on the IRD Status badge once the
              underlying issue (credentials, connectivity) is resolved.
            </p>
          </section>

          <section>
            <h3 className="font-semibold mb-1">3. Reprinting an Invoice</h3>
            <p>
              Open the invoice from its module's list and click{" "}
              <strong>Print Invoice</strong> (<strong>Print Receipt</strong>{" "}
              on a pharmacy sale). The first print is the original. Every
              print after that is automatically marked{" "}
              <strong>&quot;COPY OF ORIGINAL – N&quot;</strong> at the top of
              the printout, where N counts which reprint this is (1st, 2nd,
              3rd, and so on) — this happens automatically and cannot be
              turned off, per IRD requirements.
            </p>
          </section>

          <section>
            <h3 className="font-semibold mb-1">4. Cancelling an Invoice</h3>
            <p>
              Open the invoice and click <strong>Cancel Invoice</strong> —
              this button only appears before the invoice has synced to IRD.
              A reason is mandatory; if money was already collected on it, a{" "}
              <strong>Refund Method</strong> (Cash / Card / Wallet / Other)
              must also be chosen before the cancellation can be confirmed.
              Cancelled invoices are never deleted — they remain visible with
              a &quot;Cancelled&quot; status and the recorded reason.
            </p>
            <p className="mt-2">
              To reverse an invoice that has <em>already</em> synced to IRD,
              use <strong>Issue Credit Note</strong> instead (see below) — a
              cancellation is not possible at that stage, and the two buttons
              never appear together on the same invoice.
            </p>
            <p className="mt-2 text-default-500">
              Pharmacy sales have no Cancel Invoice button at all — see{" "}
              <strong>Pharmacy Returns</strong> below for how a pharmacy sale
              is reversed instead.
            </p>
          </section>

          <section>
            <h3 className="font-semibold mb-1">5. Credit Notes &amp; Returns</h3>
            <p>
              On an Appointment Billing or Pathology invoice that has already
              synced to IRD, click <strong>Issue Credit Note</strong>. A list
              of every line on the invoice appears with a checkbox and an
              editable quantity — select exactly which items (and how many
              units of each) are being reversed; anything left unchecked
              stays billed as before. A reason is mandatory, and a{" "}
              <strong>Refund Method</strong> is required if the invoice was
              already paid.
            </p>
            <p className="mt-2">
              The credit note is a brand-new invoice record with negative
              amounts, linked back to the original — the original invoice is
              never edited or deleted, and is submitted to IRD separately via
              IRD's sales-return endpoint, with its own sync status tracked
              the same way as a normal invoice.
            </p>
            <p className="mt-3 font-medium">Pharmacy Returns</p>
            <p>
              Pharmacy has no Credit Note button. Instead, open the sale and
              click <strong>Return Items</strong>, which opens a{" "}
              <strong>Record Return</strong> page. A <strong>Refund
              Method</strong> and a <strong>Reason for Return</strong> are
              both mandatory — IRD compliance requires a reason before{" "}
              <strong>Save Return</strong> / <strong>Confirm Return</strong>{" "}
              can complete.
            </p>
          </section>

          <section>
            <h3 className="font-semibold mb-1">6. Data Retention</h3>
            <p>
              No invoice, invoice line item, or IRD sync record can be deleted from the
              system by any user — this is enforced at the software level, not just by
              policy. Corrections are always made by creating a new record (a
              cancellation note, a credit note, or a pharmacy return), never by editing
              or removing the original.
            </p>
          </section>

          <section>
            <h3 className="font-semibold mb-1">7. Support</h3>
            <p>
              For questions about IRD sync failures, credentials, or this
              manual, contact your clinic administrator.
            </p>
          </section>
        </CardBody>
      </Card>
    </div>
  );
}
