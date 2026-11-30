/**
 * Appointment Billing Page — Clinic Clarity, zero HeroUI
 * Replaced: Card, Button, Input, Select, Autocomplete, Table, Chip,
 *           Divider, Pagination, Modal, Switch, Tabs (@heroui)
 */

import React, { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  IoReceiptOutline,
  IoAddOutline,
  IoTrashOutline,
  IoEyeOutline,
  IoCash,
  IoSettings,
  IoStatsChartOutline,
  IoSearchOutline,
  IoPencilOutline,
  IoPrintOutline,
  IoCloseOutline,
  IoChevronDown,
  IoCheckmarkCircleOutline,
  IoEllipsisVerticalOutline,
} from "react-icons/io5";

import {
  Dropdown,
  DropdownTrigger,
  DropdownMenu,
  DropdownItem,
  DropdownSection,
} from "@/components/ui/dropdown";
import { useAuthContext } from "@/context/AuthContext";
import { title } from "@/components/primitives";
import { addToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/billing/StatusBadge";
import { IrdSyncBadge } from "@/components/billing/IrdSyncBadge";
import { AgingTag } from "@/components/billing/AgingTag";

// Services
import { appointmentBillingService } from "@/services/appointmentBillingService";
import { isCommissionOnlyLine } from "@/services/core/visitChargeCore";
import { usePaymentIdempotencyKey } from "@/hooks/usePaymentIdempotencyKey";
import { useUrlState } from "@/hooks/useUrlState";
import { getPatientOutstandingSummary } from "@/utils/patientOutstanding";
import { formatLocalDate, parseLocalDate } from "@/utils/localDate";
import {
  DateRangeFilter,
  DATE_RANGE_OPTIONS,
  isOnExactDate,
  isWithinDateRange,
  SortDirection,
} from "@/utils/billingListControls";
import { patientService } from "@/services/patientService";
import { doctorService } from "@/services/doctorService";
import { expertService } from "@/services/expertService";
import { appointmentTypeService } from "@/services/appointmentTypeService";
import { treatmentCategoryService } from "@/services/treatmentCategoryService";
import {
  getLastPaymentMethod,
  setLastPaymentMethod,
} from "@/utils/lastUsedPreferences";
import {
  AppointmentBilling,
  AppointmentBillingItem,
  AppointmentBillingSettings,
  Patient,
  Doctor,
  AppointmentType,
  TreatmentCategory,
} from "@/types/models";

// ── Types ───────────────────────────────────────────────────────────────────
interface InvoiceFormData {
  patientId: string;
  patientName: string;
  patientPanVat?: string;
  doctorId: string;
  doctorName: string;
  doctorType: "regular" | "visitor";
  invoiceDate: string;
  items: AppointmentBillingItem[];
  discountType: "flat" | "percent";
  discountValue: number;
  notes: string;
  /**
   * Per-invoice VAT override — whether tax applies is a clinic-wide default
   * (billingSettings.enableTax) but IRD's rules only require VAT on sales
   * that are actually taxable, and a single global on/off doesn't fit
   * clinics whose sales are a mix. Defaults to the clinic setting but staff
   * can flip it per invoice at creation time.
   */
  applyTax: boolean;
}

// ── UI Helpers ─────────────────────────────────────────────────────────────
function SearchSelect({
  label,
  items,
  value,
  onChange,
  disabled,
  required,
  hint,
  placeholder,
  onQuickAdd,
  quickAddLabel,
}: {
  label: string;
  items: { id: string; primary: string; secondary?: string }[];
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
  required?: boolean;
  hint?: string;
  placeholder?: string;
  onQuickAdd?: () => void;
  quickAddLabel?: string;
}) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const filtered = (
    q
      ? items.filter(
          (i) =>
            (i.primary || "").toLowerCase().includes(q.toLowerCase()) ||
            (i.secondary || "").toLowerCase().includes(q.toLowerCase()),
        )
      : items
  ).slice(0, 100);
  const selected = items.find((i) => i.id === value);

  return (
    <div className="flex flex-col gap-1 relative">
      <label className="text-[12px] font-medium text-text-muted">
        {label}
        {required && <span className="text-red-500 ml-0.5">*</span>}
      </label>
      <div
        className={`flex items-center h-9 border border-border-base rounded focus-within:border-primary focus-within:ring-1 focus-within:ring-primary/20 bg-surface ${disabled ? "bg-surface-2" : ""}`}
        onClick={() => !disabled && setOpen(true)}
      >
        <IoSearchOutline className="ml-2.5 w-3.5 h-3.5 text-text-muted/50 shrink-0" />
        <input
          className="flex-1 text-[12.5px] px-2 bg-transparent focus:outline-none text-text-main placeholder:text-text-muted/40 w-full"
          disabled={disabled}
          placeholder={placeholder || `Search…`}
          value={selected && !open ? selected.primary || "" : q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
        />
        {value && !disabled && (
          <button
            className="mr-2 text-text-muted hover:text-text-main"
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChange("");
              setQ("");
            }}
          >
            <IoCloseOutline className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
      {hint && <p className="text-[10.5px] text-text-muted/70">{hint}</p>}
      {open && !disabled && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute z-20 top-full mt-1 left-0 right-0 bg-surface border border-border-base rounded max-h-48 overflow-y-auto shadow-lg">
            {filtered.length === 0 ? (
              <p className="px-3 py-2 text-[12px] text-text-muted/70">
                No results
              </p>
            ) : (
              filtered.map((i) => (
                <button
                  key={i.id}
                  className={`w-full text-left px-3 py-2 hover:bg-surface-2 ${i.id === value ? "bg-primary/5" : ""}`}
                  type="button"
                  onClick={() => {
                    onChange(i.id);
                    setQ("");
                    setOpen(false);
                  }}
                >
                  <p className="text-[12.5px] text-text-main">{i.primary}</p>
                  {i.secondary && (
                    <p className="text-[11px] text-text-muted/60">
                      {i.secondary}
                    </p>
                  )}
                </button>
              ))
            )}
            {onQuickAdd && (
              <button
                className="w-full text-left px-3 py-2 border-t border-border-base text-primary hover:bg-surface-2 flex items-center gap-1.5"
                type="button"
                onClick={() => {
                  setOpen(false);
                  onQuickAdd();
                }}
              >
                <IoAddOutline className="w-3.5 h-3.5" />
                <span className="text-[12.5px] font-medium">
                  {quickAddLabel || "Add new"}
                </span>
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function FlatInput({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
  disabled,
  prefixText,
  suffixText,
  hint,
  required,
  min,
  max,
  step,
}: {
  label: string;
  value: string;
  onChange?: (v: string) => void;
  type?: string;
  placeholder?: string;
  disabled?: boolean;
  prefixText?: string;
  suffixText?: string;
  hint?: string;
  required?: boolean;
  min?: string;
  max?: string;
  step?: string;
}) {
  return (
    <div className="flex flex-col gap-1 w-full">
      <label className="text-[12px] font-medium text-text-muted">
        {label}
        {required && <span className="text-red-500 ml-0.5">*</span>}
      </label>
      <div
        className={`flex items-center h-9 border border-border-base rounded bg-surface focus-within:border-primary focus-within:ring-1 focus-within:ring-primary/20 ${disabled ? "bg-surface-2" : ""}`}
      >
        {prefixText && (
          <span className="pl-2.5 text-[12px] text-text-muted/50 shrink-0">
            {prefixText}
          </span>
        )}
        <input
          className="flex-1 w-full px-2.5 text-[12.5px] bg-transparent focus:outline-none text-text-main placeholder:text-text-muted/40 disabled:text-text-muted/30"
          disabled={disabled}
          max={max}
          min={min}
          placeholder={placeholder}
          step={step}
          type={type}
          value={value}
          onChange={(e) => onChange?.(e.target.value)}
        />
        {suffixText && (
          <span className="pr-2.5 text-[12px] text-text-muted/50 shrink-0">
            {suffixText}
          </span>
        )}
      </div>
      {hint && <p className="text-[10.5px] text-text-muted/70">{hint}</p>}
    </div>
  );
}

function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (c: boolean) => void;
  label: string;
}) {
  return (
    <label className="flex items-center gap-2 cursor-pointer select-none">
      <div
        className={`relative inline-flex items-center w-10 h-[22px] rounded-full transition-colors duration-200 ease-in-out ${
          checked
            ? "bg-primary border border-primary"
            : "bg-gray-200 border border-gray-300 dark:bg-gray-600 dark:border-gray-500"
        }`}
      >
        <div
          className={`absolute top-[3px] left-[3px] w-4 h-4 bg-white rounded-full shadow transition-transform duration-200 ease-in-out ${
            checked ? "translate-x-[18px]" : "translate-x-0"
          }`}
        />
      </div>
      <span className="text-[12.5px] text-text-main">{label}</span>
      <input
        checked={checked}
        className="sr-only"
        type="checkbox"
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}

function ModalShell({
  title,
  subtitle,
  onClose,
  children,
  footer,
  size = "lg",
  disabled,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
  footer: React.ReactNode;
  size?: "md" | "lg" | "xl" | "5xl";
  disabled?: boolean;
}) {
  const widthMap = {
    md: "max-w-md",
    lg: "max-w-2xl",
    xl: "max-w-3xl",
    "5xl": "max-w-5xl",
  };
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el =
      document.getElementById("dashboard-scroll-container") || document.body;
    const prev = el.style.overflow;

    el.style.overflow = "hidden";

    return () => {
      el.style.overflow = prev;
    };
  }, []);

  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !disabled) onClose();
    };

    window.addEventListener("keydown", handler);

    return () => window.removeEventListener("keydown", handler);
  }, [onClose, disabled]);

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40 px-4 overflow-hidden"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !disabled) onClose();
      }}
    >
      <div
        ref={panelRef}
        className={`bg-surface border border-border-base rounded w-full ${widthMap[size]} flex flex-col max-h-[90vh] shadow-xl outline-none`}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between px-4 py-3 border-b border-border-base shrink-0">
          <div>
            <h3 className="text-[14px] font-semibold text-text-main">
              {title}
            </h3>
            {subtitle && <div className="mt-1">{subtitle}</div>}
          </div>
          {!disabled && (
            <button
              aria-label="Close"
              className="text-text-muted hover:text-text-main mt-0.5"
              type="button"
              onClick={onClose}
            >
              <IoCloseOutline className="w-4 h-4" />
            </button>
          )}
        </div>
        <div className="p-4 overflow-y-auto flex-1">{children}</div>
        <div className="flex justify-end gap-2 px-4 py-3 border-t border-border-base shrink-0 bg-surface-2/50">
          {footer}
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ── Main Page ───────────────────────────────────────────────────────────────
export default function AppointmentBillingPage() {
  const { clinicId, currentUser, userData } = useAuthContext();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const filterDate = searchParams.get("date");
  // "clinical" | "pathology" | "pharmacy" — set by the Daily Report's
  // per-category revenue cards so each drills into its own subset.
  const filterKind = searchParams.get("kind");

  const isClinicAdmin = userData?.role === "clinic-admin";

  // Tabs: 'create' | 'manage' | 'settings'
  // Creation moved to the Billing Counter, so this screen opens on the list.
  const [activeTab, setActiveTab] = useState("manage");

  // Data
  const [patients, setPatients] = useState<Patient[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [experts, setExperts] = useState<any[]>([]);
  const [appointmentTypes, setAppointmentTypes] = useState<AppointmentType[]>(
    [],
  );
  const [billings, setBillings] = useState<AppointmentBilling[]>([]);
  const [billingSettings, setBillingSettings] =
    useState<AppointmentBillingSettings | null>(null);
  const [treatmentCategories, setTreatmentCategories] = useState<
    TreatmentCategory[]
  >([]);

  // States
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  // URL-backed (see useUrlState) so the search/filter survive opening an
  // invoice and coming back.
  const [searchQuery, setSearchQuery] = useUrlState("q", "");
  const [currentPage, setCurrentPage] = useState(1);
  const [dateRangeFilter, setDateRangeFilter] = useUrlState<DateRangeFilter>(
    "range",
    "all",
  );
  const [sortField, setSortField] = useState<"date" | "amount" | null>(null);
  const [sortDir, setSortDir] = useState<SortDirection>("desc");
  const itemsPerPage = 10;

  // Modals
  const [showInvoiceModal, setShowInvoiceModal] = useState(false);
  const [selectedBilling, setSelectedBilling] =
    useState<AppointmentBilling | null>(null);

  // ── Quick-add patient (walk-in / one-time customer) ─────────────────────
  const [showQuickAddPatient, setShowQuickAddPatient] = useState(false);
  const [quickAddSaving, setQuickAddSaving] = useState(false);
  const [quickAddForm, setQuickAddForm] = useState({
    name: "",
    mobile: "",
    gender: "other" as "male" | "female" | "other",
    address: "",
  });

  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [paymentProcessing, setPaymentProcessing] = useState(false);
  const [selectedBillingForPayment, setSelectedBillingForPayment] =
    useState<AppointmentBilling | null>(null);
  const paymentKey = usePaymentIdempotencyKey();
  const [paymentForm, setPaymentForm] = useState({
    amount: "",
    method: getLastPaymentMethod("cash"),
    reference: "",
    notes: "",
  });


  // Form Data (Create)
  const emptyForm: InvoiceFormData = {
    patientId: "",
    patientName: "",
    patientPanVat: "",
    doctorId: "",
    doctorName: "",
    doctorType: "regular",
    invoiceDate: formatLocalDate(),
    items: [],
    discountType: "percent",
    discountValue: 0,
    notes: "",
    applyTax: false,
  };
  const [formData, setFormData] = useState<InvoiceFormData>(emptyForm);
  const [calculations, setCalculations] = useState({
    subtotal: 0,
    itemDiscountAmount: 0,
    mainDiscountAmount: 0,
    totalDiscount: 0,
    taxAmount: 0,
    totalAmount: 0,
    taxableAmount: 0,
    exemptAmount: 0,
  });
  const [patientDue, setPatientDue] = useState(0);
  const [otherModulesDue, setOtherModulesDue] = useState(0);

  // Settings tab form
  const [paymentMethodForm, setPaymentMethodForm] = useState({
    name: "",
    key: "",
    description: "",
    requiresReference: false,
    icon: "💳",
  });
  const [isAddingPaymentMethod, setIsAddingPaymentMethod] = useState(false);
  const [taxSettingsForm, setTaxSettingsForm] = useState({
    enableTax: false,
    defaultTaxPercentage: 0,
    taxLabel: "VAT",
  });
  const [isSavingTaxSettings, setIsSavingTaxSettings] = useState(false);

  useEffect(() => {
    if (!billingSettings) return;
    setTaxSettingsForm({
      enableTax: Boolean(billingSettings.enableTax),
      defaultTaxPercentage: billingSettings.defaultTaxPercentage || 0,
      taxLabel: billingSettings.taxLabel || "VAT",
    });
  }, [billingSettings]);

  const handleSaveTaxSettings = async () => {
    if (!clinicId || !currentUser) return;
    setIsSavingTaxSettings(true);
    try {
      await appointmentBillingService.updateBillingSettings(
        clinicId,
        taxSettingsForm,
        currentUser.uid,
      );
      const updated =
        await appointmentBillingService.getBillingSettings(clinicId);

      if (updated) setBillingSettings(updated);
      addToast({ title: "Tax settings saved", color: "success" });
    } catch (e) {
      addToast({ title: "Failed to save tax settings", color: "danger" });
    } finally {
      setIsSavingTaxSettings(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [clinicId]);
  useEffect(() => {
    if (filterDate) setActiveTab("manage");
  }, [filterDate]);
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery]);
  useEffect(() => {
    calculateTotals();
  }, [
    formData.items,
    formData.discountType,
    formData.discountValue,
    formData.applyTax,
    billingSettings,
  ]);

  const loadData = async () => {
    if (!clinicId) return;
    try {
      setLoading(true);
      const settings =
        await appointmentBillingService.getBillingSettings(clinicId);

      if (!settings?.enabledByAdmin || !settings?.isActive) return;
      setBillingSettings(settings);
      setFormData((prev) => ({ ...prev, applyTax: Boolean(settings.enableTax) }));

      const [pData, dData, expData, aData, bData, tcData] = await Promise.all([
        patientService.getPatientsByClinic(clinicId),
        doctorService.getDoctorsByClinic(clinicId),
        expertService.getExpertsByClinic(clinicId),
        appointmentTypeService.getAppointmentTypesByClinic(
          clinicId,
        ),
        appointmentBillingService.getBillingByClinic(
          clinicId,
        ),
        treatmentCategoryService.getCategoriesByClinic(clinicId),
      ]);

      setPatients(pData);
      setDoctors(dData);
      setExperts(expData || []);
      setAppointmentTypes(aData);
      setTreatmentCategories(tcData);
      // The exact-date deep link (filterDate) is applied as a display
      // filter below, alongside the All/Today/Week/Month preset — not
      // here at fetch time. Pre-restricting the fetched data to one day
      // used to mean the preset buttons had nothing but that one day left
      // to filter, making them look broken (every click did nothing)
      // whenever the deep-linked day wasn't today.
      setBillings(bData || []);
      setFormData((p) => ({
        ...p,
        discountType: settings.defaultDiscountType,
        discountValue: settings.defaultDiscountValue,
      }));
    } catch (e) {
      addToast({ title: "Error loading data", color: "danger" });
    } finally {
      setLoading(false);
    }
  };

  const handleQuickAddPatient = async () => {
    if (!clinicId) return;
    const name = quickAddForm.name.trim();
    const mobile = quickAddForm.mobile.trim();

    if (!name || !mobile) {
      addToast({
        title: "Validation Error",
        description: "Name and mobile number are required.",
        color: "danger",
      });

      return;
    }

    setQuickAddSaving(true);
    try {
      const regNumber =
        await patientService.getNextRegistrationNumber(clinicId);
      const newPatientId = await patientService.createPatient({
        regNumber,
        name,
        mobile,
        address: quickAddForm.address.trim() || "N/A",
        gender: quickAddForm.gender,
        dob: new Date(),
        age: "",
        doctorId: "",
        medicalConditions: [],
        clinicId,
        branchId: clinicId,
        isActive: true,
        isCritical: false,
        createdBy: currentUser?.uid || "",
      });

      const newPatient: Patient = {
        id: newPatientId,
        regNumber,
        name,
        mobile,
        address: quickAddForm.address.trim() || "N/A",
        gender: quickAddForm.gender,
        dob: new Date(),
        age: "",
        doctorId: "",
        medicalConditions: [],
        clinicId,
        branchId: clinicId,
        isActive: true,
        isCritical: false,
        createdAt: new Date(),
        updatedAt: new Date(),
        createdBy: currentUser?.uid || "",
      };

      setPatients((prev) => [newPatient, ...prev]);
      await handlePatientChange(newPatientId);

      addToast({
        title: "Patient added",
        description: `${name} added and selected for this invoice.`,
        color: "success",
      });

      setQuickAddForm({ name: "", mobile: "", gender: "other", address: "" });
      setShowQuickAddPatient(false);
    } catch (e) {
      addToast({
        title: "Error",
        description: "Failed to add patient. Please try again.",
        color: "danger",
      });
    } finally {
      setQuickAddSaving(false);
    }
  };

  const calculateTotals = () => {
    if (!formData.items.length || !billingSettings) return;
    setCalculations(
      appointmentBillingService.calculateInvoiceTotals(
        formData.items,
        formData.discountType,
        formData.discountValue,
        formData.applyTax ? billingSettings.defaultTaxPercentage : 0,
      ),
    );
  };

  // ── Create Invoice Logic ───────────────────────────────────────────────────
  const handlePatientChange = async (id: string) => {
    const p = patients.find((x) => x.id === id);

    if (p) {
      setFormData((prev) => ({
        ...prev,
        patientId: id,
        patientName: p.name,
        patientPanVat: p.patientPanVat || prev.patientPanVat,
      }));
      // Fetch patient's previous due amount
      try {
        const patientInvoices =
          await appointmentBillingService.getBillingByPatient(id, clinicId!);
        const totalDue = patientInvoices.reduce(
          (sum, inv) => sum + (inv.balanceAmount || 0),
          0,
        );

        setPatientDue(totalDue);

        // Also surface dues sitting in pathology/pharmacy — a patient can
        // owe money there without it showing anywhere on this form
        // otherwise, so staff would only find out after already creating
        // the invoice.
        getPatientOutstandingSummary(id, clinicId!)
          .then((summary) =>
            setOtherModulesDue(summary.pathologyDue + summary.pharmacyDue),
          )
          .catch(() => setOtherModulesDue(0));

        // Auto-populate unbilled appointments
        try {
          const { appointmentService } = await import(
            "@/services/appointmentService"
          );
          const allAppointments =
            await appointmentService.getAppointmentsByPatient(id);
          const unbilled = allAppointments.filter(
            (app) =>
              !app.billingId && // Not already billed
              !(app as any).consultationBillingId && // Not already auto-billed at check-in/routing
              // Front-office now accumulates a visit's charges on the
              // appointment itself (pendingVisitItems) and files ONE
              // invoice at checkout — during that window billingId is
              // still null, so without these two checks an in-progress
              // visit (often with a wallet deposit already collected)
              // looks "unbilled" here and gets billed a second time from
              // this screen while front-office still holds its charges.
              !(app as any).pendingVisitItems?.length &&
              !(app as any).billedOnAppointmentId &&
              (app as any).checkoutCompleted !== true &&
              app.status !== "cancelled" &&
              app.status !== "no-show",
          );

          if (unbilled.length > 0) {
            const newItems = unbilled.map((app, index) => {
              const at = appointmentTypes.find(
                (t) => t.id === app.appointmentTypeId,
              );
              const doc = doctors.find((d) => d.id === app.doctorId);
              const exp = experts.find((e) => e.id === app.doctorId);
              const clinician = doc || exp;

              const price = at?.price || 0;
              const quantity = 1;
              const commission =
                clinician?.defaultCommission ||
                billingSettings?.defaultCommission ||
                0;

              return {
                id: `item_${Date.now()}_${index}`,
                appointmentTypeId: app.appointmentTypeId || "",
                appointmentTypeName: at?.name || "Consultation",
                price,
                quantity,
                commission,
                doctorId: app.doctorId || "",
                doctorName: clinician?.name || "",
                discountType: "percent" as "percent" | "flat",
                discountValue: 0,
                discountAmount: 0,
                amount: price,
                appointmentId: app.id,
                // Sourced from the appointment's own Appointment Type — this
                // used to be left unset entirely, so category-driven tax
                // settings were silently ignored for items auto-populated
                // from a patient's unbilled appointments.
                isTaxable: at?.isTaxable,
                taxRate: at?.taxRate,
              } as any;
            });

            setFormData((prev) => ({
              ...prev,
              doctorId: newItems[0].doctorId,
              doctorName: newItems[0].doctorName,
              items: newItems,
            }));
          } else {
            // No unbilled appointments found, clear items so user can manually add
            setFormData((prev) => ({ ...prev, items: [] }));
          }
        } catch (e) {
          console.error("Error auto-populating appointments:", e);
        }
      } catch (e) {
        console.error("Error fetching patient due balance:", e);
        setPatientDue(0);
        setOtherModulesDue(0);
      }
    } else {
      setFormData((prev) => ({
        ...prev,
        patientId: "",
        patientName: "",
        items: [],
      }));
      setPatientDue(0);
      setOtherModulesDue(0);
    }
  };

  const handleDoctorChange = (id: string) => {
    const d = doctors.find((x) => x.id === id);

    if (d) {
      const type =
        (d.doctorType || "regular").toLowerCase() === "visitor"
          ? "visitor"
          : "regular";

      setFormData((prev) => ({
        ...prev,
        doctorId: id,
        doctorName: d.name,
        doctorType: type as "regular" | "visitor",
      }));

      // Update items that were using the previous main doctor
      setFormData((prev) => ({
        ...prev,
        items: prev.items.map((item) =>
          !item.doctorId || item.doctorId === ""
            ? { ...item, doctorId: id, doctorName: d.name }
            : item,
        ),
      }));
    } else {
      setFormData((prev) => ({
        ...prev,
        doctorId: "",
        doctorName: "",
        doctorType: "regular",
      }));
    }
  };

  const addInvoiceItem = () => {
    setFormData((p) => ({
      ...p,
      items: [
        ...p.items,
        {
          id: `item_${Date.now()}`,
          appointmentTypeId: "",
          appointmentTypeName: "",
          price: 0,
          quantity: 1,
          commission:
            (
              doctors.find((d) => d.id === formData.doctorId) ||
              experts.find((e) => e.id === formData.doctorId)
            )?.defaultCommission ??
            billingSettings?.defaultCommission ??
            0,
          doctorId: formData.doctorId,
          doctorName: formData.doctorName,
          discountType: "percent",
          discountValue: 0,
          discountAmount: 0,
          amount: 0,
        },
      ],
    }));
  };

  const removeInvoiceItem = (index: number) => {
    setFormData((p) => {
      const newItems = [...p.items];

      newItems.splice(index, 1);

      return { ...p, items: newItems };
    });
  };

  const updateInvoiceItem = (
    index: number,
    updates: Partial<AppointmentBillingItem>,
  ) => {
    // Collected outside setFormData's updater and shown after it returns —
    // an updater can run more than once for one call (e.g. React Strict
    // Mode), and a toast is a side effect that must not fire twice for it.
    let priceWarning: string | null | undefined;

    setFormData((p) => {
      const items = [...p.items];
      const item = { ...items[index], ...updates };

      // Auto-fetch price and category if appointment type changes
      if ("appointmentTypeId" in updates) {
        const at = appointmentTypes.find(
          (t) => t.id === updates.appointmentTypeId,
        );

        if (at) {
          const doc = doctors.find(
            (d) => d.id === (item.doctorId || p.doctorId),
          );
          const exp = experts.find(
            (e) => e.id === (item.doctorId || p.doctorId),
          );
          const clinician = doc || exp;
          const resolved =
            appointmentBillingService.resolveItemFieldsFromAppointmentType(
              at,
              clinician
                ? {
                    kind: doc ? "doctor" : "expert",
                    consultationCharge: doc?.consultationCharge,
                    defaultCommission: clinician.defaultCommission,
                  }
                : null,
            );

          priceWarning = resolved.priceWarning;
          Object.assign(item, resolved);
        }
      }

      // Auto-fetch price + commission if clinician changes — a doctor-priced
      // type (pricedBy: "doctor") bills each doctor's own consultation
      // charge, so changing WHO performs it can change the price too, not
      // just the commission.
      if ("doctorId" in updates) {
        const doc = doctors.find((d) => d.id === updates.doctorId);
        const exp = experts.find((e) => e.id === updates.doctorId);
        const clinician = doc || exp;
        const at = appointmentTypes.find(
          (t) => t.id === item.appointmentTypeId,
        );

        if (at) {
          const resolved =
            appointmentBillingService.resolveItemFieldsFromAppointmentType(
              at,
              clinician
                ? {
                    kind: doc ? "doctor" : "expert",
                    consultationCharge: doc?.consultationCharge,
                    defaultCommission: clinician.defaultCommission,
                  }
                : null,
            );

          priceWarning = resolved.priceWarning;
          item.price = resolved.price;
          item.commission = resolved.commission;
        } else {
          item.commission = clinician?.defaultCommission || 0;
        }
        item.doctorName = clinician?.name || "";
      }

      // Recalculate discount and final amount
      const baseAmount = item.price * item.quantity;
      let discAmt = 0;
      const dVal = item.discountValue || 0;
      const dType = item.discountType || "percent";

      if (dType === "percent") {
        discAmt = (baseAmount * dVal) / 100;
      } else {
        discAmt = Math.min(dVal, baseAmount);
      }

      item.discountAmount = discAmt;
      item.amount = baseAmount - discAmt;

      items[index] = item;

      return { ...p, items };
    });

    if (priceWarning) {
      addToast({
        title: "Price may be wrong",
        description: `${priceWarning} Billed at the catalogue price instead.`,
        color: "warning",
        duration: 10000,
      });
    }
  };

  const handleCreateSubmit = async () => {
    // Re-entrancy guard: setSubmitting(true) below doesn't disable the
    // submit button until React's next render, so a fast double-click can
    // otherwise slip a second call through and create a duplicate invoice.
    if (submitting) return;
    if (!clinicId || !currentUser || !billingSettings) return;
    if (!formData.patientId || !formData.items.length) {
      addToast({ title: "Fill required fields", color: "warning" });

      return;
    }
    if (
      !formData.items.every(
        (i) =>
          i.appointmentTypeId && i.quantity > 0 && i.price > 0 && i.doctorId,
      )
    ) {
      addToast({ title: "Select doctor for all items", color: "warning" });

      return;
    }

    // Block (don't just warn) if this form's items re-bill the SAME
    // appointment type as an already-billed — or already-pending-at-the-
    // front-desk — visit today. Items on this form can be added manually
    // via "Add Item" with no awareness of appointments at all, so this is
    // the one place in this tab that can otherwise silently create a
    // second consultation invoice for a visit that was already billed OR
    // is still mid-flight in front office (front office accumulates a
    // visit's charges on the appointment itself and files ONE invoice at
    // checkout — during that window billingId is still null, so checking
    // only the invoice pointer missed exactly that case). Scoped to a
    // literal duplicate (same appointmentTypeId) so a legitimate second
    // invoice for something different (e.g. a same-day lab add-on) is
    // never blocked — see findDuplicateChargeVisit, the one shared guard
    // this tab and PatientBillingTab both need.
    if (formData.patientId && formData.patientId !== "walk-in") {
      try {
        const { appointmentService } = await import(
          "@/services/appointmentService"
        );
        const { findDuplicateChargeVisit } = await import(
          "@/services/core/visitChargeCore"
        );
        const todaysAppointments = (
          await appointmentService.getAppointmentsByPatient(formData.patientId)
        ).filter((a) => {
          const isToday =
            a.appointmentDate.toDateString() === new Date().toDateString();

          return isToday && (a as any).status !== "cancelled";
        });

        const duplicateAppt = findDuplicateChargeVisit(
          todaysAppointments,
          formData.items.map((item) => item.appointmentTypeId),
        );

        if (duplicateAppt) {
          const existingBillId = duplicateAppt.existingBillId;

          if (existingBillId) {
            const existingBilling =
              await appointmentBillingService.getBillingById(existingBillId);
            const existingInvoiceNumber =
              existingBilling?.invoiceNumber || existingBillId;

            addToast({
              title: "Duplicate invoice blocked",
              description: `${formData.patientName} already has invoice ${existingInvoiceNumber} covering this same visit today. Edit that invoice instead of creating a new one.`,
              color: "danger",
            });
          } else {
            addToast({
              title: "Duplicate invoice blocked",
              description: `${formData.patientName} has an in-progress visit at the front desk that already includes this charge. Complete it from the Billing Counter instead of raising a separate invoice.`,
              color: "danger",
            });
          }

          return;
        }
      } catch (checkError) {
        // Best-effort check only — never block invoice creation because
        // this lookup itself failed.
        console.error(
          "Error checking for existing today's invoice:",
          checkError,
        );
      }
    }

    try {
      setSubmitting(true);

      // Derive root doctor fields from the first item
      const firstItem = formData.items[0];
      const rootDoctorId = firstItem.doctorId || "";
      const rootDoctorName = firstItem.doctorName || "";
      const rootDoctor = doctors.find((d) => d.id === rootDoctorId);
      const rootExpert = experts.find((e) => e.id === rootDoctorId);
      const rootClinician = rootDoctor || rootExpert;
      const rootDoctorType = (
        rootDoctor?.doctorType === "visiting" ? "visitor" : "regular"
      ) as "regular" | "visitor";
      // Sanitize items to remove undefined values for Firebase
      const cleanItems = formData.items.map((item) => {
        const cleaned: any = { ...item };

        Object.keys(cleaned).forEach((key) => {
          if (cleaned[key] === undefined) {
            delete cleaned[key];
          }
        });

        return cleaned;
      });

      // applyTax is a per-invoice UI control, not a field on AppointmentBilling.
      const { applyTax: _applyTax, ...formDataForSave } = formData;

      const data: Omit<AppointmentBilling, "id" | "createdAt" | "updatedAt"> = {
        invoiceNumber: "", // resolved by the Java backend; overwritten in createBilling
        clinicId,
        branchId: "",
        ...formDataForSave,
        // buyerPan is what print/Java-invoice logic actually reads;
        // patientPanVat (also set via ...formData above) is used elsewhere
        // for display — keep both populated from the same input so neither
        // silently stays blank.
        buyerPan: formData.patientPanVat || "",
        doctorId: rootDoctorId,
        doctorName: rootDoctorName,
        doctorType: rootDoctorType,
        items: cleanItems,
        invoiceDate: parseLocalDate(formData.invoiceDate),
        subtotal: calculations.subtotal,
        discountAmount: calculations.totalDiscount,
        itemDiscountAmount: calculations.itemDiscountAmount,
        mainDiscountAmount: calculations.mainDiscountAmount,
        taxPercentage: formData.applyTax
          ? billingSettings.defaultTaxPercentage
          : 0,
        taxAmount: calculations.taxAmount,
        taxableAmount: calculations.taxableAmount,
        exemptAmount: calculations.exemptAmount,
        totalAmount: calculations.totalAmount,
        status: "draft",
        paymentStatus: "unpaid",
        paidAmount: 0,
        balanceAmount: calculations.totalAmount,
        createdBy: currentUser.uid,
      };

      const { id } = await appointmentBillingService.createBilling(data);

      // Update patient's assigned clinician to ensure they appear in Expert/Doctor profiles
      if (formData.patientId && formData.patientId !== "walk-in") {
        try {
          const isExpertRoot = experts.some((e) => e.id === rootDoctorId);
          const isDoctorRoot = doctors.some((d) => d.id === rootDoctorId);

          if (isExpertRoot) {
            await patientService.updatePatient(formData.patientId, {
              assignedExpertId: rootDoctorId,
            });
          } else if (isDoctorRoot) {
            await patientService.updatePatient(formData.patientId, {
              doctorId: rootDoctorId,
            });
          }
        } catch (err) {
          console.error("Failed to update patient clinician assignment:", err);
        }

        // Backfill PAN onto the patient record if they typed one in here and
        // the patient record itself is still missing it — never overwrites
        // an existing value, so future invoices don't need it retyped.
        const existingPatient = patients.find(
          (pt) => pt.id === formData.patientId,
        );

        if (
          existingPatient &&
          !existingPatient.patientPanVat &&
          formData.patientPanVat?.trim()
        ) {
          try {
            await patientService.updatePatient(formData.patientId, {
              patientPanVat: formData.patientPanVat.trim(),
            });
          } catch (err) {
            console.error("Failed to backfill patient PAN:", err);
          }
        }
      }

      // Link the invoice to the appointments
      try {
        const { appointmentService } = await import(
          "@/services/appointmentService"
        );

        for (const item of formData.items as any[]) {
          if (item.appointmentId) {
            await appointmentService.updateAppointment(item.appointmentId, {
              billingId: id,
              billingStatus: "unpaid",
              status: "completed", // Automatically mark as completed since it has been billed
            });
          }
        }
      } catch (err) {
        console.error("Failed to link appointment to invoice:", err);
      }

      addToast({ title: "Invoice created", color: "success" });
      setFormData({
        ...emptyForm,
        discountType: billingSettings.defaultDiscountType,
        discountValue: billingSettings.defaultDiscountValue,
      });
      setPatientDue(0);
      setOtherModulesDue(0);
      const up = await appointmentBillingService.getBillingByClinic(
        clinicId,
      );

      if (up) setBillings(up);
      setActiveTab("manage");
    } catch (e: any) {
      addToast({
        title: "Failed to create invoice",
        description: e?.message,
        color: "danger",
      });
    } finally {
      setSubmitting(false);
    }
  };

  // ── Manage Invoices Logic ──────────────────────────────────────────────────
  const fmtCur = (n: number | undefined | null) =>
    `NPR ${(n ?? 0).toLocaleString()}`;
  const fmtDate = (d: string | Date) =>
    parseLocalDate(d).toLocaleDateString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });

  const searchedBillings = searchQuery.trim()
    ? billings.filter((b) => {
        const patientName =
          b.patientName === "Unknown Patient" || !b.patientName
            ? patients.find((p) => p.id === b.patientId)?.name ||
              b.patientName ||
              "Unknown Patient"
            : b.patientName;

        return (
          patientName?.toLowerCase().includes(searchQuery.toLowerCase()) ||
          b.invoiceNumber.toLowerCase().includes(searchQuery.toLowerCase())
        );
      })
    : billings;

  const dateFilteredBillings = searchedBillings
    .filter((b) =>
      filterDate
        ? isOnExactDate(b.invoiceDate, filterDate)
        : isWithinDateRange(b.invoiceDate, dateRangeFilter),
    )
    // The Daily Report's Clinical Revenue card used to land here on the same
    // bare ?date= link as Total Revenue, so "clinical" showed every invoice
    // of the day — lab-only and pharmacy-only ones included — and read as
    // the identical list. One counter invoice can carry all three kinds, so
    // the honest filter is "contains a line of this kind", matching how the
    // card's own figure is built (splitRevenueByLineKind over the same
    // invoices).
    .filter((b) => {
      if (!filterKind) return true;

      return (b.items || []).some((item: any) => {
        if (filterKind === "pathology") return item.lineKind === "lab";
        if (filterKind === "pharmacy") return item.lineKind === "medicine";

        return item.lineKind !== "lab" && item.lineKind !== "medicine";
      });
    });

  // The preset buttons must be able to escape an exact-date deep link
  // (e.g. from the Daily Report's Total/Clinical Revenue cards), or they'd
  // silently do nothing once ?date= is present — it would keep outranking
  // whatever preset they set, with no visible reason why clicking them
  // had no effect.
  //
  // One setSearchParams call, not two: react-router's setter reads the
  // CURRENT render's searchParams closure on every call, not whatever an
  // earlier call in the same tick just computed — calling it once to
  // delete `date` and again (via setDateRangeFilter's own useUrlState
  // setter) to set `range` meant the second call silently overwrote the
  // first's deletion with a copy of the ORIGINAL params that still had
  // `date` in it, so clicking a preset appeared to do nothing. Doing both
  // edits inside one updater avoids the race.
  const selectDateRange = (key: DateRangeFilter) => {
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);

        params.delete("date");
        if (key === "all") params.delete("range");
        else params.set("range", key);

        return params;
      },
      { replace: true },
    );
  };

  const filteredBillings = sortField
    ? [...dateFilteredBillings].sort((a, b) => {
        const diff =
          sortField === "date"
            ? new Date(a.invoiceDate).getTime() -
              new Date(b.invoiceDate).getTime()
            : a.totalAmount - b.totalAmount;

        return sortDir === "asc" ? diff : -diff;
      })
    : dateFilteredBillings;

  const toggleSort = (field: "date" | "amount") => {
    if (sortField === field) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortDir("desc");
    }
  };

  const totalPages = Math.ceil(filteredBillings.length / itemsPerPage) || 1;
  const currentBillings = filteredBillings.slice(
    (currentPage - 1) * itemsPerPage,
    currentPage * itemsPerPage,
  );

  const [finalizingId, setFinalizingId] = useState<string | null>(null);

  const handleFinalize = async (billing: AppointmentBilling) => {
    if (!currentUser) return;
    try {
      setFinalizingId(billing.id);
      await appointmentBillingService.finalizeInvoice(
        billing.id,
        currentUser.uid,
      );
      addToast({ title: "Invoice finalized", color: "success" });
      setBillings((prev) =>
        prev.map((b) =>
          b.id === billing.id ? { ...b, status: "finalized" } : b,
        ),
      );
    } catch (e: any) {
      addToast({
        title: "Failed to finalize invoice",
        description: e?.message,
        color: "danger",
      });
    } finally {
      setFinalizingId(null);
    }
  };


  const handlePaymentSubmit = async () => {
    if (!selectedBillingForPayment || !clinicId) return;
    const amount = parseFloat(paymentForm.amount);

    if (isNaN(amount) || amount <= 0) {
      addToast({ title: "Invalid amount", color: "warning" });

      return;
    }
    if (amount > selectedBillingForPayment.balanceAmount) {
      addToast({ title: "Exceeds balance", color: "warning" });

      return;
    }

    const methodInfo = availableMethods.find(
      (m) => m.key === paymentForm.method,
    );

    if (methodInfo?.requiresReference && !paymentForm.reference.trim()) {
      addToast({ title: "Reference required", color: "warning" });

      return;
    }

    try {
      setPaymentProcessing(true);
      await appointmentBillingService.recordPayment(
        selectedBillingForPayment.id,
        amount,
        paymentForm.method,
        paymentForm.reference || undefined,
        paymentForm.notes || undefined,
        0,
        { idempotencyKey: paymentKey.next() },
      );
      paymentKey.reset();

      // Commission generation has been safely migrated to the `recordPayment` flow in appointmentBillingService.ts

      setLastPaymentMethod(paymentForm.method);
      addToast({ title: "Payment recorded", color: "success" });
      const up = await appointmentBillingService.getBillingByClinic(
        clinicId,
      );

      if (up) setBillings(up);
      setShowPaymentModal(false);
      setSelectedBillingForPayment(null);
      setPaymentForm({
        amount: "",
        method: getLastPaymentMethod("cash"),
        reference: "",
        notes: "",
      });
      if (showInvoiceModal) setShowInvoiceModal(false); // Close view modal if open
    } catch (e: any) {
      addToast({
        title: "Payment failed",
        description: e?.message,
        color: "danger",
      });
    } finally {
      setPaymentProcessing(false);
    }
  };

  // ── Settings Logic ─────────────────────────────────────────────────────────
  const handleAddPaymentMethod = async () => {
    if (!clinicId || !currentUser) return;
    if (!paymentMethodForm.name.trim() || !paymentMethodForm.key.trim()) return;
    if (
      billingSettings?.paymentMethods?.some(
        (m) => m.key.toLowerCase() === paymentMethodForm.key.toLowerCase(),
      )
    ) {
      addToast({ title: "Duplicate key", color: "warning" });

      return;
    }
    try {
      setIsAddingPaymentMethod(true);
      await appointmentBillingService.addPaymentMethod(
        clinicId,
        {
          name: paymentMethodForm.name.trim(),
          key: paymentMethodForm.key.toLowerCase().replace(/\s+/g, "_"),
          description: paymentMethodForm.description.trim(),
          requiresReference: paymentMethodForm.requiresReference,
          icon: paymentMethodForm.icon,
          isEnabled: true,
          isCustom: true,
        },
        currentUser.uid,
      );
      addToast({ title: "Method added", color: "success" });
      setPaymentMethodForm({
        name: "",
        key: "",
        description: "",
        requiresReference: false,
        icon: "💳",
      });
      const s = await appointmentBillingService.getBillingSettings(clinicId);

      if (s) setBillingSettings(s);
    } catch (e: any) {
      addToast({
        title: "Failed to add method",
        description: e?.message,
        color: "danger",
      });
    } finally {
      setIsAddingPaymentMethod(false);
    }
  };

  // The method pre-selected wherever money is taken (check-in, settle).
  const handleSetDefaultMethod = async (key: string) => {
    if (!clinicId || !currentUser) return;
    try {
      await appointmentBillingService.updateBillingSettings(
        clinicId,
        { defaultPaymentMethod: key },
        currentUser.uid,
      );
      const s = await appointmentBillingService.getBillingSettings(clinicId);

      if (s) setBillingSettings(s);
    } catch (e: any) {
      addToast({
        title: "Update failed",
        description: e?.message,
        color: "danger",
      });
    }
  };

  const handleToggleMethod = async (id: string, current: boolean) => {
    if (!clinicId || !currentUser) return;
    try {
      await appointmentBillingService.updatePaymentMethod(
        clinicId,
        id,
        { isEnabled: !current },
        currentUser.uid,
      );
      const s = await appointmentBillingService.getBillingSettings(clinicId);

      if (s) setBillingSettings(s);
    } catch (e: any) {
      addToast({
        title: "Update failed",
        description: e?.message,
        color: "danger",
      });
    }
  };

  const [categoryForm, setCategoryForm] = useState({
    name: "",
    description: "",
  });
  const [isAddingCategory, setIsAddingCategory] = useState(false);

  const handleAddCategory = async () => {
    if (!clinicId || !currentUser || !categoryForm.name.trim()) return;
    try {
      setIsAddingCategory(true);
      await treatmentCategoryService.createCategory({
        name: categoryForm.name.trim(),
        description: categoryForm.description.trim(),
        clinicId,
        isActive: true,
        createdBy: currentUser.uid,
      });
      addToast({ title: "Category added", color: "success" });
      setCategoryForm({ name: "", description: "" });
      const cats =
        await treatmentCategoryService.getCategoriesByClinic(clinicId);

      setTreatmentCategories(cats);
    } catch (e: any) {
      addToast({
        title: "Failed to add category",
        description: e?.message,
        color: "danger",
      });
    } finally {
      setIsAddingCategory(false);
    }
  };

  const handleDeleteCategory = async (id: string) => {
    if (!clinicId) return;
    try {
      await treatmentCategoryService.deleteCategory(id);
      addToast({ title: "Category deleted", color: "success" });
      setTreatmentCategories((prev) => prev.filter((c) => c.id !== id));
    } catch (e: any) {
      addToast({
        title: "Delete failed",
        description: e?.message,
        color: "danger",
      });
    }
  };

  const handleDeleteMethod = async (id: string) => {
    if (!clinicId || !currentUser) return;
    try {
      await appointmentBillingService.deletePaymentMethod(
        clinicId,
        id,
        currentUser.uid,
      );
      const s = await appointmentBillingService.getBillingSettings(clinicId);

      if (s) setBillingSettings(s);
    } catch (e: any) {
      addToast({
        title: "Delete failed",
        description: e?.message,
        color: "danger",
      });
    }
  };

  const availableMethods =
    billingSettings?.paymentMethods?.filter((method) => method.isEnabled) || [];

  // ── Rendering ──────────────────────────────────────────────────────────────
  if (loading)
    return (
      <div className="p-8 text-center text-text-muted">Loading billing…</div>
    );

  return (
    <div className="flex flex-col gap-5 px-4 pb-12">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className={`${title({ size: "lg" })} text-primary`}>
            Appointment Billing
          </h1>
          <p className="text-[13.5px] text-text-muted mt-1">
            Create and manage appointment invoices
          </p>
        </div>
      </div>

      <div className="bg-surface border border-border-base rounded overflow-hidden">
        {/* Tab Strip */}
        <div className="flex border-b border-border-base bg-surface-2/50">
          {[
            {
              id: "manage",
              label: "Manage Invoices",
              icon: <IoStatsChartOutline className="w-4 h-4" />,
            },
            {
              id: "settings",
              label: "Settings",
              icon: <IoSettings className="w-4 h-4" />,
            },
            // NOT gated on isClinicAdmin: checked against live production
            // data before adding that gate — the custom RBAC role
            // "Accountant" (a second, separate permission system this
            // page's own isClinicAdmin check has no visibility into) is
            // explicitly granted this page for exactly this purpose
            // ("Billing oversight"), and does not carry users.role ==
            // "clinic-admin". Gating on it would have broken that real,
            // assigned role's actual job.
          ].map((t) => (
            <button
              key={t.id}
              className={`flex items-center gap-2 px-5 py-3.5 text-[13px] font-medium border-b-2 transition-colors
                ${activeTab === t.id ? "border-primary text-primary bg-surface" : "border-transparent text-text-muted hover:text-primary hover:bg-surface-2"}`}
              type="button"
              onClick={() => setActiveTab(t.id)}
            >
              {t.icon} {t.label}
            </button>
          ))}
          <div className="ml-auto flex items-center pr-3">
            {/* Invoices are raised at the Billing Counter, which bills a whole
                visit — consultation, lab tests and medicines — on one invoice
                with one IRD number. This screen keeps the list, payments,
                credit notes and settings. */}
            <Button
              color="primary"
              size="sm"
              onClick={() => navigate("/dashboard/billing-counter")}
            >
              <span className="flex items-center gap-1.5">
                <IoAddOutline className="w-4 h-4" /> New Invoice
              </span>
            </Button>
          </div>
        </div>

        {/* Create Tab — unreachable from the strip above; kept only so an
            existing deep link to ?tab=create still renders rather than 404s. */}
        {activeTab === "create" && (
          <div className="p-5 flex flex-col gap-6">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              <SearchSelect
                required
                items={patients.map((p) => ({
                  id: p.id,
                  primary: p.name,
                  secondary: p.regNumber,
                }))}
                label="Patient"
                quickAddLabel="Quick add new patient"
                value={formData.patientId}
                onChange={(id) => handlePatientChange(id)}
                onQuickAdd={() => setShowQuickAddPatient(true)}
              />

              <FlatInput
                required
                label="Invoice Date"
                type="date"
                value={formData.invoiceDate}
                onChange={(v) => setFormData((p) => ({ ...p, invoiceDate: v }))}
              />

              <FlatInput
                label="Customer PAN (optional)"
                placeholder="e.g. 601234567"
                value={formData.patientPanVat || ""}
                onChange={(v) =>
                  setFormData((p) => ({ ...p, patientPanVat: v }))
                }
              />
            </div>
            <div className="border-t border-border-base" />

            <div>
              <div className="flex justify-between items-center mb-3">
                <h3 className="text-[14px] font-semibold text-primary">
                  Invoice Items
                </h3>
                <Button
                  color="primary"
                  size="sm"
                  startContent={<IoAddOutline />}
                  onClick={addInvoiceItem}
                >
                  Add Item
                </Button>
              </div>

              {formData.items.length === 0 ? (
                <div className="py-10 text-center border dashed border-border-base rounded-lg bg-surface-2/30">
                  <IoReceiptOutline className="mx-auto w-10 h-10 text-text-muted/30 mb-2" />
                  <p className="text-[13px] text-text-muted mb-4">
                    No invoice items added
                  </p>
                  <Button
                    color="primary"
                    size="sm"
                    startContent={<IoAddOutline />}
                    onClick={addInvoiceItem}
                  >
                    Add First Item
                  </Button>
                </div>
              ) : (
                <div className="space-y-2">
                  {formData.items.map((item, i) => {
                    // An item with no explicit isTaxable is NOT taxable —
                    // calculateInvoiceTotals/createBilling treat it exactly
                    // this way (isTaxable === true required; no longer
                    // falls back to the invoice-level Apply Tax toggle,
                    // which used to silently tax any category that had
                    // never been re-saved since the per-category Taxable
                    // setting was introduced). The checkbox mirrors that
                    // directly — no separate "effective" fallback needed.
                    const effectiveIsTaxable = item.isTaxable === true;

                    return (
                    <div
                      key={item.id}
                      className="grid grid-cols-1 md:grid-cols-[repeat(13,minmax(0,1fr))] gap-3 p-3 border border-border-base rounded-lg items-end bg-surface-2/40 shadow-none"
                    >
                      <div className="md:col-span-3">
                        <SearchSelect
                          items={appointmentTypes.map((t) => ({
                            id: t.id,
                            primary: t.name,
                            secondary: fmtCur(t.price),
                          }))}
                          label="Appointment Type"
                          value={item.appointmentTypeId}
                          onChange={(id) =>
                            updateInvoiceItem(i, { appointmentTypeId: id })
                          }
                        />
                      </div>
                      <div className="md:col-span-2">
                        <SearchSelect
                          items={[
                            ...doctors
                              .filter((_d: any) => _d.isActive !== false)
                              .map((d) => ({
                                id: d.id,
                                primary: d.name,
                                secondary: `Doctor ${d.speciality ? `• ${d.speciality}` : ""}`,
                              })),
                            ...experts
                              .filter((_e: any) => _e.isActive !== false)
                              .map((e) => ({
                                id: e.id,
                                primary: e.name,
                                secondary: `Expert ${e.specialty || e.speciality ? `• ${e.specialty || e.speciality}` : ""}`,
                              })),
                          ]}
                          label="Clinician"
                          placeholder="Select Doctor or Expert"
                          value={item.doctorId || ""}
                          onChange={(id) => {
                            const d = doctors.find((doc) => doc.id === id);
                            const e = experts.find((exp) => exp.id === id);
                            const clinician = d || e;

                            updateInvoiceItem(i, {
                              doctorId: id,
                              doctorName: clinician?.name || "",
                              commission:
                                clinician?.defaultCommission ??
                                billingSettings?.defaultCommission ??
                                0,
                            });
                          }}
                        />
                      </div>
                      <div className="md:col-span-1">
                        <FlatInput
                          label="Price (NPR)"
                          min="0"
                          step="0.01"
                          type="number"
                          value={item.price.toString()}
                          onChange={(v) =>
                            updateInvoiceItem(i, { price: parseFloat(v) || 0 })
                          }
                        />
                      </div>
                      <div className="md:col-span-1">
                        <FlatInput
                          label="Qty"
                          min="1"
                          type="number"
                          value={item.quantity.toString()}
                          onChange={(v) =>
                            updateInvoiceItem(i, { quantity: parseInt(v) || 1 })
                          }
                        />
                      </div>
                      <div className="md:col-span-1">
                        <div className="flex flex-col gap-1">
                          <label className="text-[12px] font-medium text-text-muted">
                            Disc. Type
                          </label>
                          <select
                            className="h-9 px-1 text-[11.5px] border border-border-base rounded bg-surface shadow-none"
                            value={item.discountType || "percent"}
                            onChange={(e) =>
                              updateInvoiceItem(i, {
                                discountType: e.target.value as any,
                              })
                            }
                          >
                            <option value="percent">%</option>
                            <option value="flat">Flat</option>
                          </select>
                        </div>
                      </div>
                      <div className="md:col-span-1">
                        <FlatInput
                          label="Disc. Val"
                          type="number"
                          value={(item.discountValue || 0).toString()}
                          onChange={(v) =>
                            updateInvoiceItem(i, {
                              discountValue: parseFloat(v) || 0,
                            })
                          }
                        />
                      </div>
                      <div className="md:col-span-1">
                        <FlatInput
                          label="Inc."
                          suffixText="%"
                          type="number"
                          value={item.commission.toString()}
                          onChange={(v) =>
                            updateInvoiceItem(i, {
                              commission: parseFloat(v) || 0,
                            })
                          }
                        />
                      </div>
                      <div className="md:col-span-1">
                        <div className="flex flex-col gap-1">
                          <label className="text-[12px] font-medium text-text-muted flex items-center gap-1">
                            <input
                              checked={effectiveIsTaxable}
                              className="h-3.5 w-3.5"
                              disabled={!formData.applyTax}
                              type="checkbox"
                              onChange={(e) =>
                                updateInvoiceItem(i, {
                                  isTaxable: e.target.checked,
                                  // Default to the clinic's rate the moment
                                  // staff manually flip this item taxable —
                                  // a category-sourced item already carries
                                  // its own rate from updateInvoiceItem's
                                  // appointmentTypeId branch above.
                                  taxRate: e.target.checked
                                    ? (item.taxRate ??
                                      billingSettings?.defaultTaxPercentage ??
                                      13)
                                    : item.taxRate,
                                })
                              }
                            />
                            Taxable
                          </label>
                          <FlatInput
                            disabled={!formData.applyTax || !effectiveIsTaxable}
                            label=""
                            max="100"
                            min="0"
                            type="number"
                            value={(
                              item.taxRate ??
                              billingSettings?.defaultTaxPercentage ??
                              13
                            ).toString()}
                            onChange={(v) => {
                              const n = parseFloat(v);

                              updateInvoiceItem(i, {
                                taxRate: Math.min(
                                  100,
                                  Math.max(0, isNaN(n) ? 0 : n),
                                ),
                              });
                            }}
                          />
                        </div>
                      </div>
                      <div className="md:col-span-2 flex items-end gap-2">
                        <div className="flex-1">
                          <FlatInput
                            disabled
                            label="Final Amount"
                            value={fmtCur(item.amount)}
                          />
                        </div>
                        <button
                          className="w-10 h-10 flex items-center justify-center text-red-500 border border-red-500/20 rounded hover:bg-red-500/5 shrink-0 transition-colors"
                          type="button"
                          onClick={() => removeInvoiceItem(i)}
                        >
                          <IoTrashOutline />
                        </button>
                      </div>
                    </div>
                    );
                  })}
                </div>
              )}
            </div>

            {formData.items.length > 0 && (
              <>
                <div className="border-t border-border-base" />
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="space-y-3">
                    <h4 className="text-[13px] font-semibold text-text-main">
                      Discount & Tax
                    </h4>
                    <div className="grid grid-cols-2 gap-4">
                      <div className="flex flex-col gap-1">
                        <label className="text-[12px] font-medium text-text-muted">
                          Discount Type
                        </label>
                        <select
                          className="h-9 px-2 text-[12.5px] border border-border-base rounded bg-surface text-text-main"
                          value={formData.discountType}
                          onChange={(e) =>
                            setFormData((p) => ({
                              ...p,
                              discountType: e.target.value as any,
                            }))
                          }
                        >
                          <option value="flat">Flat Amount</option>
                          <option value="percent">Percentage</option>
                        </select>
                      </div>
                      <FlatInput
                        label="Discount Value"
                        suffixText={
                          formData.discountType === "percent" ? "%" : "NPR"
                        }
                        type="number"
                        value={formData.discountValue.toString()}
                        onChange={(v) =>
                          setFormData((p) => ({
                            ...p,
                            discountValue: parseFloat(v) || 0,
                          }))
                        }
                      />
                    </div>
                    <FlatInput
                      label="Notes"
                      placeholder="Optional notes"
                      value={formData.notes}
                      onChange={(v) => setFormData((p) => ({ ...p, notes: v }))}
                    />
                  </div>
                  <div className="bg-surface-2 border border-border-base rounded p-4 text-[13px] space-y-2 text-text-muted">
                    <h4 className="font-semibold text-primary mb-2">Summary</h4>
                    <div className="flex justify-between">
                      <span>Subtotal:</span>
                      <span>{fmtCur(calculations.subtotal)}</span>
                    </div>
                    {patientDue > 0 && (
                      <div className="flex justify-between text-saffron-600 font-medium">
                        <span>Previous Due:</span>
                        <span>{fmtCur(patientDue)}</span>
                      </div>
                    )}
                    {otherModulesDue > 0 && (
                      <div className="flex justify-between text-[11.5px] text-saffron-600/80 italic">
                        <span>+ Due in Pathology/Pharmacy:</span>
                        <span>{fmtCur(otherModulesDue)}</span>
                      </div>
                    )}
                    {calculations.itemDiscountAmount > 0 && (
                      <div className="flex justify-between text-xs">
                        <span className="text-text-muted/60 italic ml-2">
                          Item-level Discounts:
                        </span>
                        <span className="text-red-400">
                          - {fmtCur(calculations.itemDiscountAmount)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span>Invoice Discount:</span>
                      <span className="text-red-500">
                        - {fmtCur(calculations.mainDiscountAmount)}
                      </span>
                    </div>
                    <div className="flex justify-between border-t border-border-base mt-1 pt-1 font-semibold">
                      <span>Total Discount:</span>
                      <span className="text-red-500">
                        - {fmtCur(calculations.totalDiscount)}
                      </span>
                    </div>
                    <label className="flex items-center justify-between gap-2 cursor-pointer pt-1">
                      <span className="flex items-center gap-1.5">
                        <input
                          checked={formData.applyTax}
                          className="w-3.5 h-3.5 text-primary rounded border-border-base focus:ring-primary"
                          type="checkbox"
                          onChange={(e) =>
                            setFormData((p) => ({
                              ...p,
                              applyTax: e.target.checked,
                            }))
                          }
                        />
                        Apply {billingSettings.taxLabel || "VAT"} (
                        {billingSettings.defaultTaxPercentage}%)
                      </span>
                      {formData.applyTax && (
                        <span>{fmtCur(calculations.taxAmount)}</span>
                      )}
                    </label>
                    <div className="border-t border-border-base pt-2 flex justify-between font-bold text-text-main text-[14px]">
                      <span>Total:</span>
                      <span>{fmtCur(calculations.totalAmount)}</span>
                    </div>
                  </div>
                </div>
                <div className="flex justify-end gap-3 mt-4">
                  <Button
                    color="default"
                    variant="bordered"
                    onClick={() => {
                      setFormData({ ...emptyForm });
                      setPatientDue(0);
                      setOtherModulesDue(0);
                    }}
                  >
                    Reset
                  </Button>
                  <Button
                    color="primary"
                    isLoading={submitting}
                    onClick={handleCreateSubmit}
                  >
                    Create Invoice
                  </Button>
                </div>
              </>
            )}
          </div>
        )}

        {/* Manage Tab */}
        {activeTab === "manage" && (
          <div className="p-5 flex flex-col gap-4">
            {billings.length > 0 && (
              <div className="flex flex-wrap items-center gap-3">
                <div className="w-64">
                  <div className="flex items-center h-9 border border-border-base rounded bg-surface focus-within:border-primary">
                    <IoSearchOutline className="ml-2.5 w-4 h-4 text-text-muted/50" />
                    <input
                      className="flex-1 px-2 text-[12.5px] bg-transparent focus:outline-none placeholder:text-text-muted/40 text-text-main"
                      placeholder="Search invoices…"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                    />
                  </div>
                </div>
                <div className="flex items-center gap-1 border border-border-base rounded p-0.5 bg-surface">
                  {DATE_RANGE_OPTIONS.map((opt) => (
                    <button
                      key={opt.key}
                      className={`px-2.5 py-1 text-[11.5px] rounded transition-colors ${
                        !filterDate && dateRangeFilter === opt.key
                          ? "bg-primary text-white font-medium"
                          : "text-text-muted hover:bg-surface-2"
                      }`}
                      type="button"
                      onClick={() => {
                        selectDateRange(opt.key);
                        setCurrentPage(1);
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                {filterDate && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary/10 border border-primary/20 text-primary text-[12px] font-medium">
                    Date: {formatLocalDate(parseLocalDate(filterDate))}
                    <button
                      className="hover:text-primary/70"
                      type="button"
                      onClick={() => {
                        selectDateRange("all");
                        setCurrentPage(1);
                      }}
                    >
                      <IoCloseOutline className="w-3.5 h-3.5" />
                    </button>
                  </span>
                )}
              </div>
            )}

            {filteredBillings.length === 0 ? (
              <div className="text-center py-12">
                <IoReceiptOutline className="mx-auto w-12 h-12 text-text-muted/30 mb-3" />
                <p className="text-[14px] font-medium text-text-main">
                  No invoices found
                </p>
                {searchQuery ? (
                  <Button
                    className="mt-3"
                    color="default"
                    size="sm"
                    variant="bordered"
                    onClick={() => setSearchQuery("")}
                  >
                    Clear Search
                  </Button>
                ) : (
                  <Button
                    className="mt-3"
                    color="primary"
                    size="sm"
                    startContent={<IoAddOutline />}
                    onClick={() => setActiveTab("create")}
                  >
                    Create Invoice
                  </Button>
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <div className="overflow-x-auto border border-border-base rounded">
                  <table className="w-full text-left border-collapse whitespace-nowrap">
                    <thead>
                      <tr className="bg-surface-2 border-b border-border-base">
                        {[
                          "INVOICE #",
                          "PATIENT",
                          "DOCTOR",
                          "DATE",
                          "AMOUNT",
                          "STATUS",
                          "PAYMENT",
                          "IRD STATUS",
                          "ACTIONS",
                        ].map((h) => {
                          const sortKey =
                            h === "DATE"
                              ? ("date" as const)
                              : h === "AMOUNT"
                                ? ("amount" as const)
                                : null;

                          return (
                            <th
                              key={h}
                              className={`px-3 py-2 text-[10.5px] font-semibold text-primary uppercase tracking-wider ${
                                sortKey ? "cursor-pointer select-none" : ""
                              }`}
                              onClick={
                                sortKey ? () => toggleSort(sortKey) : undefined
                              }
                            >
                              <span className="inline-flex items-center gap-1">
                                {h}
                                {sortKey && sortField === sortKey && (
                                  <span className="text-[9px]">
                                    {sortDir === "asc" ? "▲" : "▼"}
                                  </span>
                                )}
                              </span>
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-base bg-transparent">
                      {currentBillings.map((b) => (
                        <tr
                          key={b.id}
                          className="hover:bg-surface-2 transition-colors"
                        >
                          <td className="px-3 py-2.5 text-[12.5px] font-mono text-text-main">
                            {b.invoiceNumber}
                          </td>
                          <td className="px-3 py-2.5 text-[12.5px] text-text-main">
                            {b.patientName === "Unknown Patient" ||
                            !b.patientName
                              ? patients.find((p) => p.id === b.patientId)
                                  ?.name ||
                                b.patientName ||
                                "Unknown Patient"
                              : b.patientName}
                          </td>
                          <td className="px-3 py-2.5 text-[12.5px]">
                            <p className="text-text-main">
                              {(() => {
                                // 1. Try to find a valid doctor/expert name using doctorId
                                const docId =
                                  b.doctorId && b.doctorId !== "unassigned"
                                    ? b.doctorId
                                    : b.items?.find(
                                        (i) =>
                                          i.doctorId &&
                                          i.doctorId !== "unassigned",
                                      )?.doctorId;

                                if (docId) {
                                  const foundDoc = doctors.find(
                                    (d) => d.id === docId,
                                  );

                                  if (
                                    foundDoc &&
                                    foundDoc.name !== "Unknown Doctor" &&
                                    foundDoc.name !== "Expert Cabin"
                                  )
                                    return foundDoc.name;
                                  const foundExp = experts.find(
                                    (e) => e.id === docId,
                                  );

                                  if (
                                    foundExp &&
                                    foundExp.name !== "Unknown Doctor" &&
                                    foundExp.name !== "Expert Cabin"
                                  )
                                    return foundExp.name;
                                }

                                // 2. If the stored b.doctorName is valid (not "Unknown Doctor" and not "Expert Cabin"), use it
                                if (
                                  b.doctorName &&
                                  b.doctorName !== "Unknown Doctor" &&
                                  b.doctorName !== "Expert Cabin"
                                ) {
                                  return b.doctorName;
                                }

                                // 3. Try to find in items
                                const itemName = b.items?.find(
                                  (i) =>
                                    i.doctorName &&
                                    i.doctorName !== "Unknown Doctor" &&
                                    i.doctorName !== "Expert Cabin",
                                )?.doctorName;

                                if (itemName) return itemName;

                                // 4. Default fallback
                                return b.doctorName === "Unknown Doctor" ||
                                  !b.doctorName
                                  ? "Expert Cabin"
                                  : b.doctorName;
                              })()}
                            </p>
                            {(() => {
                              const otherDoctors = Array.from(
                                new Set(
                                  b.items
                                    ? b.items
                                        .filter(
                                          (i) =>
                                            i.doctorId &&
                                            i.doctorId !== b.doctorId,
                                        )
                                        .map((i) => i.doctorName)
                                    : [],
                                ),
                              );

                              if (otherDoctors.length > 0) {
                                return (
                                  <button
                                    className="text-[10px] text-teal-600 font-medium bg-teal-50 px-1 rounded hover:bg-teal-100 hover:underline transition-colors cursor-pointer"
                                    title={`Also on this invoice: ${otherDoctors.join(", ")}`}
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      navigate(
                                        `/dashboard/appointments-billing/${b.id}`,
                                      );
                                    }}
                                  >
                                    + {otherDoctors.length} more clinician
                                    {otherDoctors.length > 1 ? "s" : ""}
                                  </button>
                                );
                              }

                              return (
                                <span className="text-[10px] text-text-muted/60">
                                  {b.doctorType}
                                </span>
                              );
                            })()}
                          </td>
                          <td className="px-3 py-2.5 text-[12.5px] text-text-muted">
                            {fmtDate(b.invoiceDate)}
                          </td>
                          <td className="px-3 py-2.5 text-[12.5px] font-semibold text-text-main">
                            {fmtCur(b.totalAmount)}
                          </td>
                          <td className="px-3 py-2.5">
                            <StatusBadge status={b.status} />
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex flex-col gap-1 items-start">
                              <StatusBadge
                                status={b.paymentStatus}
                                type="payment"
                              />
                              {b.paymentStatus !== "paid" && (
                                <span className="text-[10.5px] text-text-muted">
                                  Bal: {fmtCur(b.balanceAmount)}
                                </span>
                              )}
                              {b.paymentStatus !== "paid" &&
                                b.status !== "cancelled" && (
                                  <AgingTag date={b.invoiceDate} />
                                )}
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <IrdSyncBadge
                              attempted={Boolean(
                                b.irdSynced || b.cbmsResponseCode,
                              )}
                              invoiceType="appointment"
                              needsManualReview={b.irdNeedsManualReview}
                              recordId={b.id}
                              responseCode={b.cbmsResponseCode}
                              synced={Boolean(b.irdSynced)}
                              onSynced={loadData}
                            />
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex items-center gap-1">
                              <button
                                className="p-2 text-text-muted hover:text-primary hover:bg-primary/10 rounded"
                                title="View"
                                type="button"
                                onClick={() =>
                                  navigate(
                                    `/dashboard/appointments-billing/${b.id}`,
                                  )
                                }
                              >
                                <IoEyeOutline />
                              </button>
                              <Dropdown>
                                <DropdownTrigger>
                                  <button
                                    className="p-2 text-text-muted hover:text-primary hover:bg-primary/10 rounded"
                                    title="More actions"
                                    type="button"
                                  >
                                    <IoEllipsisVerticalOutline />
                                  </button>
                                </DropdownTrigger>
                                <DropdownMenu aria-label="Invoice actions">
                                  <DropdownSection showDivider title="Print">
                                    <DropdownItem
                                      startContent={<IoPrintOutline />}
                                      onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        window.open(
                                          `/dashboard/appointments-billing/${b.id}?print=true&format=A4`,
                                          "_blank",
                                        );
                                      }}
                                    >
                                      A4 Full Page
                                    </DropdownItem>
                                    <DropdownItem
                                      startContent={<IoPrintOutline />}
                                      onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        window.open(
                                          `/dashboard/appointments-billing/${b.id}?print=true&format=A4_HALF`,
                                          "_blank",
                                        );
                                      }}
                                    >
                                      A4 Half Page
                                    </DropdownItem>
                                    <DropdownItem
                                      startContent={<IoPrintOutline />}
                                      onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        window.open(
                                          `/dashboard/appointments-billing/${b.id}?print=true&format=THERMAL_80MM`,
                                          "_blank",
                                        );
                                      }}
                                    >
                                      Thermal (80mm)
                                    </DropdownItem>
                                    <DropdownItem
                                      startContent={<IoPrintOutline />}
                                      onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        window.open(
                                          `/dashboard/appointments-billing/${b.id}?print=true&format=THERMAL_58MM`,
                                          "_blank",
                                        );
                                      }}
                                    >
                                      Thermal (58mm)
                                    </DropdownItem>
                                    <DropdownItem
                                      startContent={<IoPrintOutline />}
                                      onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        window.open(
                                          `/dashboard/appointments-billing/${b.id}?print=true&format=THERMAL_4INCH`,
                                          "_blank",
                                        );
                                      }}
                                    >
                                      Label (4-inch)
                                    </DropdownItem>
                                  </DropdownSection>
                                  {b.status === "draft" ? (
                                    <DropdownItem
                                      isDisabled={finalizingId === b.id}
                                      startContent={<IoCheckmarkCircleOutline />}
                                      onPress={() => handleFinalize(b)}
                                    >
                                      Finalize
                                    </DropdownItem>
                                  ) : null}
                                  {!b.irdSynced &&
                                  b.status !== "finalized" &&
                                  b.status !== "cancelled" &&
                                  !b.isCreditNote ? (
                                    <DropdownItem
                                      startContent={<IoPencilOutline />}
                                      onPress={() =>
                                        navigate(
                                          `/dashboard/appointments-billing/${b.id}/edit`,
                                        )
                                      }
                                    >
                                      Edit
                                    </DropdownItem>
                                  ) : null}
                                  {b.paymentStatus !== "paid" &&
                                  b.status !== "cancelled" ? (
                                    <DropdownItem
                                      startContent={<IoCash />}
                                      onPress={() => {
                                        paymentKey.reset();
                                        setSelectedBillingForPayment(b);
                                        setPaymentForm((p) => ({
                                          ...p,
                                          amount: b.balanceAmount.toString(),
                                        }));
                                        setShowPaymentModal(true);
                                      }}
                                    >
                                      Record Payment
                                    </DropdownItem>
                                  ) : null}
                                </DropdownMenu>
                              </Dropdown>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Custom basic Pagination */}
                {totalPages > 1 && (
                  <div className="flex items-center justify-between text-[12.5px] text-text-muted mt-2">
                    <span>
                      Showing {(currentPage - 1) * itemsPerPage + 1} to{" "}
                      {Math.min(
                        currentPage * itemsPerPage,
                        filteredBillings.length,
                      )}{" "}
                      of {filteredBillings.length}
                    </span>
                    <div className="flex gap-1">
                      <button
                        className="px-2 py-1 border border-border-base rounded hover:bg-surface-2 disabled:opacity-50 text-text-main font-bold"
                        disabled={currentPage === 1}
                        type="button"
                        onClick={() => setCurrentPage(1)}
                      >
                        &laquo;
                      </button>
                      <button
                        className="px-2 py-1 border border-border-base rounded hover:bg-surface-2 disabled:opacity-50 text-text-main"
                        disabled={currentPage === 1}
                        type="button"
                        onClick={() => setCurrentPage((p) => p - 1)}
                      >
                        Prev
                      </button>
                      <button
                        className="px-2 py-1 border border-border-base rounded hover:bg-surface-2 disabled:opacity-50 text-text-main"
                        disabled={currentPage === totalPages}
                        type="button"
                        onClick={() => setCurrentPage((p) => p + 1)}
                      >
                        Next
                      </button>
                      <button
                        className="px-2 py-1 border border-border-base rounded hover:bg-surface-2 disabled:opacity-50 text-text-main font-bold"
                        disabled={currentPage === totalPages}
                        type="button"
                        onClick={() => setCurrentPage(totalPages)}
                      >
                        &raquo;
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Settings Tab */}
        {activeTab === "settings" && (
          <div className="p-5 space-y-8">
            {/* Tax Settings */}
            <div className="border border-border-base rounded overflow-hidden bg-surface">
              <div className="px-4 py-3 bg-surface-2 border-b border-border-base">
                <h4 className={title({ size: "sm", color: "primary" })}>
                  Tax Settings
                </h4>
              </div>
              <div className="p-4 flex flex-col gap-4">
                <Toggle
                  checked={taxSettingsForm.enableTax}
                  label="Clinic charges VAT on taxable services (master switch)"
                  onChange={(c) =>
                    setTaxSettingsForm((p) => ({ ...p, enableTax: c }))
                  }
                />
                <div className="grid grid-cols-2 gap-3">
                  <FlatInput
                    hint="e.g. 13 for standard Nepal VAT"
                    label="Default Tax Percentage"
                    max="100"
                    min="0"
                    type="number"
                    value={taxSettingsForm.defaultTaxPercentage.toString()}
                    onChange={(v) =>
                      setTaxSettingsForm((p) => ({
                        ...p,
                        defaultTaxPercentage: Math.min(
                          100,
                          Math.max(0, parseFloat(v) || 0),
                        ),
                      }))
                    }
                  />
                  <FlatInput
                    hint="Display label, e.g. VAT, GST, Tax"
                    label="Tax Label"
                    value={taxSettingsForm.taxLabel}
                    onChange={(v) =>
                      setTaxSettingsForm((p) => ({ ...p, taxLabel: v }))
                    }
                  />
                </div>
                <div className="text-right">
                  <Button
                    color="primary"
                    isLoading={isSavingTaxSettings}
                    size="sm"
                    onClick={handleSaveTaxSettings}
                  >
                    Save Tax Settings
                  </Button>
                </div>
              </div>
            </div>

            <div className="flex flex-col lg:flex-row gap-6 items-start">
              {/* Add form */}
              <div className="flex-1 w-full border border-border-base rounded overflow-hidden bg-surface">
                <div className="px-4 py-3 bg-surface-2 border-b border-border-base">
                  <h4 className={title({ size: "sm", color: "primary" })}>
                    Add Payment Method
                  </h4>
                </div>
                {/* ... existing payment method form content ... */}
                <div className="p-4 flex flex-col gap-4">
                  <div className="grid grid-cols-2 gap-3">
                    <FlatInput
                      required
                      label="Method Name"
                      value={paymentMethodForm.name}
                      onChange={(v) =>
                        setPaymentMethodForm((p) => ({
                          ...p,
                          name: v,
                          key: v
                            .toLowerCase()
                            .replace(/[^a-z0-9]/g, "_")
                            .replace(/_+/g, "_")
                            .replace(/^_|_$/g, ""),
                        }))
                      }
                    />
                    <FlatInput
                      required
                      hint="Auto-generated"
                      label="Method Key"
                      value={paymentMethodForm.key}
                      onChange={(v) =>
                        setPaymentMethodForm((p) => ({
                          ...p,
                          key: v.toLowerCase().replace(/[^a-z0-9_]/g, ""),
                        }))
                      }
                    />
                  </div>
                  <FlatInput
                    label="Description"
                    value={paymentMethodForm.description}
                    onChange={(v) =>
                      setPaymentMethodForm((p) => ({ ...p, description: v }))
                    }
                  />
                  <div className="grid grid-cols-2 gap-3">
                    <div className="flex flex-col gap-1">
                      <label className="text-[12px] font-medium text-text-muted">
                        Icon
                      </label>
                      <select
                        className="h-9 px-2 text-[12.5px] border border-border-base rounded bg-surface text-text-main"
                        value={paymentMethodForm.icon}
                        onChange={(e) =>
                          setPaymentMethodForm((p) => ({
                            ...p,
                            icon: e.target.value,
                          }))
                        }
                      >
                        {[
                          "💳 Card",
                          "💵 Cash",
                          "📱 Mobile",
                          "📲 Digital Wallet",
                          "🏦 Bank",
                          "📋 Cheque",
                        ].map((i) => {
                          const emoji = i.split(" ")[0];

                          return (
                            <option key={emoji} value={emoji}>
                              {i}
                            </option>
                          );
                        })}
                      </select>
                    </div>
                    <div className="flex items-center mt-6">
                      <Toggle
                        checked={paymentMethodForm.requiresReference}
                        label="Requires Reference"
                        onChange={(c) =>
                          setPaymentMethodForm((p) => ({
                            ...p,
                            requiresReference: c,
                          }))
                        }
                      />
                    </div>
                  </div>
                  <div className="mt-2 text-right">
                    <Button
                      color="primary"
                      disabled={!paymentMethodForm.name}
                      isLoading={isAddingPaymentMethod}
                      size="sm"
                      onClick={handleAddPaymentMethod}
                    >
                      Add Method
                    </Button>
                  </div>
                </div>
              </div>

              {/* List */}
              <div className="flex-1 w-full border border-border-base rounded overflow-hidden bg-surface">
                <div className="px-4 py-3 bg-surface-2 border-b border-border-base">
                  <h4 className={title({ size: "sm", color: "primary" })}>
                    Current Methods
                  </h4>
                </div>
                <div className="p-4 flex flex-col gap-2">
                  {billingSettings?.paymentMethods?.map((m) => (
                    <div
                      key={m.id}
                      className="flex items-center justify-between p-3 border border-border-base rounded bg-surface-2/30"
                    >
                      <div className="flex items-center gap-3">
                        <span className="text-[20px]">{m.icon}</span>
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-[12.5px] font-medium text-text-main">
                              {m.name}
                            </span>
                            {m.isCustom && (
                              <span className="text-[10px] bg-blue-500/10 text-blue-500 px-1.5 py-0.5 rounded">
                                Custom
                              </span>
                            )}
                            {m.key === billingSettings?.defaultPaymentMethod ? (
                              <span className="text-[10px] bg-primary/10 text-primary px-1.5 py-0.5 rounded">
                                Default
                              </span>
                            ) : (
                              m.isEnabled && (
                                <button
                                  className="text-[10px] text-text-muted hover:text-primary underline-offset-2 hover:underline"
                                  type="button"
                                  onClick={() => handleSetDefaultMethod(m.key)}
                                >
                                  Set as default
                                </button>
                              )
                            )}
                          </div>
                          <p className="text-[11px] text-text-muted/60">
                            Key: {m.key} •{" "}
                            {m.requiresReference ? "Ref Req." : "No Ref"}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        <Toggle
                          checked={m.isEnabled}
                          label=""
                          onChange={() => handleToggleMethod(m.id, m.isEnabled)}
                        />
                        {m.isCustom && (
                          <button
                            className="p-1 hover:bg-red-500/10 hover:text-red-500 rounded text-text-muted"
                            type="button"
                            onClick={() => handleDeleteMethod(m.id)}
                          >
                            <IoTrashOutline />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="border-t border-border-base pt-8 mt-8">
              <h3
                className={title({
                  size: "md",
                  color: "primary",
                  fullWidth: true,
                })}
              >
                Treatment Categories
              </h3>
              <div className="flex flex-col lg:flex-row gap-6 items-start">
                <div className="flex-1 w-full border border-border-base rounded overflow-hidden bg-surface">
                  <div className="px-4 py-3 bg-surface-2 border-b border-border-base">
                    <h4 className={title({ size: "sm", color: "primary" })}>
                      Add Category
                    </h4>
                  </div>
                  <div className="p-4 flex flex-col gap-4">
                    <FlatInput
                      required
                      label="Category Name"
                      value={categoryForm.name}
                      onChange={(v) =>
                        setCategoryForm((p) => ({ ...p, name: v }))
                      }
                    />
                    <FlatInput
                      label="Description"
                      value={categoryForm.description}
                      onChange={(v) =>
                        setCategoryForm((p) => ({ ...p, description: v }))
                      }
                    />
                    <div className="mt-2 text-right">
                      <Button
                        color="primary"
                        disabled={!categoryForm.name}
                        isLoading={isAddingCategory}
                        size="sm"
                        onClick={handleAddCategory}
                      >
                        Add Category
                      </Button>
                    </div>
                  </div>
                </div>

                <div className="flex-1 w-full border border-border-base rounded overflow-hidden bg-surface">
                  <div className="px-4 py-3 bg-surface-2 border-b border-border-base">
                    <h4 className={title({ size: "sm", color: "primary" })}>
                      Current Categories
                    </h4>
                  </div>
                  <div className="p-4 flex flex-col gap-2">
                    {treatmentCategories.length === 0 ? (
                      <p className="text-center py-4 text-text-muted/50 text-[12.5px]">
                        No categories yet.
                      </p>
                    ) : (
                      treatmentCategories.map((c) => (
                        <div
                          key={c.id}
                          className="flex items-center justify-between p-3 border border-border-base rounded bg-surface-2/30 shadow-none"
                        >
                          <div>
                            <span className="text-[13px] font-bold text-text-main">
                              {c.name}
                            </span>
                            {c.description && (
                              <p className="text-[11px] text-text-muted mt-0.5">
                                {c.description}
                              </p>
                            )}
                          </div>
                          <button
                            className="text-red-400 hover:text-red-600 p-1.5 hover:bg-red-500/10 rounded transition-colors"
                            onClick={() => handleDeleteCategory(c.id)}
                          >
                            <IoTrashOutline />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/*
         * A one-click "WIPE ALL BILLING & APPOINTMENT DATA" tool used to
         * live here, reachable by any signed-in clinic member regardless
         * of role — client-side deleteDoc calls against appointmentBilling,
         * pathologyBilling, doctorCommissions, expertCommissions,
         * referralCommissions, staffCommissions and appointments for the
         * clinic, behind nothing but a browser confirm() dialog. No
         * application code anywhere else deletes a commission record (a
         * reversal is a negative clawback record, not a delete), and three
         * of those collections' delete rules were plain clinic membership
         * with no role check at all — so any logged-in staff member could
         * permanently erase every doctor's, expert's, referral partner's
         * and staff member's entire commission history, and the clinic's
         * whole appointment record, in one click. Removed outright rather
         * than gated: there is no legitimate production use for a tool
         * that destroys the financial and clinical history it is
         * triggered against. The underlying rules gap (membership-level
         * delete on expertCommissions/referralCommissions/staffCommissions,
         * and staff-level delete on doctorCommissions) is fixed in
         * firestore.rules — delete on all four is now admin-only.
         */}
      </div>

      {/* ── Modals ──────────────────────────────────────────────────────────── */}

      {/* View Modal */}
      {showInvoiceModal && selectedBilling && (
        <ModalShell
          footer={
            <>
              <Button
                color="default"
                size="sm"
                variant="bordered"
                onClick={() => setShowInvoiceModal(false)}
              >
                Close
              </Button>
              {selectedBilling.paymentStatus !== "paid" && (
                <Button
                  color="primary"
                  size="sm"
                  onClick={() => {
                    paymentKey.reset();
                    setShowInvoiceModal(false);
                    setSelectedBillingForPayment(selectedBilling);
                    setPaymentForm((p) => ({
                      ...p,
                      amount: selectedBilling.balanceAmount.toString(),
                    }));
                    setShowPaymentModal(true);
                  }}
                >
                  Record Payment
                </Button>
              )}
              <Button
                color="primary"
                size="sm"
                variant="bordered"
                onClick={(e) => {
                  e.preventDefault();
                  window.open(
                    `/dashboard/appointments-billing/${selectedBilling.id}?print=true`,
                    "_blank",
                  );
                }}
              >
                Print
              </Button>
            </>
          }
          size="xl"
          subtitle={
            <span className="text-text-muted/60 font-mono text-[11.5px]">
              {selectedBilling.invoiceNumber}
            </span>
          }
          title="Invoice Details"
          onClose={() => setShowInvoiceModal(false)}
        >
          <div className="space-y-4 text-[13px] text-text-main">
            <div className="grid grid-cols-2 gap-3 bg-surface-2 p-3 rounded border border-border-base">
              <div>
                <p className="text-[11px] text-text-muted">Patient</p>
                <p className="font-semibold">{selectedBilling.patientName}</p>
                {selectedBilling.patientPanVat && (
                  <p className="text-[11px] text-text-muted mt-0.5">
                    PAN/VAT: {selectedBilling.patientPanVat}
                  </p>
                )}
              </div>
              <div>
                <p className="text-[11px] text-text-muted">Doctor</p>
                <p className="font-semibold">
                  {selectedBilling.doctorName} ({selectedBilling.doctorType})
                </p>
              </div>
              <div>
                <p className="text-[11px] text-text-muted">Date</p>
                <p>{fmtDate(selectedBilling.invoiceDate)}</p>
              </div>
              <div>
                <p className="text-[11px] text-text-muted">Status</p>
                <StatusBadge status={selectedBilling.status} />
              </div>
            </div>

            <div>
              <h4 className="font-semibold mb-2 text-text-main border-b border-border-base pb-1">
                Items
              </h4>
              <div className="space-y-1">
                {(() => {
                  // See the identical note in appointments-billing/[id].tsx:
                  // a service shared by more than one clinician bills the
                  // patient once; every OTHER clinician assigned to it gets
                  // a price-0 line whose amount is only their own
                  // commission base, not a second charge. That used to
                  // render as its own full row here too, which still read
                  // as the same service billed twice at a glance — folding
                  // each commission-only companion into the real line's own
                  // card as a sub-line instead, same grouping-by-array-
                  // adjacency approach as the detail page. Display only —
                  // the underlying items/commission data is untouched.
                  const groups: {
                    item: (typeof selectedBilling.items)[number];
                    originalIndex: number;
                    companions: {
                      item: (typeof selectedBilling.items)[number];
                      originalIndex: number;
                    }[];
                  }[] = [];

                  selectedBilling.items.forEach((item, idx) => {
                    if (isCommissionOnlyLine(item) && groups.length > 0) {
                      groups[groups.length - 1].companions.push({
                        item,
                        originalIndex: idx,
                      });
                    } else {
                      groups.push({ item, originalIndex: idx, companions: [] });
                    }
                  });

                  return groups.map((group) => {
                    const { item: i, companions } = group;
                    // Only true for the defensive fallback (a commission-
                    // only line with no preceding real line to attach to).
                    const isOrphanCommissionOnly = isCommissionOnlyLine(i);

                    return (
                      <div
                        key={group.originalIndex}
                        className="flex justify-between items-center bg-surface border border-border-base p-2 rounded"
                      >
                        <div>
                          <p className="font-medium">{i.appointmentTypeName}</p>
                          {i.doctorName &&
                            i.doctorName !== "Unknown Doctor" &&
                            i.doctorName !== "Expert Cabin" && (
                              <p className="text-[12px] text-mountain-500 my-0.5">
                                Assigned: {i.doctorName}
                              </p>
                            )}
                          <p className="text-[11.5px] text-text-muted">
                            {isOrphanCommissionOnly
                              ? `Incentive ${i.commission}% of ${fmtCur(i.amount)} — not separately billed`
                              : `${fmtCur(i.price)} × ${i.quantity}`}
                          </p>
                          {companions.map((c) => {
                            const name =
                              c.item.doctorName &&
                              c.item.doctorName !== "Unknown Doctor" &&
                              c.item.doctorName !== "Expert Cabin"
                                ? c.item.doctorName
                                : "Another clinician";

                            return (
                              <p
                                key={c.originalIndex}
                                className="text-[11.5px] text-text-muted"
                              >
                                + {name}: {c.item.commission}% incentive (
                                {fmtCur(c.item.amount)}) — not separately
                                billed
                              </p>
                            );
                          })}
                        </div>
                        <span>
                          {fmtCur(isOrphanCommissionOnly ? 0 : i.amount)}
                        </span>
                      </div>
                    );
                  });
                })()}
              </div>
            </div>

            <div className="space-y-1.5 flex flex-col items-end border-t border-border-base pt-3">
              <p className="w-48 flex justify-between text-text-muted">
                <span>Subtotal:</span>
                <span>{fmtCur(selectedBilling.subtotal)}</span>
              </p>
              <p className="w-48 flex justify-between text-text-muted">
                <span>Discount:</span>
                <span className="text-red-500">
                  - {fmtCur(selectedBilling.discountAmount)}
                </span>
              </p>
              {selectedBilling.taxAmount > 0 && (
                <p className="w-48 flex justify-between text-text-muted">
                  <span>Tax:</span>
                  <span>{fmtCur(selectedBilling.taxAmount)}</span>
                </p>
              )}
              <p className="w-48 flex justify-between font-bold text-text-main mt-1 border-t border-border-base pt-1">
                <span>Total:</span>
                <span>{fmtCur(selectedBilling.totalAmount)}</span>
              </p>
            </div>

            {selectedBilling.paidAmount > 0 && (
              <div className="bg-green-500/5 p-3 rounded border border-green-500/10 space-y-1 mt-4">
                <h4 className="font-semibold text-green-600 border-b border-green-500/10 pb-1 mb-2">
                  Payment Summary
                </h4>
                <p className="flex justify-between text-text-muted">
                  <span>Total:</span>
                  <span>{fmtCur(selectedBilling.totalAmount)}</span>
                </p>
                <p className="flex justify-between font-bold text-green-600">
                  <span>Paid:</span>
                  <span>{fmtCur(selectedBilling.paidAmount)}</span>
                </p>
                {selectedBilling.balanceAmount > 0 && (
                  <p className="flex justify-between text-red-600 font-semibold mt-1 border-t border-border-base pt-1">
                    <span>Due:</span>
                    <span>{fmtCur(selectedBilling.balanceAmount)}</span>
                  </p>
                )}

                {selectedBilling.paymentHistory &&
                  selectedBilling.paymentHistory.length > 0 && (
                    <div className="mt-4 pt-3 border-t border-green-500/20">
                      <h5 className="text-[11px] font-semibold text-green-700 mb-2 uppercase tracking-wider">
                        Payment History
                      </h5>
                      <div className="space-y-2">
                        {selectedBilling.paymentHistory.map((p, idx) => (
                          <div
                            key={p.id || idx}
                            className="bg-white/60 p-2 rounded text-[11px] flex justify-between items-center border border-green-500/10"
                          >
                            <div>
                              <p className="font-semibold text-green-800">
                                {fmtCur(p.amount)}
                              </p>
                              <p className="text-text-muted/80 mt-0.5">
                                {p.method.charAt(0).toUpperCase() +
                                  p.method.slice(1)}{" "}
                                •{" "}
                                {new Date(p.date).toLocaleString("en-US", {
                                  year: "numeric",
                                  month: "short",
                                  day: "numeric",
                                  hour: "2-digit",
                                  minute: "2-digit",
                                })}
                              </p>
                              {p.reference && (
                                <p className="text-text-muted/60 mt-0.5">
                                  Ref: {p.reference}
                                </p>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
              </div>
            )}
          </div>
        </ModalShell>
      )}

      {/* Payment Modal */}
      {showPaymentModal && selectedBillingForPayment && (
        <ModalShell
          disabled={paymentProcessing}
          footer={
            <>
              <Button
                color="default"
                disabled={paymentProcessing}
                size="sm"
                variant="bordered"
                onClick={() => setShowPaymentModal(false)}
              >
                Cancel
              </Button>
              <Button
                color="primary"
                disabled={!paymentForm.amount}
                isLoading={paymentProcessing}
                size="sm"
                onClick={handlePaymentSubmit}
              >
                Record Payment
              </Button>
            </>
          }
          size="md"
          subtitle={
            <span className="text-text-muted/60 text-[11.5px]">
              Invoice: {selectedBillingForPayment.invoiceNumber} — Bal:{" "}
              {fmtCur(selectedBillingForPayment.balanceAmount)}
            </span>
          }
          title="Record Payment"
          onClose={() => setShowPaymentModal(false)}
        >
          <div className="space-y-4">
            <FlatInput
              required
              hint={`Max: ${fmtCur(selectedBillingForPayment.balanceAmount)}`}
              label="Amount (NPR)"
              type="number"
              value={paymentForm.amount}
              onChange={(v) => setPaymentForm((p) => ({ ...p, amount: v }))}
            />
            <div className="flex flex-col gap-1">
              <label className="text-[12px] font-medium text-text-muted">
                Payment Method <span className="text-red-500">*</span>
              </label>
              <select
                className="h-9 px-2 text-[12.5px] border border-border-base rounded bg-surface text-text-main focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/20"
                value={paymentForm.method}
                onChange={(e) =>
                  setPaymentForm((p) => ({
                    ...p,
                    method: e.target.value,
                    reference: "",
                  }))
                }
              >
                {availableMethods.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
            {availableMethods.find((m) => m.key === paymentForm.method)
              ?.requiresReference && (
              <FlatInput
                required
                label="Reference ID"
                value={paymentForm.reference}
                onChange={(v) =>
                  setPaymentForm((p) => ({ ...p, reference: v }))
                }
              />
            )}
            <FlatInput
              label="Notes"
              value={paymentForm.notes}
              onChange={(v) => setPaymentForm((p) => ({ ...p, notes: v }))}
            />
          </div>
        </ModalShell>
      )}

      {showQuickAddPatient && (
        <ModalShell
          disabled={quickAddSaving}
          footer={
            <>
              <Button
                disabled={quickAddSaving}
                variant="bordered"
                onClick={() => setShowQuickAddPatient(false)}
              >
                Cancel
              </Button>
              <Button
                color="primary"
                disabled={quickAddSaving}
                onClick={handleQuickAddPatient}
              >
                {quickAddSaving ? "Adding..." : "Add & Select"}
              </Button>
            </>
          }
          size="md"
          subtitle={
            <p className="text-[12px] text-text-muted">
              For walk-in / one-time customers — just enough to bill this
              visit. Full registration can be completed later from Patients.
            </p>
          }
          title="Quick Add Patient"
          onClose={() => setShowQuickAddPatient(false)}
        >
          <div className="flex flex-col gap-3">
            <FlatInput
              required
              label="Name"
              value={quickAddForm.name}
              onChange={(v) =>
                setQuickAddForm((p) => ({ ...p, name: v }))
              }
            />
            <FlatInput
              required
              label="Mobile"
              placeholder="98XXXXXXXX"
              value={quickAddForm.mobile}
              onChange={(v) =>
                setQuickAddForm((p) => ({ ...p, mobile: v }))
              }
            />
            <div className="flex flex-col gap-1">
              <label className="text-[12px] font-medium text-text-muted">
                Gender
              </label>
              <div className="flex items-center h-9 border border-border-base rounded bg-surface">
                <select
                  className="flex-1 h-full bg-transparent px-2.5 text-[12.5px] text-text-main outline-none"
                  value={quickAddForm.gender}
                  onChange={(e) =>
                    setQuickAddForm((p) => ({
                      ...p,
                      gender: e.target.value as "male" | "female" | "other",
                    }))
                  }
                >
                  <option value="male">Male</option>
                  <option value="female">Female</option>
                  <option value="other">Other</option>
                </select>
              </div>
            </div>
            <FlatInput
              label="Address (optional)"
              value={quickAddForm.address}
              onChange={(v) =>
                setQuickAddForm((p) => ({ ...p, address: v }))
              }
            />
          </div>
        </ModalShell>
      )}
    </div>
  );
}
