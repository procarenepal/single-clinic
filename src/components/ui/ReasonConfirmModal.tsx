import React, { useState, useEffect } from "react";

import { Modal, ModalContent, ModalHeader, ModalBody, ModalFooter } from "./modal";
import { Button } from "./button";

import { REFUND_METHOD_OPTIONS } from "@/components/billing/ItemizedCreditNoteModal";

interface ReasonConfirmModalProps {
  isOpen: boolean;
  title: string;
  description?: string;
  reasonLabel?: string;
  confirmText?: string;
  confirmColor?: "primary" | "danger";
  isSubmitting?: boolean;
  onClose: () => void;
  onConfirm: (reason: string, refundMethod?: string) => void;
  /**
   * Show the Refund Method selector (same options/meaning as
   * ItemizedCreditNoteModal's — pure reporting metadata, never sent to
   * IRD/CBMS) before the reason field. Pass the invoice's own paidAmount;
   * the question is skipped entirely when it's 0 — nothing was ever
   * collected, so there's nothing to ask how it was given back. Used by
   * Cancel Invoice (cancelling an already-paid invoice is possible — see
   * appointmentBillingService.cancelBilling); omit for callers unrelated
   * to billing (e.g. front-office-desk's hold-reason flow).
   */
  refundablePaidAmount?: number;
}

/**
 * Replaces window.prompt()/confirm() for actions that require a documented
 * reason (IRD compliance: Cancel Invoice, Issue Credit Note).
 */
export function ReasonConfirmModal({
  isOpen,
  title,
  description,
  reasonLabel = "Reason",
  confirmText = "Confirm",
  confirmColor = "danger",
  isSubmitting,
  onClose,
  onConfirm,
  refundablePaidAmount,
}: ReasonConfirmModalProps) {
  const [reason, setReason] = useState("");
  const [refundMethod, setRefundMethod] = useState("cash");

  const hasPayment = (refundablePaidAmount || 0) > 0;

  useEffect(() => {
    if (isOpen) {
      setReason("");
      setRefundMethod("cash");
    }
  }, [isOpen]);

  return (
    <Modal isOpen={isOpen} size="md" onClose={onClose}>
      <ModalContent>
        <ModalHeader>{title}</ModalHeader>
        <ModalBody>
          {description && (
            <p className="text-[12.5px] text-[rgb(var(--color-text-muted))] mb-3">
              {description}
            </p>
          )}

          {hasPayment && (
            <>
              <label className="block text-[12px] font-medium text-[rgb(var(--color-text))] mb-1">
                Refund Method <span className="text-danger">*</span>
              </label>
              <select
                className="w-full h-9 px-3 text-[13px] rounded border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] text-[rgb(var(--color-text))] focus:outline-none focus:ring-2 focus:ring-primary/40 mb-3"
                value={refundMethod}
                onChange={(e) => setRefundMethod(e.target.value)}
              >
                {REFUND_METHOD_OPTIONS.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </>
          )}

          <label className="block text-[12px] font-medium text-[rgb(var(--color-text))] mb-1">
            {reasonLabel} <span className="text-danger">*</span>
          </label>
          <textarea
            autoFocus
            className="w-full min-h-[80px] px-3 py-2 text-[13px] rounded border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] text-[rgb(var(--color-text))] focus:outline-none focus:ring-2 focus:ring-primary/40"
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
            color={confirmColor}
            isDisabled={!reason.trim()}
            isLoading={isSubmitting}
            onPress={() =>
              onConfirm(reason.trim(), hasPayment ? refundMethod : undefined)
            }
          >
            {confirmText}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
