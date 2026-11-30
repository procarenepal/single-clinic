import React, { useState, useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { Button } from "@heroui/button";
import { Input } from "@heroui/input";
import { Select, SelectItem } from "@heroui/select";
import { Autocomplete, AutocompleteItem } from "@heroui/autocomplete";
import {
  Table,
  TableHeader,
  TableColumn,
  TableBody,
  TableRow,
  TableCell,
} from "@heroui/table";
import { Chip } from "@heroui/chip";
import {
  Dropdown,
  DropdownTrigger,
  DropdownMenu,
  DropdownItem,
} from "@heroui/dropdown";
import {
  IoAddOutline,
  IoSettingsOutline,
  IoTrashOutline,
  IoEyeOutline,
  IoWalletOutline,
  IoCheckmark,
  IoTime,
  IoClose,
  IoCloseOutline,
  IoSearchOutline,
  IoPrintOutline,
  IoPencilOutline,
  IoReceiptOutline,
  IoCloseCircleOutline,
  IoEllipsisVerticalOutline,
} from "react-icons/io5";
import {
  IoBusinessOutline,
  IoMedkitOutline,
  IoLockClosedOutline,
} from "react-icons/io5";

import { useAuthContext } from "@/context/AuthContext";
import { useModalState } from "@/hooks/useModalState";
import { usePaymentIdempotencyKey } from "@/hooks/usePaymentIdempotencyKey";
import { addToast } from "@/components/ui/toast";
import { ReasonConfirmModal } from "@/components/ui/ReasonConfirmModal";
import { ItemizedCreditNoteModal } from "@/components/billing/ItemizedCreditNoteModal";
import { IrdSyncBadge } from "@/components/billing/IrdSyncBadge";
import { AgingTag } from "@/components/billing/AgingTag";
import { pathologyBillingService } from "@/services/pathologyBillingService";
import { appointmentBillingService } from "@/services/appointmentBillingService";
import { labLinesAsPathologyBilling } from "@/services/core/pathologyCounterCore";
import { prescriptionService } from "@/services/prescriptionService";
import { Prescription } from "@/types/medical-records";
import { billingApi } from "@/services/api/billingApi";
import { pathologyService } from "@/services/pathologyService";
import { clinicService } from "@/services/clinicService";
import { getPatientOutstandingSummary } from "@/utils/patientOutstanding";
import {
  DateRangeFilter,
  DATE_RANGE_OPTIONS,
  isOnExactDate,
  isWithinDateRange,
  SortDirection,
} from "@/utils/billingListControls";
import {
  PathologyBilling,
  PathologyBillingItem,
  PathologyBillingSettings,
  PathologyTest,
  PathologyTestType,
  PathologyCategory,
  PathologyParameter,
  ReferringDoctor,
  Doctor,
  Expert,
  ReferralPartner,
} from "@/types/models";
import { PrintLayoutConfig } from "@/types/printLayout";
import { generateInvoiceHTML, PrintFormat } from "@/utils/invoicePrinting";
import { printHtmlViaIframe } from "@/utils/printHtmlViaIframe";
import {
  getLastPaymentMethod,
  setLastPaymentMethod,
} from "@/utils/lastUsedPreferences";
import { doctorService } from "@/services/doctorService";
import { expertService } from "@/services/expertService";
import { referralPartnerService } from "@/services/referralPartnerService";
import { patientService } from "@/services/patientService";
import { Patient } from "@/types/models";
import { calculateTaxBreakdown } from "@/utils/taxEngine";
import { parseLocalDate, formatLocalDate } from "@/utils/localDate";
import type { ItemSelectionEntry } from "@/services/core/billingLifecycleCore";

// ── Flat inline patient search (mirrors SearchSelect in appointments-billing) ─
function PatientSearchBox({
  value,
  patients,
  onSelect,
  onChange,
}: {
  value: string;
  patients: Patient[];
  onSelect: (p: Patient) => void;
  onChange: (v: string) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const [q, setQ] = React.useState("");
  const filtered = (
    q && Array.isArray(patients)
      ? patients.filter((p) => {
          const name = p?.name || (p as any)?.patientName || "";
          const phone = p?.phone || (p as any)?.patientPhone || "";
          const query = q.toLowerCase();

          return (
            name.toLowerCase().includes(query) ||
            phone.toLowerCase().includes(query)
          );
        })
      : Array.isArray(patients)
        ? patients
        : []
  ).slice(0, 80);

  return (
    <div className="relative">
      <div className="flex items-center h-9 border border-border-base rounded focus-within:border-primary focus-within:ring-1 focus-within:ring-primary/20 bg-surface">
        <IoSearchOutline className="ml-2.5 w-3.5 h-3.5 text-text-muted/50 shrink-0" />
        <input
          className="flex-1 text-[12.5px] px-2 bg-transparent focus:outline-none text-text-main placeholder:text-text-muted/40 w-full"
          placeholder="Search patient…"
          value={open ? q : value}
          onChange={(e) => {
            setQ(e.target.value);
            onChange(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
        />
        {value && !open && (
          <button
            className="mr-2 text-text-muted hover:text-text-main"
            type="button"
            onClick={() => {
              onChange("");
              setQ("");
            }}
          >
            <IoCloseOutline className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
      {open && (
        <>
          <div
            className="fixed inset-0 z-10"
            onClick={() => {
              setOpen(false);
              setQ("");
            }}
          />
          <div className="absolute z-20 top-full mt-1 left-0 right-0 bg-surface border border-border-base rounded max-h-48 overflow-y-auto shadow-lg">
            {filtered.length === 0 ? (
              <p className="px-3 py-2 text-[12px] text-text-muted/70">
                No results
              </p>
            ) : (
              filtered.map((p) => (
                <button
                  key={p.id}
                  className="w-full text-left px-3 py-2 hover:bg-surface-2"
                  type="button"
                  onClick={() => {
                    onSelect(p);
                    setOpen(false);
                    setQ("");
                  }}
                >
                  <p className="text-[12.5px] text-text-main">{p.name}</p>
                  <p className="text-[11px] text-text-muted/60">
                    {p.mobile || p.phone || ""}{" "}
                    {p.regNumber ? `• ${p.regNumber}` : ""}
                  </p>
                </button>
              ))
            )}
          </div>
        </>
      )}
    </div>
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
        <div className="flex justify-between gap-2 px-4 py-3 border-t border-border-base shrink-0 bg-surface-2/50 w-full">
          {footer}
        </div>
      </div>
    </div>,
    document.body,
  );
}

interface PathologyBillingTabProps {
  clinicId: string;
  branchId: string;
  /** Invoice id to auto-open in the Edit form on mount (e.g. deep-linked from the invoice detail page), and the callback to clear it once consumed. */
  initialEditInvoiceId?: string;
  onInitialEditInvoiceConsumed?: () => void;
  /** One exact day ("YYYY-MM-DD"), e.g. deep-linked from the Daily Report's
   * Pathology Revenue card — filters Manage Invoices to that day instead of
   * the default "all". Takes precedence over the today/week/month preset,
   * which can't target an arbitrary (possibly past) day at all. */
  initialDateFilter?: string;
  /** Called when the exact-date filter is dismissed (the X, or picking a
   * preset instead) — lets the parent clear its own `?date=` URL param.
   * Without this, dismissing the filter only cleared local state: the URL
   * still carried the date, so a page refresh re-applied it right back,
   * looking like the dismissal never happened. */
  onInitialDateFilterConsumed?: () => void;
  onRecordResults?: (billing: PathologyBilling) => void;
  /** When true, render only the create/edit form — no Create/Manage/Settings
   * tab bar or the Manage/Settings tab content. Used by the standalone
   * `/dashboard/pathology-billing/:id/edit` route, which wraps this
   * component instead of re-implementing its own copy of the form. */
  hideTabBar?: boolean;
  /** Called instead of switching to the "manage" tab after a standalone
   * edit finishes (save or cancel) — lets the wrapping route navigate
   * elsewhere (e.g. back to the invoice detail page) instead of landing on
   * a Manage Invoices tab that isn't rendered in standalone mode. */
  onEditComplete?: () => void;
}

interface InvoiceFormData {
  patientId?: string;
  patientName: string;
  patientPanVat?: string;
  patientEmail: string;
  patientPhone: string;
  patientAddress: string;
  patientAge: string;
  patientGender: string;
  invoiceDate: string;
  items: PathologyBillingItem[];
  discountType: "flat" | "percent";
  discountValue: number;
  referringDoctors: ReferringDoctor[];
  notes?: string;
  // Robust fields
  labReferenceNo?: string;
  sampleCollectionDate: string;
  expectedReportDate: string;
  reportStatus:
    | "pending_collection"
    | "collected"
    | "in_lab"
    | "partially_ready"
    | "ready"
    | "delivered";
  /** Per-invoice VAT override — see appointments-billing.tsx for why this isn't a single clinic-wide toggle. */
  applyTax: boolean;
}

export default function PathologyBillingTab({
  clinicId,
  branchId,
  initialEditInvoiceId,
  onInitialEditInvoiceConsumed,
  initialDateFilter,
  onInitialDateFilterConsumed,
  onRecordResults,
  hideTabBar,
  onEditComplete,
}: PathologyBillingTabProps) {
  const { currentUser, userData } = useAuthContext();
  const navigate = useNavigate();
  const invoiceModal = useModalState(false);
  const paymentModal = useModalState(false);
  const settingsModal = useModalState(false);

  // Creation moved to the Billing Counter. The create form below is still the
  // EDIT form for an existing invoice (hideTabBar + editingInvoiceId, used by
  // the standalone edit route), so it stays — it is just no longer the way a
  // new pathology invoice is raised.
  const [activeTab, setActiveTab] = useState(
    initialEditInvoiceId ? "create" : "manage",
  );
  const [taxSettingsForm, setTaxSettingsForm] = useState({
    enableTax: false,
    defaultTaxPercentage: 0,
    taxLabel: "VAT",
  });
  const [isSavingTaxSettings, setIsSavingTaxSettings] = useState(false);

  // Data states
  const [tests, setTests] = useState<PathologyTest[]>([]);
  const [testTypes, setTestTypes] = useState<PathologyTestType[]>([]);
  const [categories, setCategories] = useState<PathologyCategory[]>([]);
  const [parameters, setParameters] = useState<PathologyParameter[]>([]);
  const [billings, setBillings] = useState<PathologyBilling[]>([]);
  const [billingSettings, setBillingSettings] =
    useState<PathologyBillingSettings | null>(null);
  const [layoutConfig, setLayoutConfig] = useState<PrintLayoutConfig | null>(
    null,
  );
  const [clinic, setClinic] = useState<any>(null);
  const [patients, setPatients] = useState<Patient[]>([]);

  // Form states
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [reasonModal, setReasonModal] = useState<"cancel" | null>(null);
  const [reasonModalBilling, setReasonModalBilling] =
    useState<PathologyBilling | null>(null);
  // Same itemized Credit Note modal the dedicated Pathology Billing detail
  // page already uses (src/pages/dashboard/pathology-billing/[id].tsx) —
  // consolidated here instead of this tab's own free-text-reason-only
  // ReasonConfirmModal flow, which had no way to capture how a refund was
  // actually given back. Selecting every item at full quantity reproduces
  // the old always-100% reversal exactly (see pathologyBillingService
  // .issueItemizedCreditNote's invoiceRatio, which resolves to 1 in that case).
  const [isCreditNoteModalOpen, setIsCreditNoteModalOpen] = useState(false);
  const [creditNoteSubmitting, setCreditNoteSubmitting] = useState(false);
  const [selectedBilling, setSelectedBilling] =
    useState<PathologyBilling | null>(null);
  const [editingInvoiceId, setEditingInvoiceId] = useState<string | null>(null);

  // Prescriptions with doctor-recommended pathology tests that haven't been
  // converted into an invoice yet — the "Pending Orders" queue. Mirrors
  // pharmacy's sendToPharmacy pending-prescriptions pattern.
  const [pendingPathologyOrders, setPendingPathologyOrders] = useState<
    Prescription[]
  >([]);
  const [sourcePrescriptionId, setSourcePrescriptionId] = useState<
    string | null
  >(null);

  // Payment states
  const [paymentProcessing, setPaymentProcessing] = useState(false);
  const paymentKey = usePaymentIdempotencyKey();
  const [selectedBillingForPayment, setSelectedBillingForPayment] =
    useState<PathologyBilling | null>(null);
  const [paymentForm, setPaymentForm] = useState({
    amount: "",
    method: getLastPaymentMethod("cash"),
    reference: "",
    notes: "",
  });


  // Doctors & Partners list
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [experts, setExperts] = useState<Expert[]>([]);
  const [partners, setPartners] = useState<ReferralPartner[]>([]);

  // Search state
  const [searchQuery, setSearchQuery] = useState("");

  // Form data
  const [formData, setFormData] = useState<InvoiceFormData>({
    patientName: "",
    patientPanVat: "",
    patientEmail: "",
    patientPhone: "",
    patientAddress: "",
    patientAge: "",
    patientGender: "",
    invoiceDate: formatLocalDate(),
    items: [],
    discountType: "percent",
    discountValue: 0,
    referringDoctors: [],
    notes: "",
    labReferenceNo: "",
    sampleCollectionDate: formatLocalDate(),
    expectedReportDate: formatLocalDate(new Date(Date.now() + 86400000)), // Tomorrow
    reportStatus: "pending_collection",
    applyTax: false,
  });

  const [selectedPrintFormat, setSelectedPrintFormat] =
    useState<PrintFormat>("A4");

  // Cross-module outstanding due for the currently-selected patient — shown
  // so staff see existing dues (appointment/pharmacy) before creating a NEW
  // pathology invoice, not just after.
  const [selectedPatientOtherDue, setSelectedPatientOtherDue] = useState(0);

  // Calculations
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

  // Unified test catalog for search
  const testCatalog = useMemo(() => {
    const combined = [
      ...categories.map((c) => ({
        id: c.id,
        name: c.name,
        type: "Category",
      })),
      ...parameters.map((p) => ({
        id: p.id,
        name: p.name,
        type: "Parameter",
      })),
    ];

    return combined;
  }, [categories, parameters]);

  // Unified referral sources for search
  const allReferralSources = useMemo(() => {
    const combined = [
      ...doctors.map((d) => ({
        id: d.id,
        name: d.name,
        type: "doctor" as const,
        icon: <IoMedkitOutline className="text-primary" />,
        defaultCommission: d.defaultCommission,
      })),
      ...partners.map((p) => ({
        id: p.id,
        name: p.name,
        type: "partner" as const,
        icon: <IoBusinessOutline className="text-secondary" />,
        defaultCommission: p.defaultCommission,
      })),
    ];

    return combined;
  }, [doctors, partners]);

  useEffect(() => {
    loadData();
  }, [clinicId, branchId]);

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
    if (!clinicId || !branchId) return;

    try {
      setLoading(true);
      const [
        testsData,
        testTypesData,
        categoriesData,
        parametersData,
        billingsData,
        settingsData,
        clinicData,
        layoutConfigData,
        doctorsList,
        expertsList,
        partnersList,
        patientsList,
        prescriptionsData,
      ] = await Promise.all([
        pathologyService.getTestsByClinic(clinicId),
        pathologyService.getTestTypesByClinic(clinicId),
        pathologyService.getCategoriesByClinic(clinicId),
        pathologyService.getParametersByClinic(clinicId),
        Promise.all([
          pathologyBillingService.getBillingByClinic(clinicId),
          appointmentBillingService
            .getBillingByClinic(clinicId)
            .catch(() => [] as any[]),
        ]).then(([own, counter]) => {
          // Lab tests sold at the Billing Counter live on an
          // appointmentBilling document, not here, so this list showed
          // nothing for them while the hospital-wide Daily Report counted
          // their revenue — clicking "Pathology Revenue" landed on a list
          // that had no relationship to the figure clicked. labLinesAsPathologyBilling
          // keeps only the lab lines and attributes the invoice's money to
          // them in the same proportion that report uses, so the two agree.
          // Same merge the Pharmacy module already does for medicine lines.
          const fromCounter = (counter || [])
            .map((invoice: any) => labLinesAsPathologyBilling(invoice))
            .filter(Boolean) as typeof own;

          return [...own, ...fromCounter];
        }),
        pathologyBillingService.getBillingSettings(clinicId),
        clinicService.getClinicById(clinicId),
        clinicService.getPrintLayoutConfig(clinicId),
        doctorService.getDoctorsByClinic(clinicId),
        expertService.getExpertsByClinic(clinicId).catch(() => []),
        referralPartnerService.getReferralPartnersByClinic(clinicId),
        patientService.getPatientsByClinic(clinicId),
        prescriptionService.getPrescriptionsByClinic(clinicId),
      ]);

      setPendingPathologyOrders(
        (prescriptionsData || []).filter(
          (rx) =>
            rx.sendToPathology &&
            (rx.pathologyTests?.length || 0) > 0 &&
            !rx.pathologyBillingId,
        ),
      );

      setTests(testsData);
      setTestTypes(testTypesData);
      setCategories(categoriesData);
      setParameters(parametersData);
      setBillings(billingsData);
      setBillingSettings(settingsData);
      setTaxSettingsForm({
        enableTax: Boolean(settingsData?.enableTax),
        defaultTaxPercentage: settingsData?.defaultTaxPercentage || 0,
        taxLabel: settingsData?.taxLabel || "VAT",
      });
      setClinic(clinicData);
      setLayoutConfig(layoutConfigData);
      if (layoutConfigData?.defaultPrintFormat) {
        setSelectedPrintFormat(
          layoutConfigData.defaultPrintFormat as PrintFormat,
        );
      }
      setDoctors(doctorsList);
      setExperts(expertsList);
      setPartners(partnersList);
      setPatients(patientsList);

      // Initialize settings if they don't exist
      if (!settingsData && currentUser) {
        const defaultSettings =
          pathologyBillingService.getDefaultBillingSettings(
            clinicId,
            currentUser.uid,
          );

        await pathologyBillingService.updateBillingSettings(
          clinicId,
          defaultSettings,
          currentUser.uid,
        );
        const updatedSettings =
          await pathologyBillingService.getBillingSettings(clinicId);

        if (updatedSettings) {
          setBillingSettings(updatedSettings);
        }
      }

      // Set defaults from settings
      if (settingsData) {
        setFormData((prev) => ({
          ...prev,
          referringDoctors: [],
        }));
      }
    } catch (error) {
      console.error("Error loading pathology billing data:", error);
      addToast({
        title: "Error",
        description: "Failed to load billing data. Please try again.",
        color: "danger",
      });
    } finally {
      setLoading(false);
    }
  };

  const calculateTotals = () => {
    if (!formData.items.length || !billingSettings) {
      setCalculations({
        subtotal: 0,
        itemDiscountAmount: 0,
        mainDiscountAmount: 0,
        totalDiscount: 0,
        taxAmount: 0,
        totalAmount: 0,
        taxableAmount: 0,
        exemptAmount: 0,
      });

      return;
    }

    // Delegates to the same taxEngine.ts used everywhere else in the app
    // (appointments, procedures, prescriptions) instead of a bespoke local
    // calculation — the old inline math here taxed the entire post-discount
    // amount unconditionally with no taxable/exempt concept, and didn't
    // clamp discount against negative/over-discount the way taxEngine does.
    // Tests default to isTaxable: true (preserving the old "100% of the
    // post-discount amount is taxed" behavior) but can now be overridden
    // per-item, and each taxable item can carry its own tax rate instead of
    // one clinic-wide percentage applied uniformly.
    const taxPercentage = formData.applyTax
      ? billingSettings.defaultTaxPercentage
      : 0;
    const breakdown = calculateTaxBreakdown({
      items: formData.items.map((item) => ({
        id: item.id,
        itemName: item.testName,
        quantity: item.quantity,
        price: item.price,
        discountType: item.discountType,
        discountValue: item.discountValue,
        isTaxable: item.isTaxable !== undefined ? item.isTaxable : true,
        taxRate: item.taxRate,
      })),
      discountType: formData.discountType,
      discountValue: formData.discountValue,
      defaultTaxPercentage: taxPercentage,
      // A test type configured taxable on its own (e.g. via Pathology Test
      // Price Settings) must still be taxed even when the invoice-level
      // "Apply Tax" toggle is off — that toggle shouldn't silently zero out
      // an item explicitly marked taxable at the category level.
      isTaxEnabled:
        taxPercentage > 0 ||
        formData.items.some((i) => i.isTaxable === true),
    });

    const subtotal = breakdown.subtotal;
    const itemDiscountAmount = breakdown.itemDiscountAmount;
    const mainDiscountAmount = breakdown.mainDiscountAmount;
    const totalDiscount = breakdown.totalDiscountAmount;
    const afterDiscount = breakdown.taxableAmount + breakdown.exemptAmount;
    const taxAmount = breakdown.taxAmount;
    const totalAmount = breakdown.totalAmount;
    const taxableAmount = breakdown.taxableAmount;
    const exemptAmount = breakdown.exemptAmount;

    // Recalculate doctor commissions based on after-discount subtotal
    const updatedReferringDoctors = formData.referringDoctors.map((doc) => {
      let calculatedAmount = 0;

      if (doc.commissionType === "percent") {
        calculatedAmount = (afterDiscount * doc.commissionValue) / 100;
      } else {
        calculatedAmount = doc.commissionValue;
      }

      return { ...doc, calculatedAmount };
    });

    setCalculations({
      subtotal,
      itemDiscountAmount,
      mainDiscountAmount,
      totalDiscount,
      taxAmount,
      totalAmount,
      taxableAmount,
      exemptAmount,
    });

    setFormData((prev) => ({
      ...prev,
      referringDoctors: updatedReferringDoctors,
    }));
  };

  const addInvoiceItem = () => {
    const newItem: PathologyBillingItem = {
      id: `item_${Date.now()}`,
      testId: "",
      testName: "",
      testType: "",
      price: 0,
      quantity: 1,
      discountType: "percent",
      discountValue: 0,
      discountAmount: 0,
      amount: 0,
      sampleType: "Blood",
      isUrgent: false,
    };

    setFormData((prev) => ({
      ...prev,
      items: [...prev.items, newItem],
    }));
  };

  const updateInvoiceItem = (
    index: number,
    field: keyof PathologyBillingItem,
    value: any,
  ) => {
    const updatedItems = [...formData.items];

    if (field === "testName") {
      // Try to find a matching test type (price) for this name
      const matchingType = testTypes.find(
        (tt) => tt.name.toLowerCase() === value.toLowerCase(),
      );

      const isDuplicate =
        matchingType &&
        updatedItems.some(
          (it, i) =>
            i !== index && it.testName.toLowerCase() === value.toLowerCase(),
        );

      if (isDuplicate) {
        addToast({
          title: "Test already added",
          description: `"${value}" is already in this invoice.`,
          color: "warning",
        });

        return;
      }

      updatedItems[index] = {
        ...updatedItems[index],
        testName: value,
        testId: "", // Reset ID for free text
        testType: matchingType ? matchingType.name : value,
        price: matchingType ? matchingType.price : updatedItems[index].price,
        amount:
          (matchingType ? matchingType.price : updatedItems[index].price) *
          updatedItems[index].quantity,
        // Sourced automatically from this test's own settings (Test Price
        // configuration) instead of staff manually toggling tax per invoice
        // regardless of which test is being charged — left undefined
        // (falls back to the existing invoice-level toggle) when no
        // matching catalog entry has tax configured.
        isTaxable: matchingType
          ? matchingType.isTaxable
          : updatedItems[index].isTaxable,
        taxRate: matchingType
          ? matchingType.taxRate
          : updatedItems[index].taxRate,
        hsCode: matchingType
          ? matchingType.hsCode
          : updatedItems[index].hsCode,
      };
    } else if (field === "quantity") {
      const qty = parseInt(value) || 1;
      const item = updatedItems[index];
      const base = item.price * qty;
      const dType = item.discountType || "percent";
      const dVal = item.discountValue || 0;
      const discAmt =
        dType === "percent" ? (base * dVal) / 100 : Math.min(dVal, base);

      updatedItems[index] = {
        ...item,
        quantity: qty,
        discountAmount: discAmt,
        amount: base - discAmt,
      };
    } else if (field === "price") {
      const price = parseFloat(value) || 0;
      const item = updatedItems[index];
      const base = price * item.quantity;
      const dType = item.discountType || "percent";
      const dVal = item.discountValue || 0;
      const discAmt =
        dType === "percent" ? (base * dVal) / 100 : Math.min(dVal, base);

      updatedItems[index] = {
        ...item,
        price,
        discountAmount: discAmt,
        amount: base - discAmt,
      };
    } else if (field === "discountType") {
      const item = updatedItems[index];
      const base = item.price * item.quantity;
      const dVal = item.discountValue || 0;
      const discAmt =
        value === "percent" ? (base * dVal) / 100 : Math.min(dVal, base);

      updatedItems[index] = {
        ...item,
        discountType: value,
        discountAmount: discAmt,
        amount: base - discAmt,
      };
    } else if (field === "discountValue") {
      const item = updatedItems[index];
      const base = item.price * item.quantity;
      const dVal = parseFloat(value) || 0;
      const dType = item.discountType || "percent";
      const discAmt =
        dType === "percent" ? (base * dVal) / 100 : Math.min(dVal, base);

      updatedItems[index] = {
        ...item,
        discountValue: dVal,
        discountAmount: discAmt,
        amount: base - discAmt,
      };
    } else if (field === "isUrgent") {
      updatedItems[index] = { ...updatedItems[index], isUrgent: value };
    } else if (field === "sampleType") {
      updatedItems[index] = { ...updatedItems[index], sampleType: value };
    } else {
      updatedItems[index] = { ...updatedItems[index], [field]: value };
    }

    setFormData((prev) => ({
      ...prev,
      items: updatedItems,
    }));
  };

  const addReferralSource = (sourceId: string) => {
    const source = allReferralSources.find((s) => s.id === sourceId);

    if (!source) return;

    // Check if already added
    if (formData.referringDoctors.some((rd) => rd.doctorId === source.id)) {
      addToast({
        title: "Warning",
        description: "This referral source is already added.",
        color: "warning",
      });

      return;
    }

    setFormData((prev) => ({
      ...prev,
      referringDoctors: [
        ...prev.referringDoctors,
        {
          type: source.type,
          doctorId: source.id,
          doctorName: source.name,
          commissionType: "percent",
          commissionValue: source.defaultCommission || 0,
          calculatedAmount:
            ((calculations.subtotal - calculations.totalDiscount) *
              (source.defaultCommission || 0)) /
            100,
        },
      ],
    }));
  };

  const removeReferringDoctor = (index: number) => {
    setFormData((prev) => ({
      ...prev,
      referringDoctors: prev.referringDoctors.filter((_, i) => i !== index),
    }));
  };

  const updateReferringDoctor = (
    index: number,
    data: Partial<ReferringDoctor>,
  ) => {
    const newDocs = [...formData.referringDoctors];
    // Same discount-adjusted base calculateTotals() uses (subtotal minus
    // both item- and invoice-level discount) — previously used raw
    // subtotal here, which meant editing just a referring doctor's
    // commission % (without also touching items/discount, which would
    // trigger calculateTotals' recompute and silently overwrite this) left
    // calculatedAmount inflated on any invoice with a discount applied.
    const afterDiscount = calculations.subtotal - calculations.totalDiscount;

    newDocs[index] = { ...newDocs[index], ...data };

    // Handle type specific updates
    if (data.type) {
      // Reset if type changes
      newDocs[index].doctorId = "";
      newDocs[index].doctorName = "";
      newDocs[index].commissionValue = 0;
    }

    // Recalculate amount for this entry
    const entry = newDocs[index];

    if (entry.commissionType === "percent") {
      entry.calculatedAmount = (afterDiscount * entry.commissionValue) / 100;
    } else {
      entry.calculatedAmount = entry.commissionValue;
    }

    setFormData((prev) => ({
      ...prev,
      referringDoctors: newDocs,
    }));
  };

  const removeInvoiceItem = (index: number) => {
    setFormData((prev) => ({
      ...prev,
      items: prev.items.filter((_, i) => i !== index),
    }));
  };

  const handleSubmit = async () => {
    // Re-entrancy guard: setSubmitting(true) below doesn't disable the
    // submit button until React's next render, so a fast double-click can
    // otherwise slip a second call through and create a duplicate invoice.
    if (submitting) return;
    if (!clinicId || !currentUser || !billingSettings) return;

    // Validation
    if (!formData.patientName.trim() || !formData.items.length) {
      addToast({
        title: "Validation Error",
        description:
          "Please fill in patient name and add at least one test item.",
        color: "warning",
      });

      return;
    }

    const hasValidItems = formData.items.every(
      (item) =>
        item.testName.trim() &&
        item.quantity > 0 &&
        item.price >= 0 &&
        item.amount >= 0,
    );

    if (!hasValidItems) {
      addToast({
        title: "Validation Error",
        description:
          "Please ensure all invoice items have test name, quantity, price, and amount.",
        color: "warning",
      });

      return;
    }

    try {
      setSubmitting(true);

      let patientIdToUse = formData.patientId || null;

      // Auto-create new patient if not selected
      if (!patientIdToUse && formData.patientName.trim()) {
        try {
          patientIdToUse = await patientService.createPatient({
            clinicId,
            branchId,
            name: formData.patientName.trim(),
            email: formData.patientEmail.trim() || null,
            phone: formData.patientPhone.trim() || null,
            mobile: formData.patientPhone.trim() || null,
            address: formData.patientAddress.trim() || null,
            age: formData.patientAge ? parseInt(formData.patientAge) : null,
            gender:
              (formData.patientGender.trim() as "male" | "female" | "other") ||
              null,
            isActive: true,
            createdAt: new Date(),
            updatedAt: new Date(),
          });
        } catch (e) {
          console.error("Failed to auto-create patient", e);
          // Continue without a patient ID if it fails, or you could return early
        }
      } else if (patientIdToUse) {
        // Existing linked patient: backfill any details staff typed on this
        // invoice that the patient record itself is still missing (e.g. PAN,
        // age, gender never captured before), so they don't have to be
        // re-entered next time. Never overwrites a value the patient record
        // already has — only fills genuinely empty fields.
        const existingPatient =
          (await patientService.getPatientById(patientIdToUse).catch(() => null)) ||
          patients.find((p) => p.id === patientIdToUse);

        if (existingPatient) {
          const backfill: Record<string, any> = {};

          if (!existingPatient.patientPanVat && formData.patientPanVat?.trim()) {
            backfill.patientPanVat = formData.patientPanVat.trim();
          }
          if (!existingPatient.email && formData.patientEmail?.trim()) {
            backfill.email = formData.patientEmail.trim();
          }
          if (
            !existingPatient.mobile &&
            !existingPatient.phone &&
            formData.patientPhone?.trim()
          ) {
            backfill.mobile = formData.patientPhone.trim();
            backfill.phone = formData.patientPhone.trim();
          }
          if (!existingPatient.address && formData.patientAddress?.trim()) {
            backfill.address = formData.patientAddress.trim();
          }
          if (!existingPatient.age && formData.patientAge) {
            backfill.age = parseInt(formData.patientAge);
          }
          if (!existingPatient.gender && formData.patientGender?.trim()) {
            backfill.gender = formData.patientGender.trim();
          }

          if (Object.keys(backfill).length > 0) {
            try {
              await patientService.updatePatient(patientIdToUse, backfill);
            } catch (e) {
              console.error("Failed to backfill patient details", e);
            }
          }
        }
      }

      // Base billing data for both create and update
      let billingData: any = {
        clinicId,
        branchId,
        patientId: patientIdToUse,
        patientName: formData.patientName.trim(),
        patientPanVat: formData.patientPanVat?.trim() || null,
        patientEmail: formData.patientEmail.trim() || null,
        patientPhone: formData.patientPhone.trim() || null,
        patientAddress: formData.patientAddress.trim() || null,
        patientAge: formData.patientAge ? parseInt(formData.patientAge) : null,
        patientGender: formData.patientGender.trim() || null,
        invoiceDate: parseLocalDate(formData.invoiceDate),
        items: formData.items,
        subtotal: calculations.subtotal,
        discountType: formData.discountType,
        discountValue: formData.discountValue,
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
        referringDoctors: formData.referringDoctors,
        notes: formData.notes?.trim() || null,
        labReferenceNo: formData.labReferenceNo?.trim() || null,
        sampleCollectionDate: parseLocalDate(formData.sampleCollectionDate),
        expectedReportDate: parseLocalDate(formData.expectedReportDate),
        reportStatus: formData.reportStatus,
      };

      if (editingInvoiceId) {
        // Fetch fresh rather than trusting the once-loaded `billings` array
        // — a payment could have been recorded on this invoice elsewhere
        // while this edit form was open, and reading a stale paidAmount
        // here would silently revert paymentStatus/balanceAmount on submit.
        const existing =
          (await pathologyBillingService
            .getBillingById(editingInvoiceId)
            .catch(() => null)) || billings.find((b) => b.id === editingInvoiceId);
        const paidAmount = existing ? existing.paidAmount : 0;
        const balanceAmount = calculations.totalAmount - paidAmount;
        let paymentStatus = "unpaid";

        if (paidAmount >= calculations.totalAmount) {
          paymentStatus = "paid";
        } else if (paidAmount > 0) {
          paymentStatus = "partial";
        }

        billingData = {
          ...billingData,
          balanceAmount,
          paymentStatus,
        };

        await pathologyBillingService.updateBilling(
          editingInvoiceId,
          billingData,
        );
        addToast({
          title: "Success",
          description: "Pathology invoice updated successfully",
          color: "success",
        });
      } else {
        // Don't create a second invoice for the same pending order — a
        // fresh read (not the possibly-stale loaded `pendingPathologyOrders`
        // list) in case this order was already converted by another tab/
        // click since this form was opened.
        if (sourcePrescriptionId) {
          const sourceRx = await prescriptionService
            .getPrescriptionById(sourcePrescriptionId)
            .catch(() => null);

          if ((sourceRx as any)?.pathologyBillingId) {
            addToast({
              title: "Already converted",
              description:
                "This prescription's tests were already billed by another action. Refreshing the list.",
              color: "warning",
            });
            setSubmitting(false);
            await loadData();

            return;
          }
        }

        billingData = {
          ...billingData,
          invoiceNumber: "", // resolved by the Java backend; overwritten in createBilling
          status: "draft",
          paymentStatus: "unpaid",
          paidAmount: 0,
          balanceAmount: calculations.totalAmount,
          createdBy: currentUser.uid,
        };

        const created = await pathologyBillingService.createBilling(
          billingData,
        );

        if (sourcePrescriptionId) {
          try {
            await prescriptionService.updatePrescription(
              sourcePrescriptionId,
              { pathologyBillingId: created.id },
            );
          } catch (linkErr) {
            console.error(
              "Error linking invoice back to source prescription:",
              linkErr,
            );
          }
        }

        addToast({
          title: "Success",
          description: "Pathology invoice created successfully",
          color: "success",
        });
      }

      // Reset form
      setFormData({
        patientName: "",
        patientEmail: "",
        patientPhone: "",
        patientAddress: "",
        patientAge: "",
        patientGender: "",
        invoiceDate: formatLocalDate(),
        items: [],
        discountType: billingSettings?.defaultDiscountType || "percent",
        discountValue: billingSettings?.defaultDiscountValue || 0,
        referringDoctors: [],
        notes: "",
        labReferenceNo: "",
        sampleCollectionDate: formatLocalDate(),
        expectedReportDate: formatLocalDate(new Date(Date.now() + 86400000)),
        reportStatus: "pending_collection",
        applyTax: false,
      });

      // Reload billings
      await loadData();

      setEditingInvoiceId(null);
      setSourcePrescriptionId(null);

      // Switch to manage tab (or hand off to the wrapping route in
      // standalone edit mode, which doesn't render a manage tab at all)
      if (onEditComplete) {
        onEditComplete();
      } else {
        setActiveTab("manage");
      }
      invoiceModal.forceClose();
    } catch (error: any) {
      console.error("Error creating pathology invoice:", error);
      addToast({
        title: "Error",
        description:
          error?.message || "Failed to create invoice. Please try again.",
        color: "danger",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleEditInvoice = (billing: PathologyBilling) => {
    setEditingInvoiceId(billing.id);
    setSourcePrescriptionId(null);

    // Format dates to YYYY-MM-DD for inputs
    const formatDateForInput = (dateValue: any) => {
      if (!dateValue) return formatLocalDate();
      const d =
        dateValue instanceof Date
          ? dateValue
          : dateValue.toDate
            ? dateValue.toDate()
            : parseLocalDate(dateValue);

      return formatLocalDate(d);
    };

    setFormData({
      patientId: billing.patientId || undefined,
      patientName: billing.patientName,
      patientEmail: billing.patientEmail || "",
      patientPhone: billing.patientPhone || "",
      patientAddress: billing.patientAddress || "",
      patientAge: billing.patientAge ? billing.patientAge.toString() : "",
      patientGender: billing.patientGender || "",
      invoiceDate: formatDateForInput(billing.invoiceDate),
      items: [...billing.items],
      discountType: billing.discountType || "percent",
      discountValue: billing.discountValue || 0,
      referringDoctors: [...(billing.referringDoctors || [])],
      notes: billing.notes || "",
      labReferenceNo: billing.labReferenceNo || "",
      sampleCollectionDate: formatDateForInput(billing.sampleCollectionDate),
      expectedReportDate: formatDateForInput(billing.expectedReportDate),
      reportStatus: billing.reportStatus || "pending_collection",
      applyTax: (billing.taxPercentage || 0) > 0,
    });

    setActiveTab("create");
  };

  // Deep-linked edit request (e.g. "Edit Invoice" from the invoice detail page) — open it once the list has loaded, then let the parent clear the query param.
  useEffect(() => {
    if (!initialEditInvoiceId || billings.length === 0) return;
    const target = billings.find((b) => b.id === initialEditInvoiceId);

    if (target) {
      handleEditInvoice(target);
    }
    onInitialEditInvoiceConsumed?.();
  }, [initialEditInvoiceId, billings]);

  const handleCancelInvoice = async (reason: string, refundMethod?: string) => {
    if (!reasonModalBilling) return;

    setSubmitting(true);
    try {
      await pathologyBillingService.cancelBilling(
        reasonModalBilling.id!,
        reason,
        refundMethod,
      );

      const updatedBillings = await pathologyBillingService.getBillingByClinic(
        clinicId,
      );

      setBillings(updatedBillings);
      setReasonModal(null);
      setReasonModalBilling(null);
      addToast({
        title: "Success",
        description: "Invoice cancelled successfully.",
        color: "success",
      });
    } catch (err: any) {
      addToast({
        title: "Error",
        description: err.message || "Failed to cancel invoice.",
        color: "danger",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleIssueItemizedCreditNote = async (
    selection: ItemSelectionEntry[],
    reason: string,
    refundMethod?: string,
  ) => {
    if (!reasonModalBilling) return;

    setCreditNoteSubmitting(true);
    try {
      await pathologyBillingService.issueItemizedCreditNote(
        reasonModalBilling.id,
        selection,
        reason,
        currentUser?.uid || "unknown",
        refundMethod,
      );

      // Refresh billings
      const updatedBillings =
        await pathologyBillingService.getBillingByClinic(clinicId);

      setBillings(updatedBillings);
      setIsCreditNoteModalOpen(false);
      setReasonModalBilling(null);

      addToast({
        title: "Success",
        description: "Credit Note issued successfully",
        color: "success",
      });
    } catch (err: any) {
      addToast({
        title: "Error",
        description: err.message || "Failed to issue Credit Note",
        color: "danger",
      });
    } finally {
      setCreditNoteSubmitting(false);
    }
  };

  const cancelEdit = () => {
    setEditingInvoiceId(null);
    setSourcePrescriptionId(null);
    setFormData({
      patientName: "",
      patientEmail: "",
      patientPhone: "",
      patientAddress: "",
      patientAge: "",
      patientGender: "",
      invoiceDate: formatLocalDate(),
      items: [],
      discountType: billingSettings?.defaultDiscountType || "percent",
      discountValue: billingSettings?.defaultDiscountValue || 0,
      referringDoctors: [],
      notes: "",
      labReferenceNo: "",
      sampleCollectionDate: formatLocalDate(),
      expectedReportDate: formatLocalDate(new Date(Date.now() + 86400000)),
      reportStatus: "pending_collection",
      applyTax: false,
    });
    if (onEditComplete) {
      onEditComplete();
    } else {
      setActiveTab("manage");
    }
  };

  // Pre-fill the (already fully editable) Create Invoice form from a
  // pending prescription's recommended tests — staff can remove tests and
  // set a discount/tax right here before anything is created, which is the
  // only safe point to do so since createBilling syncs to IRD immediately.
  const handleCreateInvoiceFromOrder = (rx: Prescription) => {
    const pat = patients.find((p) => p.id === rx.patientId);
    const items: PathologyBillingItem[] = (rx.pathologyTests || []).map(
      (t) => ({
        id: crypto.randomUUID(),
        testId: t.testId,
        testName: t.testName,
        price: t.price || 0,
        quantity: 1,
        amount: t.price || 0,
      }),
    );

    // The doctor who ordered these tests earns a 15% commission when the
    // resulting invoice is billed — pre-filled here as an ordinary
    // referring-doctor entry (removable/editable by staff like any other)
    // rather than a separate mechanism, so it rides the existing
    // calculateTotals() recompute, createBilling/recordPayment commission
    // creation, and cancel/credit-note reversal paths unchanged. Staff
    // creating the invoice from scratch (not from a pending order) still
    // see an empty list, same as before.
    const orderingDoctor = rx.doctorId
      ? doctors.find((d) => d.id === rx.doctorId)
      : undefined;
    const autoReferringDoctors: ReferringDoctor[] = orderingDoctor
      ? [
          {
            doctorId: orderingDoctor.id,
            doctorName: orderingDoctor.name,
            commissionType: "percent",
            commissionValue: 15,
            calculatedAmount: 0, // corrected by calculateTotals() below
            type: "doctor",
          },
        ]
      : [];

    setEditingInvoiceId(null);
    setSourcePrescriptionId(rx.id);
    setFormData({
      patientId: pat?.id,
      patientName: pat?.name || "",
      patientPanVat: pat?.patientPanVat || "",
      patientEmail: pat?.email || "",
      patientPhone: pat?.mobile || pat?.phone || "",
      patientAddress: pat?.address || "",
      patientAge: pat?.age?.toString() || "",
      patientGender: pat?.gender || "",
      invoiceDate: formatLocalDate(),
      items,
      discountType: billingSettings?.defaultDiscountType || "percent",
      discountValue: billingSettings?.defaultDiscountValue || 0,
      referringDoctors: autoReferringDoctors,
      notes: "Prescribed via Clinical Consultation",
      labReferenceNo: "",
      sampleCollectionDate: formatLocalDate(),
      expectedReportDate: formatLocalDate(new Date(Date.now() + 86400000)),
      reportStatus: "pending_collection",
      applyTax: false,
    });
    setActiveTab("create");
  };

  const handleSaveTaxSettings = async () => {
    if (!clinicId || !currentUser) return;
    setIsSavingTaxSettings(true);
    try {
      await pathologyBillingService.updateBillingSettings(
        clinicId,
        taxSettingsForm,
        currentUser.uid,
      );
      const updated =
        await pathologyBillingService.getBillingSettings(clinicId);

      if (updated) setBillingSettings(updated);
      addToast({
        title: "Success",
        description: "Tax settings saved",
        color: "success",
      });
    } catch (e: any) {
      addToast({
        title: "Error",
        description: e.message || "Failed to save tax settings",
        color: "danger",
      });
    } finally {
      setIsSavingTaxSettings(false);
    }
  };

  const handlePaymentOpen = (billing: PathologyBilling) => {
    paymentKey.reset();
    setSelectedBillingForPayment(billing);
    setPaymentForm({
      amount: Math.round(billing.balanceAmount).toString(),
      method: getLastPaymentMethod(
        billingSettings?.defaultPaymentMethod || "cash",
      ),
      reference: "",
      notes: "",
    });
    paymentModal.open();
  };

  const handlePaymentSubmit = async () => {
    if (!selectedBillingForPayment || !clinicId) return;

    const amount = parseFloat(paymentForm.amount);

    if (isNaN(amount) || amount <= 0) {
      addToast({
        title: "Validation Error",
        description: "Please enter a valid payment amount",
        color: "warning",
      });

      return;
    }

    // Rounded to match what's actually shown/pre-filled in this form (the
    // input defaults to Math.round(balanceAmount)) — comparing against the
    // raw, unrounded balance (e.g. 813.6 from tax math) would reject the
    // form's own default amount (814) as "excessive".
    const roundedBalance = Math.round(selectedBillingForPayment.balanceAmount);

    if (amount > roundedBalance) {
      addToast({
        title: "Validation Error",
        description: `Payment amount cannot exceed the balance amount (${roundedBalance.toLocaleString()})`,
        color: "warning",
      });

      return;
    }

    try {
      setPaymentProcessing(true);

      await pathologyBillingService.recordPayment(
        selectedBillingForPayment.id,
        amount,
        paymentForm.method,
        paymentForm.reference || undefined,
        paymentForm.notes || undefined,
        currentUser.uid,
        0,
        { idempotencyKey: paymentKey.next() },
      );
      paymentKey.reset();

      setLastPaymentMethod(paymentForm.method);
      addToast({
        title: "Payment Recorded",
        description: `Payment of ${Math.round(amount).toLocaleString()} has been recorded successfully.`,
        color: "success",
      });

      // Reload billings
      const updatedBillings = await pathologyBillingService.getBillingByClinic(
        clinicId,
      );

      setBillings(updatedBillings);

      // Close payment modal
      paymentModal.forceClose();
      setSelectedBillingForPayment(null);
      setPaymentForm({
        amount: "",
        method: getLastPaymentMethod("cash"),
        reference: "",
        notes: "",
      });
    } catch (error: any) {
      console.error("Error recording payment:", error);
      addToast({
        title: "Error",
        description: error?.message || "Failed to record payment. Please try again.",
        color: "danger",
      });
    } finally {
      setPaymentProcessing(false);
    }
  };

  const handleFinalize = async (billing: PathologyBilling) => {
    if (!currentUser) return;

    try {
      setSubmitting(true);
      await pathologyBillingService.finalizeInvoice(
        billing.id,
        currentUser.uid,
      );

      addToast({
        title: "Invoice Finalized",
        description:
          "Incentive details have been synced to referral profiles.",
        color: "success",
      });

      // Reload data
      await loadData();
    } catch (error: any) {
      console.error("Error finalizing invoice:", error);
      addToast({
        title: "Error",
        description: error?.message || "Failed to finalize invoice.",
        color: "danger",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const getPaymentStatusColor = (status: string) => {
    switch (status) {
      case "paid":
        return "success";
      case "partial":
        return "warning";
      case "unpaid":
        return "danger";
      default:
        return "default";
    }
  };

  const getPaymentStatusIcon = (status: string) => {
    switch (status) {
      case "paid":
        return IoCheckmark;
      case "partial":
        return IoTime;
      case "unpaid":
        return IoClose;
      default:
        return IoTime;
    }
  };

  const searchedBillings = useMemo(() => {
    if (!searchQuery.trim()) return billings;
    const query = searchQuery.toLowerCase();

    return billings.filter(
      (billing) =>
        billing.invoiceNumber.toLowerCase().includes(query) ||
        billing.patientName.toLowerCase().includes(query) ||
        (billing.patientPhone &&
          billing.patientPhone.toLowerCase().includes(query)),
    );
  }, [billings, searchQuery]);

  const [dateRangeFilter, setDateRangeFilter] =
    useState<DateRangeFilter>("all");
  // Local state seeded from the deep-linked prop (not read directly) so the
  // preset buttons below have something to clear — otherwise a date-locked
  // deep link would outrank every preset click with no way to escape it.
  const [exactDateFilter, setExactDateFilter] = useState(initialDateFilter);
  const [sortField, setSortField] = useState<"date" | "amount" | null>(null);
  const [sortDir, setSortDir] = useState<SortDirection>("desc");

  const dateFilteredBillings = useMemo(
    () =>
      searchedBillings.filter((b) =>
        exactDateFilter
          ? isOnExactDate(b.invoiceDate, exactDateFilter)
          : isWithinDateRange(b.invoiceDate, dateRangeFilter),
      ),
    [searchedBillings, dateRangeFilter, exactDateFilter],
  );

  const filteredBillings = useMemo(() => {
    if (!sortField) return dateFilteredBillings;

    return [...dateFilteredBillings].sort((a, b) => {
      const diff =
        sortField === "date"
          ? new Date(a.invoiceDate).getTime() -
            new Date(b.invoiceDate).getTime()
          : a.totalAmount - b.totalAmount;

      return sortDir === "asc" ? diff : -diff;
    });
  }, [dateFilteredBillings, sortField, sortDir]);

  const toggleSort = (field: "date" | "amount") => {
    if (sortField === field) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortDir("desc");
    }
  };

  const formatCurrency = (amount: number) => {
    return `NPR ${Math.round(amount).toLocaleString()}`;
  };

  const getAvailablePaymentMethods = () => {
    if (!billingSettings?.paymentMethods) return [];

    return billingSettings.paymentMethods.filter((method) => method.isEnabled);
  };

  const handlePrint = (billing: PathologyBilling) => {
    if (!billing) return;

    // 0 = original, N = the Nth reprint (IRD requires reprints numbered "Copy of Original – N")
    const copyNumber = billing.printCount || 0;

    // Update print count in background
    pathologyBillingService
      .updateBilling(billing.id, {
        printCount: (billing.printCount || 0) + 1,
      })
      .catch(console.error);

    // Mirror into the MySQL Schedule 5 ledger too — best-effort, never
    // blocks the print itself.
    if ((billing as any).javaInvoiceId) {
      billingApi.recordPrint((billing as any).javaInvoiceId).catch(console.error);
    }

    const printedByText = userData
      ? `${userData.displayName} (${userData.role})`
      : "";

    const printContent = generateInvoiceHTML(
      billing,
      selectedPrintFormat,
      clinic,
      layoutConfig,
      copyNumber,
      printedByText,
    );

    printHtmlViaIframe(printContent);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <p className="text-text-muted">Loading billing data...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="bg-surface border border-border-base rounded overflow-hidden">
        {/* Tab Strip — hidden in standalone edit-route mode, where only the
            create/edit form below is relevant */}
        {!hideTabBar && (
          <div className="flex border-b border-border-base bg-surface-2/50">
            {[
              // "Create" only appears while editing an existing invoice; a new
              // one is raised at the Billing Counter.
              ...(editingInvoiceId
                ? [
                    {
                      id: "create",
                      label: "Edit Invoice",
                      icon: <IoAddOutline className="w-4 h-4" />,
                    },
                  ]
                : []),
              {
                id: "orders",
                label: `Pending Orders${pendingPathologyOrders.length ? ` (${pendingPathologyOrders.length})` : ""}`,
                icon: <IoTime className="w-4 h-4" />,
              },
              {
                id: "manage",
                label: "Manage Invoices",
                icon: <IoReceiptOutline className="w-4 h-4" />,
              },
              {
                id: "settings",
                label: "Settings",
                icon: <IoSettingsOutline className="w-4 h-4" />,
              },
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
            {/* A new pathology invoice is raised at the Billing Counter, which
                bills lab tests alongside the consultation and any medicines on
                one invoice with one IRD number. This tab keeps the list,
                payments, credit notes and settings. */}
            {!editingInvoiceId && (
              <div className="ml-auto flex items-center pr-3">
                <Button
                  color="primary"
                  size="sm"
                  onClick={() => navigate("/dashboard/billing-counter")}
                >
                  <IoAddOutline className="w-4 h-4 mr-1" />
                  New Invoice
                </Button>
              </div>
            )}
          </div>
        )}

        {/* Create Invoice Tab */}
        {activeTab === "create" && (
          <div className="p-5 flex flex-col gap-6">
            {editingInvoiceId &&
              (() => {
                const editingBilling = billings.find(
                  (b) => b.id === editingInvoiceId,
                );

                return editingBilling &&
                  (editingBilling.irdSynced ||
                    editingBilling.status === "finalized") ? (
                  <div className="bg-amber-50 border border-amber-200 rounded px-4 py-3 text-[13px] text-amber-800">
                    <strong>
                      This invoice has already been finalized
                      {editingBilling.irdSynced ? " and synced to IRD" : ""}.
                    </strong>{" "}
                    Per IRD compliance rules, nothing on this invoice can be
                    changed here anymore — not the amounts, and not
                    patient/doctor/date details either. The system will block
                    the save. To correct a finalized invoice, issue a Credit
                    Note instead.
                  </div>
                ) : null;
              })()}
            {/* Patient Information */}
            <div>
              <h3 className="text-[14px] font-semibold text-primary mb-3">
                Patient Information
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="lg:col-span-2 flex flex-col gap-1 relative">
                  <label className="text-[12px] font-medium text-text-muted">
                    Patient Name <span className="text-red-500">*</span>
                  </label>
                  <PatientSearchBox
                    patients={patients}
                    value={formData.patientName}
                    onChange={(v) => {
                      setFormData((prev) => ({
                        ...prev,
                        patientName: v,
                        patientId: undefined,
                      }));
                      setSelectedPatientOtherDue(0);
                    }}
                    onSelect={(p) => {
                      setFormData((prev) => ({
                        ...prev,
                        patientId: p.id,
                        patientName: p.name,
                        patientPanVat: p.patientPanVat || "",
                        patientPhone: p.mobile || p.phone || "",
                        patientEmail: p.email || "",
                        patientAddress: p.address || "",
                        patientAge: p.age?.toString() || "",
                        patientGender: p.gender || "",
                      }));
                      getPatientOutstandingSummary(p.id, clinicId)
                        .then((summary) =>
                          setSelectedPatientOtherDue(
                            summary.appointmentDue + summary.pharmacyDue,
                          ),
                        )
                        .catch(() => setSelectedPatientOtherDue(0));
                    }}
                  />
                  {selectedPatientOtherDue > 0 && (
                    <p className="text-[11px] text-saffron-600 italic mt-1">
                      This patient has {formatCurrency(selectedPatientOtherDue)}{" "}
                      due in Appointment Billing/Pharmacy.
                    </p>
                  )}
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-[12px] font-medium text-text-muted">
                    Phone
                  </label>
                  <input
                    className="h-9 px-2.5 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/20 text-text-main"
                    placeholder="Phone"
                    value={formData.patientPhone}
                    onChange={(e) =>
                      setFormData((p) => ({
                        ...p,
                        patientPhone: e.target.value,
                      }))
                    }
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-[12px] font-medium text-text-muted">
                    PAN/VAT (Optional)
                  </label>
                  <input
                    className="h-9 px-2.5 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/20 text-text-main"
                    placeholder="PAN/VAT"
                    value={formData.patientPanVat || ""}
                    onChange={(e) =>
                      setFormData((p) => ({
                        ...p,
                        patientPanVat: e.target.value,
                      }))
                    }
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-[12px] font-medium text-text-muted">
                    Email
                  </label>
                  <input
                    className="h-9 px-2.5 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/20 text-text-main"
                    placeholder="Email"
                    type="email"
                    value={formData.patientEmail}
                    onChange={(e) =>
                      setFormData((p) => ({
                        ...p,
                        patientEmail: e.target.value,
                      }))
                    }
                  />
                </div>
                <div className="lg:col-span-2 flex flex-col gap-1">
                  <label className="text-[12px] font-medium text-text-muted">
                    Address
                  </label>
                  <input
                    className="h-9 px-2.5 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/20 text-text-main"
                    placeholder="Address"
                    value={formData.patientAddress}
                    onChange={(e) =>
                      setFormData((p) => ({
                        ...p,
                        patientAddress: e.target.value,
                      }))
                    }
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-[12px] font-medium text-text-muted">
                    Age
                  </label>
                  <input
                    className="h-9 px-2.5 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/20 text-text-main"
                    placeholder="Age"
                    type="number"
                    value={formData.patientAge}
                    onChange={(e) =>
                      setFormData((p) => ({ ...p, patientAge: e.target.value }))
                    }
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-[12px] font-medium text-text-muted">
                    Gender
                  </label>
                  <select
                    className="h-9 px-2.5 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/20 text-text-main"
                    value={formData.patientGender}
                    onChange={(e) =>
                      setFormData((p) => ({
                        ...p,
                        patientGender: e.target.value,
                      }))
                    }
                  >
                    <option value="">Select</option>
                    <option value="male">Male</option>
                    <option value="female">Female</option>
                    <option value="other">Other</option>
                  </select>
                </div>
              </div>
            </div>
            <div className="border-t border-border-base" />

            {/* Lab Tracking & Reporting */}
            <div>
              <h3 className="text-[14px] font-semibold text-primary mb-3">
                Lab Tracking &amp; Reporting
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <div className="flex flex-col gap-1">
                  <label className="text-[12px] font-medium text-text-muted">
                    Lab Ref No
                  </label>
                  <input
                    className="h-9 px-2.5 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/20 text-text-main"
                    placeholder="e.g. LAB-1001"
                    value={formData.labReferenceNo || ""}
                    onChange={(e) =>
                      setFormData((p) => ({
                        ...p,
                        labReferenceNo: e.target.value,
                      }))
                    }
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-[12px] font-medium text-text-muted">
                    Invoice Date <span className="text-red-500">*</span>
                  </label>
                  <input
                    className="h-9 px-2.5 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/20 text-text-main"
                    type="date"
                    value={formData.invoiceDate}
                    onChange={(e) =>
                      setFormData((p) => ({
                        ...p,
                        invoiceDate: e.target.value,
                      }))
                    }
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-[12px] font-medium text-text-muted">
                    Collection Date
                  </label>
                  <input
                    className="h-9 px-2.5 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/20 text-text-main"
                    type="date"
                    value={formData.sampleCollectionDate}
                    onChange={(e) =>
                      setFormData((p) => ({
                        ...p,
                        sampleCollectionDate: e.target.value,
                      }))
                    }
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-[12px] font-medium text-text-muted">
                    Expected Delivery
                  </label>
                  <input
                    className="h-9 px-2.5 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/20 text-text-main"
                    type="date"
                    value={formData.expectedReportDate}
                    onChange={(e) =>
                      setFormData((p) => ({
                        ...p,
                        expectedReportDate: e.target.value,
                      }))
                    }
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-[12px] font-medium text-text-muted">
                    Report Status
                  </label>
                  <select
                    className="h-9 px-2.5 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/20 text-text-main"
                    value={formData.reportStatus}
                    onChange={(e) =>
                      setFormData((p) => ({
                        ...p,
                        reportStatus: e.target.value as any,
                      }))
                    }
                  >
                    <option value="pending_collection">
                      Pending Collection
                    </option>
                    <option value="collected">Sample Collected</option>
                    <option value="in_lab">In Laboratory</option>
                    <option value="partially_ready">Partially Ready</option>
                    <option value="ready">Report Ready</option>
                    <option value="delivered">Delivered</option>
                  </select>
                </div>
              </div>
            </div>
            <div className="border-t border-border-base" />

            {/* Test Items */}
            <div>
              <div className="flex justify-between items-center mb-3">
                <h3 className="text-[14px] font-semibold text-primary">
                  Test Items
                </h3>
                <Button
                  color="primary"
                  size="sm"
                  startContent={<IoAddOutline />}
                  onPress={addInvoiceItem}
                >
                  Add Test
                </Button>
              </div>

              {formData.items.length > 0 ? (
                <div className="space-y-2">
                  <datalist id="test-catalog-list">
                    {testCatalog.map((t) => (
                      <option key={t.id} value={t.name}>
                        {t.type}
                      </option>
                    ))}
                  </datalist>
                  <datalist id="test-types-list">
                    {testTypes.map((t) => (
                      <option key={t.id} value={t.name} />
                    ))}
                  </datalist>

                  {/* Header row */}
                  <div className="hidden md:grid grid-cols-[3.5fr_1.2fr_0.5fr_1fr_0.75fr_1fr_1fr_0.75fr_1.2fr_auto] gap-3 px-3 pb-2 items-center">
                    <div className="text-[11px] font-bold text-text-muted uppercase tracking-wider">
                      Test Name
                    </div>
                    <div className="text-[11px] font-bold text-text-muted uppercase tracking-wider">
                      Sample
                    </div>
                    <div className="text-[11px] font-bold text-text-muted uppercase tracking-wider text-center">
                      Urgent
                    </div>
                    <div className="text-[11px] font-bold text-text-muted uppercase tracking-wider">
                      Price
                    </div>
                    <div className="text-[11px] font-bold text-text-muted uppercase tracking-wider">
                      Qty
                    </div>
                    <div className="text-[11px] font-bold text-text-muted uppercase tracking-wider">
                      Disc. Type
                    </div>
                    <div className="text-[11px] font-bold text-text-muted uppercase tracking-wider">
                      Disc. Val
                    </div>
                    <div className="text-[11px] font-bold text-text-muted uppercase tracking-wider">
                      Tax %
                    </div>
                    <div className="text-[11px] font-bold text-text-muted uppercase tracking-wider">
                      Amount
                    </div>
                    <div className="w-[32px]" />
                  </div>

                  {formData.items.map((item, index) => {
                    // A test type whose own catalog entry defines a tax
                    // status is legally mandated, not a staff convenience —
                    // it stays taxed (or exempt) exactly as catalogued no
                    // matter what the invoice-level "Apply Tax" toggle says.
                    // Only an item with no such catalog mandate is actually
                    // governed by that toggle.
                    const catalogMatch = testTypes.find(
                      (tt) => tt.name.toLowerCase() === item.testName.toLowerCase(),
                    );
                    const isCatalogTaxLocked =
                      catalogMatch?.isTaxable !== undefined;

                    return (
                    <div
                      key={item.id}
                      className="grid grid-cols-1 md:grid-cols-[3.5fr_1.2fr_0.5fr_1fr_0.75fr_1fr_1fr_0.75fr_1.2fr_auto] gap-3 items-center p-3 md:p-1.5 border border-border-base rounded-lg md:border-transparent md:rounded-none md:border-b md:border-border-base/50 md:bg-transparent bg-surface-2/20"
                    >
                      <div>
                        <label className="md:hidden text-[11px] font-bold text-text-muted uppercase tracking-wider mb-1 block">
                          Test Name
                        </label>
                        <input
                          className="w-full h-9 px-2.5 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary text-text-main"
                          list="test-types-list"
                          placeholder="Select Test"
                          value={item.testName}
                          onChange={(e) =>
                            updateInvoiceItem(index, "testName", e.target.value)
                          }
                        />
                        {/* HS Code doesn't apply to services at all (VAT
                            Rules 2053 r.17 — goods/imports only), so a lab
                            test correctly has none here. Shown read-only
                            from the matched Test Type's catalog entry in
                            case staff ever do set one. */}
                        <p className="text-[10.5px] mt-0.5 text-text-muted">
                          HS Code: {item.hsCode || "-"}
                        </p>
                      </div>
                      <div>
                        <label className="md:hidden text-[11px] font-bold text-text-muted uppercase tracking-wider mb-1 block">
                          Sample
                        </label>
                        <select
                          className="w-full h-9 px-2 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary text-text-main"
                          value={item.sampleType || ""}
                          onChange={(e) =>
                            updateInvoiceItem(
                              index,
                              "sampleType",
                              e.target.value,
                            )
                          }
                        >
                          <option value="">Select</option>
                          <option value="Blood">Blood</option>
                          <option value="Urine">Urine</option>
                          <option value="Stool">Stool</option>
                          <option value="Swab">Swab</option>
                          <option value="Sputum">Sputum</option>
                          <option value="Other">Other</option>
                        </select>
                      </div>
                      <div className="flex flex-col items-start md:items-center">
                        <label className="md:hidden text-[11px] font-bold text-text-muted uppercase tracking-wider mb-1 block">
                          Urgent
                        </label>
                        <input
                          checked={item.isUrgent}
                          className="w-4 h-4 cursor-pointer accent-primary"
                          type="checkbox"
                          onChange={(e) =>
                            updateInvoiceItem(
                              index,
                              "isUrgent",
                              e.target.checked,
                            )
                          }
                        />
                      </div>
                      <div>
                        <label className="md:hidden text-[11px] font-bold text-text-muted uppercase tracking-wider mb-1 block">
                          Price
                        </label>
                        <input
                          className="w-full h-9 px-2.5 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary text-text-main"
                          placeholder="0"
                          type="number"
                          value={item.price}
                          onChange={(e) =>
                            updateInvoiceItem(
                              index,
                              "price",
                              parseFloat(e.target.value) || 0,
                            )
                          }
                        />
                      </div>
                      <div>
                        <label className="md:hidden text-[11px] font-bold text-text-muted uppercase tracking-wider mb-1 block">
                          Qty
                        </label>
                        <input
                          className="w-full h-9 px-2.5 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary text-text-main"
                          min={1}
                          placeholder="1"
                          type="number"
                          value={item.quantity}
                          onChange={(e) =>
                            updateInvoiceItem(
                              index,
                              "quantity",
                              parseInt(e.target.value, 10) || 1,
                            )
                          }
                        />
                      </div>
                      <div>
                        <label className="md:hidden text-[11px] font-bold text-text-muted uppercase tracking-wider mb-1 block">
                          Disc. Type
                        </label>
                        <select
                          className="w-full h-9 px-2 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary text-text-main"
                          value={item.discountType || "percent"}
                          onChange={(e) =>
                            updateInvoiceItem(
                              index,
                              "discountType",
                              e.target.value,
                            )
                          }
                        >
                          <option value="percent">%</option>
                          <option value="flat">Flat</option>
                        </select>
                      </div>
                      <div>
                        <label className="md:hidden text-[11px] font-bold text-text-muted uppercase tracking-wider mb-1 block">
                          Disc. Val
                        </label>
                        <input
                          className="w-full h-9 px-2.5 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary text-text-main"
                          min={0}
                          placeholder="0"
                          type="number"
                          value={item.discountValue || ""}
                          onChange={(e) =>
                            updateInvoiceItem(
                              index,
                              "discountValue",
                              parseFloat(e.target.value) || 0,
                            )
                          }
                        />
                      </div>
                      <div>
                        <label className="text-[11px] font-bold text-text-muted uppercase tracking-wider mb-1 flex items-center gap-1">
                          <input
                            checked={
                              isCatalogTaxLocked
                                ? catalogMatch!.isTaxable === true
                                : formData.applyTax && item.isTaxable !== false
                            }
                            className="w-3 h-3 cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-60"
                            disabled={isCatalogTaxLocked || !formData.applyTax}
                            title={
                              isCatalogTaxLocked
                                ? "Fixed by this test's catalog (Test Price) tax setting — not affected by Apply Tax"
                                : "Whether this test is taxable, when Apply Tax is on"
                            }
                            type="checkbox"
                            onChange={(e) =>
                              updateInvoiceItem(
                                index,
                                "isTaxable",
                                e.target.checked,
                              )
                            }
                          />
                          <span className="md:hidden">Taxable · </span>Tax %
                          {isCatalogTaxLocked && (
                            <IoLockClosedOutline className="w-2.5 h-2.5 text-text-muted" />
                          )}
                        </label>
                        <input
                          className="w-full h-9 px-2.5 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary text-text-main disabled:opacity-50"
                          disabled={
                            isCatalogTaxLocked ||
                            !formData.applyTax ||
                            item.isTaxable === false
                          }
                          max={100}
                          min={0}
                          placeholder="0"
                          type="number"
                          value={
                            isCatalogTaxLocked
                              ? (catalogMatch!.taxRate ??
                                billingSettings?.defaultTaxPercentage ??
                                0)
                              : (item.taxRate ??
                                billingSettings?.defaultTaxPercentage ??
                                0)
                          }
                          onChange={(e) => {
                            const n = parseFloat(e.target.value);

                            updateInvoiceItem(
                              index,
                              "taxRate",
                              Math.min(100, Math.max(0, isNaN(n) ? 0 : n)),
                            );
                          }}
                        />
                      </div>
                      <div>
                        <label className="md:hidden text-[11px] font-bold text-text-muted uppercase tracking-wider mb-1 block">
                          Amount
                        </label>
                        <div className="w-full h-9 flex items-center px-2.5 border border-border-base/50 rounded bg-surface-2 text-[12.5px] font-semibold text-text-main">
                          {item.amount.toFixed(0)}
                        </div>
                      </div>
                      <div className="flex justify-end md:justify-center items-center">
                        <Button
                          isIconOnly
                          color="danger"
                          size="sm"
                          variant="light"
                          onPress={() => removeInvoiceItem(index)}
                        >
                          <IoTrashOutline className="text-[16px]" />
                        </Button>
                      </div>
                    </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-default-500 text-sm">
                  No items added yet. Click "Add Test" to add items.
                </p>
              )}
            </div>

            {/* Referral Source Section */}
            <div className="space-y-3">
              <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-3 py-2 border-b border-default-100">
                <div>
                  <h3 className="text-[13px] font-bold text-default-800">
                    Referral Sources
                  </h3>
                  <p className="text-xs text-default-500">
                    Search and add doctors or partners for this invoice
                  </p>
                </div>
                <div className="w-full md:w-80">
                  <Autocomplete
                    aria-label="Add Referral Source"
                    classNames={{
                      base: "max-w-full",
                    }}
                    placeholder="Search source..."
                    radius="lg"
                    size="sm"
                    startContent={
                      <IoSearchOutline className="text-default-400" />
                    }
                    variant="flat"
                    onSelectionChange={(key) => {
                      if (key) addReferralSource(key.toString());
                    }}
                  >
                    {allReferralSources.map((source) => (
                      <AutocompleteItem
                        key={source.id}
                        startContent={
                          <div
                            className={`p-1 rounded-md ${source.type === "doctor" ? "bg-primary-50" : "bg-secondary-50"}`}
                          >
                            {source.icon}
                          </div>
                        }
                        textValue={source.name}
                      >
                        <div className="flex flex-col">
                          <span className="text-sm font-medium">
                            {source.name}
                          </span>
                          <span className="text-xs text-default-400 capitalize">
                            {source.type}
                          </span>
                        </div>
                      </AutocompleteItem>
                    ))}
                  </Autocomplete>
                </div>
              </div>

              {formData.referringDoctors.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-4 bg-surface-2/50 rounded-xl border-2 border-dashed border-border-base transition-all hover:bg-surface-2">
                  <div className="p-2 rounded-full bg-surface shadow-sm mb-2">
                    <IoMedkitOutline className="text-xl text-primary/60" />
                  </div>
                  <p className="text-sm font-medium text-default-600">
                    No referral sources added yet
                  </p>
                  <p className="text-xs text-default-400 mt-1">
                    Use the search bar above to add doctors or partners
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {formData.referringDoctors.map((refDoc, index) => {
                    const sourceInfo = allReferralSources.find(
                      (s) => s.id === refDoc.doctorId,
                    );

                    return (
                      <div
                        key={index}
                        className="bg-surface border border-border-base rounded-lg p-2 transition-all hover:shadow-sm group"
                      >
                        <div className="grid grid-cols-12 gap-4 items-center">
                          {/* Left: Info */}
                          <div className="col-span-12 md:col-span-4 flex items-center gap-3">
                            <div
                              className={`p-2.5 rounded-xl ${refDoc.type === "doctor" ? "bg-primary-50 text-primary" : "bg-secondary-50 text-secondary"}`}
                            >
                              {refDoc.type === "doctor" ? (
                                <IoMedkitOutline size={20} />
                              ) : (
                                <IoBusinessOutline size={20} />
                              )}
                            </div>
                            <div className="overflow-hidden">
                              <p className="font-bold text-default-800 truncate">
                                {refDoc.doctorName}
                              </p>
                              <span
                                className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded-full ${refDoc.type === "doctor" ? "bg-primary-100 text-primary-700" : "bg-secondary-100 text-secondary-700"}`}
                              >
                                {refDoc.type}
                              </span>
                            </div>
                          </div>

                          {/* Middle: Controls */}
                          <div className="col-span-12 md:col-span-7 flex flex-wrap items-center gap-3">
                            <div className="flex items-center gap-2 bg-surface-2 p-1.5 rounded-lg border border-border-base/50">
                              <Select
                                aria-label="Incentive Type"
                                className="w-28"
                                selectedKeys={[refDoc.commissionType]}
                                size="sm"
                                variant="flat"
                                onSelectionChange={(keys) => {
                                  const type = Array.from(keys)[0] as
                                    | "percent"
                                    | "flat";

                                  updateReferringDoctor(index, {
                                    commissionType: type,
                                  });
                                }}
                              >
                                <SelectItem key="percent" textValue="% Percent">
                                  % Percent
                                </SelectItem>
                                <SelectItem key="flat" textValue="NPR Flat">
                                  NPR Flat
                                </SelectItem>
                              </Select>
                              <Input
                                aria-label="Incentive Value"
                                className="w-20"
                                size="sm"
                                type="number"
                                value={refDoc.commissionValue.toString()}
                                variant="flat"
                                onValueChange={(val) =>
                                  updateReferringDoctor(index, {
                                    commissionValue: parseFloat(val) || 0,
                                  })
                                }
                              />
                            </div>

                            <div className="flex flex-col">
                              <span className="text-[10px] text-default-400 font-bold uppercase tracking-wider">
                                Estimated Earned
                              </span>
                              <span className="text-md font-black text-primary">
                                {Math.round(
                                  refDoc.calculatedAmount,
                                ).toLocaleString()}
                              </span>
                            </div>
                          </div>

                          {/* Right: Action */}
                          <div className="col-span-12 md:col-span-1 flex justify-end">
                            <Button
                              isIconOnly
                              className="opacity-0 group-hover:opacity-100 transition-opacity rounded-lg"
                              color="danger"
                              size="sm"
                              variant="light"
                              onPress={() => removeReferringDoctor(index)}
                            >
                              <IoTrashOutline className="w-5 h-5" />
                            </Button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 border-t border-border-base pt-4">
              <div className="space-y-3">
                <h3 className="text-[14px] font-semibold text-primary">
                  Invoice Discount &amp; Notes
                </h3>
                <div className="flex gap-3">
                  <div className="flex flex-col gap-1 flex-1">
                    <label className="text-[12px] font-medium text-text-muted">
                      Discount Type
                    </label>
                    <select
                      className="h-9 px-2.5 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary text-text-main"
                      value={formData.discountType}
                      onChange={(e) =>
                        setFormData((p) => ({
                          ...p,
                          discountType: e.target.value as "percent" | "flat",
                        }))
                      }
                    >
                      <option value="percent">Percentage (%)</option>
                      <option value="flat">Flat Amount (NPR)</option>
                    </select>
                  </div>
                  <div className="flex flex-col gap-1 flex-1">
                    <label className="text-[12px] font-medium text-text-muted">
                      Discount Value
                    </label>
                    <input
                      className="h-9 px-2.5 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary text-text-main"
                      min={0}
                      placeholder="0"
                      type="number"
                      value={formData.discountValue}
                      onChange={(e) =>
                        setFormData((p) => ({
                          ...p,
                          discountValue: parseFloat(e.target.value) || 0,
                        }))
                      }
                    />
                  </div>
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-[12px] font-medium text-text-muted">
                    Notes
                  </label>
                  <textarea
                    className="px-2.5 py-2 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary text-text-main resize-none"
                    placeholder="Additional notes (optional)"
                    rows={2}
                    value={formData.notes}
                    onChange={(e) =>
                      setFormData((p) => ({ ...p, notes: e.target.value }))
                    }
                  />
                </div>
              </div>

              <div className="bg-surface-2/30 p-3 rounded-lg border border-border-base">
                <p className="text-[12px] font-bold text-text-muted uppercase tracking-wider mb-2">
                  Summary
                </p>
                <div className="space-y-1">
                  <div className="flex justify-between text-[13px] text-text-muted">
                    <span>Subtotal:</span>
                    <span className="font-medium">
                      {formatCurrency(calculations.subtotal)}
                    </span>
                  </div>
                  {calculations.itemDiscountAmount > 0 && (
                    <div className="flex justify-between text-[13px] text-danger-500">
                      <span>Item Discount:</span>
                      <span>
                        - {formatCurrency(calculations.itemDiscountAmount)}
                      </span>
                    </div>
                  )}
                  {calculations.mainDiscountAmount > 0 && (
                    <div className="flex justify-between text-[13px] text-danger-500">
                      <span>Invoice Discount:</span>
                      <span>
                        - {formatCurrency(calculations.mainDiscountAmount)}
                      </span>
                    </div>
                  )}
                  {calculations.totalDiscount > 0 && (
                    <div className="flex justify-between text-[13px] font-semibold text-danger-600 border-t border-border-base/50 pt-1">
                      <span>Total Discount:</span>
                      <span>
                        - {formatCurrency(calculations.totalDiscount)}
                      </span>
                    </div>
                  )}
                  <label className="flex items-center justify-between gap-2 text-[13px] text-text-muted cursor-pointer pt-0.5">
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
                      Apply {billingSettings?.taxLabel || "VAT"} (
                      {billingSettings?.defaultTaxPercentage || 0}%)
                    </span>
                    {calculations.taxAmount > 0 && (
                      <span>{formatCurrency(calculations.taxAmount)}</span>
                    )}
                  </label>
                  {!formData.applyTax && calculations.taxAmount > 0 && (
                    <p className="text-[11px] text-text-muted/80 -mt-1 pl-0.5">
                      One or more tests are taxable per their catalog price
                      setting, so {billingSettings?.taxLabel || "VAT"} still
                      applies to those lines (marked{" "}
                      <IoLockClosedOutline className="inline w-2.5 h-2.5" />{" "}
                      above) even with this switched off.
                    </p>
                  )}
                  <div className="flex justify-between text-[16px] font-black text-primary border-t border-primary/20 pt-1 mt-1">
                    <span>Total:</span>
                    <span>{formatCurrency(calculations.totalAmount)}</span>
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-3">
                  {editingInvoiceId && (
                    <Button
                      className="w-full md:w-auto px-6 font-medium"
                      color="default"
                      size="md"
                      variant="flat"
                      onPress={cancelEdit}
                    >
                      Cancel
                    </Button>
                  )}
                  <Button
                    className="w-full md:w-auto px-10 font-bold"
                    color="primary"
                    isDisabled={
                      !formData.patientName.trim() ||
                      formData.items.length === 0
                    }
                    isLoading={submitting}
                    size="md"
                    onPress={handleSubmit}
                  >
                    {editingInvoiceId ? "Update Invoice" : "Create Invoice"}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Pending Orders Tab — doctor-recommended pathology tests awaiting
            an invoice. No invoice/IRD sync happens until staff act here. */}
        {!hideTabBar && activeTab === "orders" && (
          <div className="p-5 space-y-4">
            {pendingPathologyOrders.length === 0 ? (
              <div className="text-center py-10 text-[13px] text-text-muted">
                No pathology tests are waiting to be invoiced.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <Table aria-label="Pending pathology orders" removeWrapper>
                  <TableHeader>
                    <TableColumn>PATIENT</TableColumn>
                    <TableColumn>DOCTOR</TableColumn>
                    <TableColumn>DATE</TableColumn>
                    <TableColumn>TESTS</TableColumn>
                    <TableColumn> </TableColumn>
                  </TableHeader>
                  <TableBody>
                    {pendingPathologyOrders.map((rx) => {
                      const pat = patients.find((p) => p.id === rx.patientId);
                      const doc = doctors.find((d) => d.id === rx.doctorId);
                      // Prescription has no separate "assignedExpertId" —
                      // an expert-authored one stores the expert's own id
                      // in doctorId, so the fallback checks experts by the
                      // same id rather than a different field.
                      const exp = doc
                        ? undefined
                        : experts.find((e) => e.id === rx.doctorId);

                      return (
                        <TableRow key={rx.id}>
                          <TableCell>{pat?.name || "Unknown Patient"}</TableCell>
                          <TableCell>
                            {doc?.name ||
                              (exp ? `${exp.name} (Expert)` : "Unknown Doctor")}
                          </TableCell>
                          <TableCell>
                            {rx.prescriptionDate
                              ? new Date(
                                  rx.prescriptionDate,
                                ).toLocaleDateString()
                              : "-"}
                          </TableCell>
                          <TableCell>
                            {(rx.pathologyTests || [])
                              .map((t) => t.testName)
                              .join(", ")}
                          </TableCell>
                          <TableCell>
                            <Button
                              color="primary"
                              size="sm"
                              onPress={() => handleCreateInvoiceFromOrder(rx)}
                            >
                              Create Invoice
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        )}

        {/* Manage Invoices Tab */}
        {!hideTabBar && activeTab === "manage" && (
          <div className="p-5 space-y-4">
            <div className="flex flex-wrap justify-between items-center gap-3">
              <div className="relative">
                <IoSearchOutline className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted/50 w-4 h-4" />
                <input
                  className="pl-8 pr-3 h-9 text-[12.5px] border border-border-base rounded bg-surface focus:outline-none focus:border-primary w-72 text-text-main placeholder:text-text-muted/40"
                  placeholder="Search by invoice number or patient name…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>
              <div className="flex items-center gap-1 border border-border-base rounded p-0.5 bg-surface">
                {DATE_RANGE_OPTIONS.map((opt) => (
                  <button
                    key={opt.key}
                    className={`px-2.5 py-1 text-[11.5px] rounded transition-colors ${
                      !exactDateFilter && dateRangeFilter === opt.key
                        ? "bg-primary text-white font-medium"
                        : "text-text-muted hover:bg-surface-2"
                    }`}
                    type="button"
                    onClick={() => {
                      setExactDateFilter(undefined);
                      onInitialDateFilterConsumed?.();
                      setDateRangeFilter(opt.key);
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {exactDateFilter && (
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary/10 border border-primary/20 text-primary text-[12px] font-medium">
                    Date: {formatLocalDate(parseLocalDate(exactDateFilter))}
                    <button
                      className="hover:text-primary/70"
                      type="button"
                      onClick={() => {
                        setExactDateFilter(undefined);
                        onInitialDateFilterConsumed?.();
                      }}
                    >
                      <IoCloseOutline className="w-3.5 h-3.5" />
                    </button>
                  </span>
                </div>
              )}
            </div>

            {filteredBillings.length > 0 ? (
              <Table aria-label="Pathology invoices table">
                <TableHeader>
                  <TableColumn>INVOICE #</TableColumn>
                  <TableColumn>
                    <button
                      className="inline-flex items-center gap-1 uppercase"
                      type="button"
                      onClick={() => toggleSort("date")}
                    >
                      DATE
                      {sortField === "date" && (
                        <span className="text-[9px]">
                          {sortDir === "asc" ? "▲" : "▼"}
                        </span>
                      )}
                    </button>
                  </TableColumn>
                  <TableColumn>PATIENT</TableColumn>
                  <TableColumn>ITEMS</TableColumn>
                  <TableColumn>
                    <button
                      className="inline-flex items-center gap-1 uppercase"
                      type="button"
                      onClick={() => toggleSort("amount")}
                    >
                      TOTAL
                      {sortField === "amount" && (
                        <span className="text-[9px]">
                          {sortDir === "asc" ? "▲" : "▼"}
                        </span>
                      )}
                    </button>
                  </TableColumn>
                  <TableColumn>PAID</TableColumn>
                  <TableColumn>BALANCE</TableColumn>
                  <TableColumn>STATUS</TableColumn>
                  <TableColumn>IRD STATUS</TableColumn>
                  <TableColumn align="center">Actions</TableColumn>
                </TableHeader>
                <TableBody>
                  {filteredBillings.map((billing) => {
                    const StatusIcon = getPaymentStatusIcon(
                      billing.paymentStatus,
                    );

                    return (
                      <TableRow key={billing.id}>
                        <TableCell>
                          <span className="font-medium">
                            {billing.invoiceNumber}
                          </span>
                        </TableCell>
                        <TableCell>
                          {new Date(billing.invoiceDate).toLocaleDateString()}
                        </TableCell>
                        <TableCell>
                          <div>
                            <p className="font-medium">{billing.patientName}</p>
                            {billing.patientPhone && (
                              <p className="text-xs text-default-500">
                                {billing.patientPhone}
                              </p>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>{billing.items.length}</TableCell>
                        <TableCell>
                          {formatCurrency(billing.totalAmount)}
                        </TableCell>
                        <TableCell>
                          {formatCurrency(billing.paidAmount)}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col gap-1 items-start">
                            <span
                              className={
                                billing.balanceAmount > 0
                                  ? "text-danger font-semibold"
                                  : "text-success font-semibold"
                              }
                            >
                              {formatCurrency(billing.balanceAmount)}
                            </span>
                            {billing.balanceAmount > 0 &&
                              billing.status !== "cancelled" && (
                                <AgingTag date={billing.invoiceDate} />
                              )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Chip
                            color={getPaymentStatusColor(billing.paymentStatus)}
                            size="sm"
                            startContent={<StatusIcon size={14} />}
                            variant="flat"
                          >
                            {billing.paymentStatus.toUpperCase()}
                          </Chip>
                        </TableCell>
                        <TableCell>
                          <IrdSyncBadge
                            attempted={Boolean(
                              billing.irdSynced || billing.cbmsResponseCode,
                            )}
                            invoiceType="pathology"
                            needsManualReview={billing.irdNeedsManualReview}
                            recordId={billing.id}
                            responseCode={billing.cbmsResponseCode}
                            synced={Boolean(billing.irdSynced)}
                            onSynced={async () => {
                              const updated =
                                await pathologyBillingService.getBillingById(
                                  billing.id,
                                );

                              if (updated) {
                                setBillings((prev) =>
                                  prev.map((b) =>
                                    b.id === updated.id ? updated : b,
                                  ),
                                );
                              }
                            }}
                          />
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1 justify-center">
                            <Button
                              isIconOnly
                              size="sm"
                              title="View"
                              variant="light"
                              onPress={() =>
                                navigate(
                                  `/dashboard/pathology-billing/${billing.id}`,
                                )
                              }
                            >
                              <IoEyeOutline className="text-lg text-default-500 hover:text-primary" />
                            </Button>
                            <Dropdown>
                              <DropdownTrigger>
                                <Button
                                  isIconOnly
                                  isLoading={submitting}
                                  size="sm"
                                  title="More actions"
                                  variant="light"
                                >
                                  <IoEllipsisVerticalOutline className="text-lg text-default-500" />
                                </Button>
                              </DropdownTrigger>
                              <DropdownMenu
                                aria-label="Invoice actions"
                                disabledKeys={[
                                  ...(billing.irdSynced ? ["cancel", "edit"] : []),
                                ]}
                                onAction={(key) => {
                                  switch (key) {
                                    case "finalize":
                                      handleFinalize(billing);
                                      break;
                                    case "results":
                                      onRecordResults?.(billing);
                                      break;
                                    case "pay":
                                      handlePaymentOpen(billing);
                                      break;
                                    case "edit":
                                      navigate(
                                        `/dashboard/pathology-billing/${billing.id}/edit`,
                                      );
                                      break;
                                    case "print":
                                      handlePrint(billing);
                                      break;
                                    case "cancel":
                                      setReasonModalBilling(billing);
                                      setReasonModal("cancel");
                                      break;
                                    case "creditNote":
                                      setReasonModalBilling(billing);
                                      setIsCreditNoteModalOpen(true);
                                      break;
                                  }
                                }}
                              >
                                {billing.status === "draft" ? (
                                  <DropdownItem
                                    key="finalize"
                                    startContent={<IoCheckmark className="text-lg" />}
                                  >
                                    Finalize
                                  </DropdownItem>
                                ) : null}
                                <DropdownItem
                                  key="results"
                                  startContent={<IoMedkitOutline className="text-lg" />}
                                >
                                  Record Test Results
                                </DropdownItem>
                                {billing.balanceAmount > 0 ? (
                                  <DropdownItem
                                    key="pay"
                                    startContent={<IoWalletOutline className="text-lg" />}
                                  >
                                    Record Payment
                                  </DropdownItem>
                                ) : null}
                                <DropdownItem
                                  key="edit"
                                  startContent={<IoPencilOutline className="text-lg" />}
                                >
                                  {billing.irdSynced ? "Edit (locked — IRD synced)" : "Edit"}
                                </DropdownItem>
                                <DropdownItem
                                  key="print"
                                  startContent={<IoPrintOutline className="text-lg" />}
                                >
                                  Print
                                </DropdownItem>
                                {billing.status !== "cancelled" &&
                                billing.status !== "finalized" &&
                                !billing.irdSynced ? (
                                  <DropdownItem
                                    key="cancel"
                                    className="text-danger"
                                    color="danger"
                                    startContent={
                                      <IoCloseCircleOutline className="text-lg" />
                                    }
                                  >
                                    Cancel Invoice
                                  </DropdownItem>
                                ) : null}
                                {billing.status !== "cancelled" &&
                                billing.irdSynced &&
                                !billing.isCreditNote &&
                                !billing.hasCreditNote ? (
                                  <DropdownItem
                                    key="creditNote"
                                    className="text-danger"
                                    color="danger"
                                    startContent={
                                      <span className="font-bold text-xs w-[18px] text-center">
                                        CN
                                      </span>
                                    }
                                  >
                                    Issue Credit Note
                                  </DropdownItem>
                                ) : null}
                              </DropdownMenu>
                            </Dropdown>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            ) : (
              <div className="text-center py-12">
                <p className="text-default-500">
                  {searchQuery ? "No invoices found" : "No invoices yet"}
                </p>
              </div>
            )}
          </div>
        )}

        {/* Settings Tab */}
        {!hideTabBar && activeTab === "settings" && (
          <div className="p-5">
            <div className="border border-border-base rounded overflow-hidden bg-surface max-w-xl">
              <div className="px-4 py-3 bg-surface-2 border-b border-border-base">
                <h4 className="text-[13.5px] font-semibold text-primary">
                  Tax Settings
                </h4>
              </div>
              <div className="p-4 flex flex-col gap-4">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    checked={taxSettingsForm.enableTax}
                    className="w-4 h-4 text-primary rounded border-border-base focus:ring-primary"
                    type="checkbox"
                    onChange={(e) =>
                      setTaxSettingsForm((p) => ({
                        ...p,
                        enableTax: e.target.checked,
                      }))
                    }
                  />
                  <span className="text-[13px] font-medium text-text-main">
                    Enable tax by default on new invoices
                  </span>
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <Input
                    description="e.g. 13 for standard Nepal VAT"
                    label="Default Tax Percentage"
                    max={100}
                    min={0}
                    type="number"
                    value={taxSettingsForm.defaultTaxPercentage.toString()}
                    onChange={(e) =>
                      setTaxSettingsForm((p) => ({
                        ...p,
                        defaultTaxPercentage: Math.min(
                          100,
                          Math.max(0, parseFloat(e.target.value) || 0),
                        ),
                      }))
                    }
                  />
                  <Input
                    description="Display label, e.g. VAT, GST, Tax"
                    label="Tax Label"
                    value={taxSettingsForm.taxLabel}
                    onChange={(e) =>
                      setTaxSettingsForm((p) => ({
                        ...p,
                        taxLabel: e.target.value,
                      }))
                    }
                  />
                </div>
                <div className="text-right">
                  <Button
                    color="primary"
                    isLoading={isSavingTaxSettings}
                    size="sm"
                    onPress={handleSaveTaxSettings}
                  >
                    Save Tax Settings
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Payment Modal */}
      {paymentModal.isOpen && (
        <ModalShell
          footer={
            <div className="flex justify-end gap-2 w-full">
              <Button variant="light" onPress={paymentModal.close}>
                Cancel
              </Button>
              <Button
                color="primary"
                isLoading={paymentProcessing}
                onPress={handlePaymentSubmit}
              >
                Record Payment
              </Button>
            </div>
          }
          size="xl"
          title="Record Payment"
          onClose={paymentModal.close}
        >
          <div className="space-y-4">
            {selectedBillingForPayment && (
              <>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <p className="text-sm text-default-500">Invoice Number</p>
                    <p className="font-medium">
                      {selectedBillingForPayment.invoiceNumber}
                    </p>
                  </div>
                  <div>
                    <p className="text-sm text-default-500">Patient</p>
                    <p className="font-medium">
                      {selectedBillingForPayment.patientName}
                    </p>
                  </div>
                  <div>
                    <p className="text-sm text-default-500">Total Amount</p>
                    <p className="font-medium">
                      {formatCurrency(selectedBillingForPayment.totalAmount)}
                    </p>
                  </div>
                  <div>
                    <p className="text-sm text-default-500">Balance</p>
                    <p className="font-medium text-danger">
                      {formatCurrency(selectedBillingForPayment.balanceAmount)}
                    </p>
                  </div>
                </div>

                <Input
                  isRequired
                  label="Payment Amount *"
                  type="number"
                  value={paymentForm.amount}
                  onValueChange={(value) =>
                    setPaymentForm((prev) => ({ ...prev, amount: value }))
                  }
                />
                <Select
                  isRequired
                  disallowEmptySelection={false}
                  label="Payment Method *"
                  selectedKeys={
                    paymentForm.method
                      ? new Set([paymentForm.method])
                      : new Set()
                  }
                  onSelectionChange={(keys) => {
                    const selectedKey = Array.from(keys)[0] as string;

                    if (selectedKey) {
                      setPaymentForm((prev) => ({
                        ...prev,
                        method: selectedKey,
                      }));
                    }
                  }}
                >
                  {getAvailablePaymentMethods().map((method) => {
                    const displayText =
                      `${method.icon || ""} ${method.name} `.trim();

                    return (
                      <SelectItem key={method.key} textValue={method.name}>
                        {displayText}
                      </SelectItem>
                    );
                  })}
                </Select>
                <Input
                  label="Reference/Transaction ID"
                  placeholder="Optional"
                  value={paymentForm.reference}
                  onValueChange={(value) =>
                    setPaymentForm((prev) => ({ ...prev, reference: value }))
                  }
                />
                <Input
                  label="Notes"
                  placeholder="Optional payment notes"
                  value={paymentForm.notes}
                  onValueChange={(value) =>
                    setPaymentForm((prev) => ({ ...prev, notes: value }))
                  }
                />
              </>
            )}
          </div>
        </ModalShell>
      )}

      {/* View Invoice Modal */}
      {invoiceModal.isOpen && (
        <ModalShell
          footer={
            <div className="flex justify-between items-center w-full">
              <div className="flex items-center gap-2">
                <Select
                  className="w-48"
                  label="Print Format"
                  selectedKeys={[selectedPrintFormat]}
                  size="sm"
                  onOpenChange={invoiceModal.handleDropdownInteraction}
                  onSelectionChange={(keys) => {
                    const format = Array.from(keys)[0] as PrintFormat;

                    if (format) setSelectedPrintFormat(format);
                  }}
                >
                  <SelectItem key="A4">A4 Full Page</SelectItem>
                  <SelectItem key="A4_HALF">A4 Half (A5)</SelectItem>
                  <SelectItem key="THERMAL_80MM">Thermal 80mm</SelectItem>
                  <SelectItem key="THERMAL_58MM">Thermal 58mm</SelectItem>
                  <SelectItem key="THERMAL_4INCH">Label (4-inch)</SelectItem>
                </Select>
              </div>
              <div className="flex gap-2">
                <Button
                  color="primary"
                  startContent={<IoPrintOutline />}
                  onPress={() => {
                    if (selectedBilling) {
                      handlePrint(selectedBilling);
                    }
                  }}
                >
                  Print Invoice
                </Button>
                <Button variant="light" onPress={invoiceModal.close}>
                  Close
                </Button>
              </div>
            </div>
          }
          size="lg"
          title={`Invoice Details - ${selectedBilling?.invoiceNumber}`}
          onClose={invoiceModal.close}
        >
          {selectedBilling && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-sm text-text-muted">Patient Name</p>
                  <p className="font-medium">{selectedBilling.patientName}</p>
                  {selectedBilling.patientPanVat && (
                    <p className="text-xs text-text-muted mt-0.5">
                      PAN/VAT: {selectedBilling.patientPanVat}
                    </p>
                  )}
                </div>
                <div>
                  <p className="text-sm text-text-muted">Invoice Date</p>
                  <p className="font-medium">
                    {new Date(selectedBilling.invoiceDate).toLocaleDateString()}
                  </p>
                </div>
                {selectedBilling.patientPhone && (
                  <div>
                    <p className="text-sm text-text-muted">Phone</p>
                    <p className="font-medium">
                      {selectedBilling.patientPhone}
                    </p>
                  </div>
                )}
                {selectedBilling.patientEmail && (
                  <div>
                    <p className="text-sm text-text-muted">Email</p>
                    <p className="font-medium">
                      {selectedBilling.patientEmail}
                    </p>
                  </div>
                )}
                {selectedBilling.patientAge && (
                  <div>
                    <p className="text-sm text-text-muted">Age</p>
                    <p className="font-medium">{selectedBilling.patientAge}</p>
                  </div>
                )}
                {selectedBilling.patientGender && (
                  <div>
                    <p className="text-sm text-text-muted">Gender</p>
                    <p className="font-medium">
                      {selectedBilling.patientGender.charAt(0).toUpperCase() +
                        selectedBilling.patientGender.slice(1)}
                    </p>
                  </div>
                )}
              </div>

              <div>
                <p className="text-sm text-text-muted mb-2">Test Items</p>
                <Table>
                  <TableHeader>
                    <TableColumn>Test Name</TableColumn>
                    <TableColumn>Price</TableColumn>
                    <TableColumn>Quantity</TableColumn>
                    <TableColumn>Amount</TableColumn>
                  </TableHeader>
                  <TableBody>
                    {selectedBilling.items.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell>
                          {item.testName}
                          {item.testType && (
                            <span className="text-default-500 text-sm">
                              {" "}
                              ({item.testType})
                            </span>
                          )}
                        </TableCell>
                        <TableCell>{formatCurrency(item.price)}</TableCell>
                        <TableCell>{item.quantity}</TableCell>
                        <TableCell>{formatCurrency(item.amount)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              <div className="border-t pt-4">
                <div className="space-y-2">
                  <div className="flex justify-between">
                    <span>Subtotal:</span>
                    <span>{formatCurrency(selectedBilling.subtotal)}</span>
                  </div>
                  {selectedBilling.discountAmount > 0 && (
                    <div className="flex justify-between text-warning">
                      <span>Discount:</span>
                      <span>
                        -{formatCurrency(selectedBilling.discountAmount)}
                      </span>
                    </div>
                  )}
                  {selectedBilling.taxAmount > 0 && (
                    <div className="flex justify-between">
                      <span>Tax ({selectedBilling.taxPercentage}%):</span>
                      <span>{formatCurrency(selectedBilling.taxAmount)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-lg font-bold border-t pt-2">
                    <span>Total:</span>
                    <span>{formatCurrency(selectedBilling.totalAmount)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Paid:</span>
                    <span className="text-success">
                      {formatCurrency(selectedBilling.paidAmount)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Balance:</span>
                    <span
                      className={
                        selectedBilling.balanceAmount > 0
                          ? "text-danger font-semibold"
                          : "text-success font-semibold"
                      }
                    >
                      {formatCurrency(selectedBilling.balanceAmount)}
                    </span>
                  </div>
                </div>
              </div>

              {selectedBilling.paymentHistory &&
                selectedBilling.paymentHistory.length > 0 && (
                  <div className="mt-4 pt-3 border-t border-success/20 bg-success-50/50 p-3 rounded-lg">
                    <h5 className="text-[11px] font-semibold text-success-700 mb-2 uppercase tracking-wider">
                      Payment History
                    </h5>
                    <div className="space-y-2">
                      {selectedBilling.paymentHistory.map((p, idx) => (
                        <div
                          key={p.id || idx}
                          className="bg-white/60 p-2 rounded text-[11px] flex justify-between items-center border border-success/10"
                        >
                          <div>
                            <p className="font-semibold text-success-800">
                              {formatCurrency(p.amount)}
                            </p>
                            <p className="text-default-500 mt-0.5">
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
                              <p className="text-default-400 mt-0.5">
                                Ref: {p.reference}
                              </p>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

              {selectedBilling.notes && (
                <div>
                  <p className="text-sm text-default-500">Notes</p>
                  <p className="font-medium">{selectedBilling.notes}</p>
                </div>
              )}
            </div>
          )}
        </ModalShell>
      )}

      <ReasonConfirmModal
        confirmColor="danger"
        confirmText="Cancel Invoice"
        description="This action cannot be undone."
        isOpen={reasonModal === "cancel"}
        isSubmitting={submitting}
        refundablePaidAmount={reasonModalBilling?.paidAmount}
        title="Cancel Invoice"
        onClose={() => {
          setReasonModal(null);
          setReasonModalBilling(null);
        }}
        onConfirm={(reason, refundMethod) =>
          handleCancelInvoice(reason, refundMethod)
        }
      />

      <ItemizedCreditNoteModal
        breakdownFn={calculateTaxBreakdown}
        invoice={reasonModalBilling}
        isOpen={isCreditNoteModalOpen}
        isSubmitting={creditNoteSubmitting}
        itemNameField="testName"
        onClose={() => {
          setIsCreditNoteModalOpen(false);
          setReasonModalBilling(null);
        }}
        onConfirm={(selection, reason, refundMethod) =>
          handleIssueItemizedCreditNote(selection, reason, refundMethod)
        }
      />

    </div>
  );
}
