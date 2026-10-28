import { useEffect, useMemo, useState } from "react";

import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
} from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  computeItemizedCreditNoteTotals,
  type ItemSelectionEntry,
  type ItemizedPricingContext,
  type CreditNotableItem,
} from "@/services/core/billingLifecycleCore";
import type {
  TaxEngineCalculationInput,
  TaxEngineResult,
} from "@/utils/taxEngine";

const formatCurrency = (amount: number) =>
  `NPR ${Math.abs(amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export interface ItemizedCreditNoteInvoice {
  invoiceNumber: string;
  items: CreditNotableItem[];
  discountType?: "flat" | "percent";
  discountValue?: number;
  taxPercentage?: number;
  /**
   * How much of this invoice was actually collected. When this is 0 (an
   * IRD-synced but never-paid invoice — credit notes only require sync, not
   * a paid balance), there is nothing to refund, so the modal skips asking
   * how one was given back.
   */
  paidAmount?: number;
}

/**
 * How the reversed amount is actually being handed back — pure reporting
 * metadata (see billingLifecycleCore.creditNoteDocumentTail), never filed
 * with IRD. "wallet" covers the automatic case — refundWalletIfApplicable
 * already refunds the wallet-funded share with no staff action — so it is
 * offered here as an explicit, honest choice rather than hidden, for an
 * invoice paid partly or wholly from the wallet.
 */
export const REFUND_METHOD_OPTIONS = [
  { key: "cash", label: "Cash" },
  { key: "card", label: "Card / Bank Transfer" },
  { key: "wallet", label: "Wallet credit (automatic)" },
  { key: "other", label: "Not yet refunded / Other" },
] as const;

interface ItemizedCreditNoteModalProps {
  isOpen: boolean;
  invoice: ItemizedCreditNoteInvoice | null;
  /** Which field on each item holds its display name (appointment vs pathology). */
  itemNameField: "appointmentTypeName" | "testName";
  breakdownFn: (input: TaxEngineCalculationInput) => TaxEngineResult;
  isSubmitting?: boolean;
  onClose: () => void;
  onConfirm: (
    selection: ItemSelectionEntry[],
    reason: string,
    refundMethod?: string,
  ) => void;
}

/**
 * "Issue Credit Note", but choosing which items (and, for a quantity > 1
 * line, how much of it) are actually being returned — rather than
 * reversing the whole invoice. Modeled on Pharmacy's own purchase-return
 * screen (src/pages/dashboard/pharmacy/purchase-return.tsx): a checkbox
 * per line, a quantity input once checked, one live-computed total.
 *
 * The preview total below is computed via the SAME
 * computeItemizedCreditNoteTotals the backend uses to build the actual
 * credit note (see billingLifecycleCore.buildItemizedCreditNoteSkeleton) —
 * what staff see here before confirming is guaranteed to match what gets
 * filed, not a separately-maintained approximation.
 */
export function ItemizedCreditNoteModal({
  isOpen,
  invoice,
  itemNameField,
  breakdownFn,
  isSubmitting,
  onClose,
  onConfirm,
}: ItemizedCreditNoteModalProps) {
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [reason, setReason] = useState("");
  const [refundMethod, setRefundMethod] = useState("cash");

  // Nothing to refund if the invoice was never paid (a credit note only
  // requires IRD sync — see issueItemizedCreditNote).
  const hasPayment = (invoice?.paidAmount || 0) > 0;

  useEffect(() => {
    if (!isOpen) return;
    setCheckedIds(new Set());
    setReason("");
    setRefundMethod("cash");
    setQuantities(
      Object.fromEntries(
        (invoice?.items || []).map((item) => [item.id, item.quantity || 1]),
      ),
    );
    // Re-seed only when the modal opens for a (possibly new) invoice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, invoice?.invoiceNumber]);

  const selection: ItemSelectionEntry[] = useMemo(
    () =>
      Array.from(checkedIds).map((itemId) => ({
        itemId,
        quantity: quantities[itemId] || 1,
      })),
    [checkedIds, quantities],
  );

  const pricing: ItemizedPricingContext = {
    discountType: invoice?.discountType,
    discountValue: invoice?.discountValue,
    defaultTaxPercentage: invoice?.taxPercentage,
  };

  const preview = useMemo(() => {
    if (!invoice || selection.length === 0) return null;

    return computeItemizedCreditNoteTotals(
      invoice.items,
      selection,
      pricing,
      breakdownFn,
    ).totals;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice, selection, breakdownFn]);

  const toggleItem = (itemId: string, next: boolean) => {
    setCheckedIds((prev) => {
      const copy = new Set(prev);

      if (next) copy.add(itemId);
      else copy.delete(itemId);

      return copy;
    });
  };

  const setQuantity = (itemId: string, value: number, max: number) => {
    const clamped = Math.min(Math.max(1, Math.floor(value) || 1), Math.max(1, max));

    setQuantities((prev) => ({ ...prev, [itemId]: clamped }));
  };

  const canSubmit = selection.length > 0 && reason.trim().length > 0;

  return (
    <Modal isOpen={isOpen} size="2xl" onClose={onClose}>
      <ModalContent>
        <ModalHeader>Issue Credit Note</ModalHeader>
        <ModalBody>
          <p className="text-[12.5px] text-[rgb(var(--color-text-muted))] mb-3">
            Select which items are actually being returned
            {invoice ? ` from Invoice ${invoice.invoiceNumber}` : ""}. Items
            left unchecked stay on the original invoice.
          </p>

          <div className="border border-[rgb(var(--color-border))] rounded divide-y divide-[rgb(var(--color-border))] max-h-[280px] overflow-y-auto">
            {(invoice?.items || []).map((item) => {
              const checked = checkedIds.has(item.id);
              const maxQty = Math.max(1, item.quantity || 1);
              const name =
                (item as any)[itemNameField] || (item as any).appointmentTypeName || (item as any).testName || "Item";

              return (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 px-3 py-2.5"
                >
                  <Checkbox
                    isSelected={checked}
                    onValueChange={(next) => toggleItem(item.id, next)}
                  >
                    <span className="text-[13px] text-[rgb(var(--color-text))]">
                      {name}
                    </span>
                    <span className="ml-2 text-[11px] text-[rgb(var(--color-text-muted))]">
                      ({maxQty} × {formatCurrency(item.price)} ={" "}
                      {formatCurrency(item.amount)})
                    </span>
                  </Checkbox>

                  {checked && maxQty > 1 && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <label className="text-[11px] text-[rgb(var(--color-text-muted))]">
                        Qty
                      </label>
                      <input
                        className="w-16 h-7 px-2 text-[12px] rounded border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] text-[rgb(var(--color-text))] focus:outline-none focus:ring-1 focus:ring-primary/40"
                        max={maxQty}
                        min={1}
                        type="number"
                        value={quantities[item.id] ?? maxQty}
                        onChange={(e) =>
                          setQuantity(item.id, Number(e.target.value), maxQty)
                        }
                      />
                      <span className="text-[11px] text-[rgb(var(--color-text-muted))]">
                        of {maxQty}
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="mt-4 rounded border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface-2))] p-3">
            {preview ? (
              <div className="flex flex-col gap-1 text-[12.5px]">
                <div className="flex justify-between text-[rgb(var(--color-text-muted))]">
                  <span>Subtotal</span>
                  <span>{formatCurrency(preview.subtotal)}</span>
                </div>
                {preview.totalDiscountAmount > 0 && (
                  <div className="flex justify-between text-[rgb(var(--color-text-muted))]">
                    <span>Discount</span>
                    <span>-{formatCurrency(preview.totalDiscountAmount)}</span>
                  </div>
                )}
                {preview.taxAmount > 0 && (
                  <div className="flex justify-between text-[rgb(var(--color-text-muted))]">
                    <span>Tax</span>
                    <span>{formatCurrency(preview.taxAmount)}</span>
                  </div>
                )}
                <div className="flex justify-between font-semibold text-[rgb(var(--color-text))] pt-1 border-t border-[rgb(var(--color-border))]">
                  <span>Credit Note Total</span>
                  <span>{formatCurrency(preview.totalAmount)}</span>
                </div>
              </div>
            ) : (
              <p className="text-[12px] text-[rgb(var(--color-text-muted))]">
                Select at least one item to see the credit note total.
              </p>
            )}
          </div>

          {hasPayment && (
            <>
              <label className="block text-[12px] font-medium text-[rgb(var(--color-text))] mt-4 mb-1">
                Refund Method <span className="text-danger">*</span>
              </label>
              <select
                className="w-full h-9 px-3 text-[13px] rounded border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] text-[rgb(var(--color-text))] focus:outline-none focus:ring-2 focus:ring-primary/40"
                value={refundMethod}
                onChange={(e) => setRefundMethod(e.target.value)}
              >
                {REFUND_METHOD_OPTIONS.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-[rgb(var(--color-text-muted))] mt-1">
                How the amount already paid is being given back. Choose
                "Wallet credit" if this invoice was paid from the patient's
                wallet — that portion is refunded automatically.
              </p>
            </>
          )}

          <label className="block text-[12px] font-medium text-[rgb(var(--color-text))] mt-4 mb-1">
            Reason <span className="text-danger">*</span>
          </label>
          <textarea
            className="w-full min-h-[70px] px-3 py-2 text-[13px] rounded border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] text-[rgb(var(--color-text))] focus:outline-none focus:ring-2 focus:ring-primary/40"
            placeholder="Enter the reason..."
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </ModalBody>
        <ModalFooter>
          <Button color="default" isDisabled={isSubmitting} variant="light" onPress={onClose}>
            Cancel
          </Button>
          <Button
            color="danger"
            isDisabled={!canSubmit}
            isLoading={isSubmitting}
            onPress={() =>
              onConfirm(
                selection,
                reason.trim(),
                hasPayment ? refundMethod : undefined,
              )
            }
          >
            Issue Credit Note
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
