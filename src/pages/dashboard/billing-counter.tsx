/**
 * Billing Counter — one invoice for the whole visit.
 *
 * Appointment, pathology and pharmacy each had their own billing screen, so a
 * patient who had a consultation, gave blood and collected medicines left with
 * three separate invoices carrying three numbers from the shared IRD sequence.
 * This counter issues ONE invoice for the lot.
 *
 * It deliberately adds no billing logic of its own. Line items are assembled
 * here and then handed to the same `createBilling` every other screen already
 * uses, so the IRD payload, the gapless invoice number, the MySQL ledger row
 * and the commission engine all behave identically to an appointment invoice.
 * The only thing new is that the lines may come from three different
 * catalogues, which each item records in `lineKind` — and a medicine line's
 * price is the MRP (tax already inside it), unlike a service/lab line's
 * tax-exclusive price, so totals go through `calculateMixedInvoiceTotals`
 * rather than the plain exclusive engine the other screens use.
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { isToday } from "date-fns";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  IoReceiptOutline,
  IoAddOutline,
  IoTrashOutline,
  IoFlaskOutline,
  IoMedkitOutline,
  IoBriefcaseOutline,
} from "react-icons/io5";

import { useAuthContext } from "@/context/AuthContext";
import { title } from "@/components/primitives";
import { addToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Autocomplete, AutocompleteItem } from "@/components/ui/autocomplete";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { appointmentBillingService } from "@/services/appointmentBillingService";
import {
  resolveTypePrice,
  resolveLineCommission,
} from "@/services/core/visitChargeCore";
import {
  createDispensingBill,
  hasDispensableLines,
} from "@/services/unifiedBillingService";
import { patientService } from "@/services/patientService";
import { billingDoctorType } from "@/services/core/billingLifecycleCore";
import {
  selectDispensableBatches,
  toMillis,
} from "@/services/core/stockFefoCore";
import { doctorService } from "@/services/doctorService";
import { expertService } from "@/services/expertService";
import { appointmentTypeService } from "@/services/appointmentTypeService";
import { pathologyService } from "@/services/pathologyService";
import { medicineService } from "@/services/medicineService";
import { suggestedDispenseQuantity } from "@/services/core/prescriptionDoseCore";
import {
  canDoFrontOfficeAction,
  discountCapForRole,
  discountExceedsCap,
} from "@/services/core/frontOfficePermissionCore";
import { DISCOUNT_REASON_OPTIONS } from "@/services/core/visitSettleCore";
import { auditLogService } from "@/services/auditLogService";
import { formatLocalDate, parseLocalDate } from "@/utils/localDate";
import {
  AppointmentBilling,
  AppointmentBillingItem,
  AppointmentBillingSettings,
  AppointmentType,
  Doctor,
  Expert,
  Medicine,
  MedicineStock,
  PathologyTestType,
  Patient,
} from "@/types/models";

type LineKind = NonNullable<AppointmentBillingItem["lineKind"]>;

const KIND_META: Record<
  LineKind,
  { label: string; icon: React.ReactNode; chip: string }
> = {
  service: {
    label: "Service",
    icon: <IoBriefcaseOutline />,
    chip: "bg-primary/10 text-primary",
  },
  lab: {
    label: "Lab Test",
    icon: <IoFlaskOutline />,
    chip: "bg-warning/10 text-warning",
  },
  medicine: {
    label: "Medicine",
    icon: <IoMedkitOutline />,
    chip: "bg-success/10 text-success",
  },
};

const money = (n: number) => n.toFixed(2);

export default function BillingCounterPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // Dispensing against a prescription: the Pharmacy screen links here with the
  // prescription id rather than opening its own sale form, so the medicines go
  // on the same invoice as anything else the visit is being charged for.
  const prescriptionId = searchParams.get("prescriptionId");
  const { currentUser, clinicId, userData } = useAuthContext();

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [patients, setPatients] = useState<Patient[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [experts, setExperts] = useState<Expert[]>([]);
  const [apptTypes, setApptTypes] = useState<AppointmentType[]>([]);
  const [labTests, setLabTests] = useState<PathologyTestType[]>([]);
  const [medicines, setMedicines] = useState<Medicine[]>([]);
  const [medicineStock, setMedicineStock] = useState<MedicineStock[]>([]);
  const [settings, setSettings] = useState<AppointmentBillingSettings | null>(
    null,
  );

  // Pharmacy sells to people who are not registered patients, so the counter
  // has to as well or it cannot replace that screen. "walk-in" is the sentinel
  // appointment billing already uses for a bill with no patient record.
  const [customerType, setCustomerType] = useState<"patient" | "walk-in">(
    "patient",
  );
  const [walkInName, setWalkInName] = useState("");
  const [walkInPhone, setWalkInPhone] = useState("");
  const [patientId, setPatientId] = useState("");
  const [doctorId, setDoctorId] = useState("");
  // Schedule 5 wants the buyer's PAN on the invoice, and a bill may be raised
  // for a visit that happened earlier, so neither can be implied.
  const [customerPan, setCustomerPan] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(() => formatLocalDate());
  const [notes, setNotes] = useState("");
  // Whoever referred the patient and earns a cut. appointmentBilling already
  // carries this as `referrals` and recordPayment already pays them out on
  // payment, so this is the pathology screen's referring-doctor commission
  // without any new service plumbing.
  const [referrals, setReferrals] = useState<
    NonNullable<AppointmentBilling["referrals"]>
  >([]);
  const [referrerId, setReferrerId] = useState("");
  const [items, setItems] = useState<AppointmentBillingItem[]>([]);
  const [discountType, setDiscountType] = useState<"flat" | "percent">("flat");
  const [discountValue, setDiscountValue] = useState(0);
  const [discountReason, setDiscountReason] = useState("");
  // The dropdown's own selection — tracked separately from discountReason
  // so picking "Other" doesn't lose its selected state the moment the
  // free-text box is empty (discountReason itself would be "" then).
  const [discountReasonPreset, setDiscountReasonPreset] = useState("");
  const [applyTax, setApplyTax] = useState(false);
  const canDiscount = canDoFrontOfficeAction(
    userData?.role,
    "discount",
    settings?.frontOffice,
  );
  const discountCapPercent = discountCapForRole(
    userData?.role,
    settings?.frontOffice,
  );
  const [paymentMethod, setPaymentMethod] = useState("cash");

  // Which catalogue the "add line" row is currently picking from
  const [pickKind, setPickKind] = useState<LineKind>("service");
  const [pickId, setPickId] = useState("");

  /**
   * The batch a medicine would be dispensed from right now.
   *
   * Uses selectDispensableBatches so this is the same batch, chosen the same
   * way, that the dispensing transaction will draw down — earliest expiry
   * first, expired stock excluded — rather than a second, subtly different
   * notion of "the current batch". Null when there is no usable stock, so
   * the caller can fall back to the catalogue price.
   */
  const medicineFefoBatch = useCallback(
    (medicineId: string): MedicineStock | null => {
      const batches = medicineStock
        .filter((s) => s.medicineId === medicineId && (s.currentStock || 0) > 0)
        .map((s) => ({ id: s.id, data: s as any }));

      if (!batches.length) return null;

      const [first] = selectDispensableBatches(batches as any);

      return first ? (first.data as MedicineStock) : null;
    },
    [medicineStock],
  );

  /**
   * Which batch the price came from, for the picker to show alongside it.
   *
   * Dispensing is earliest-expiry-first, so the price offered is often not
   * the newest batch's — staff reported this as the counter showing a
   * "wrong" price, because nothing on screen connected the figure to the
   * batch it belongs to. Naming the batch and its expiry makes the rule
   * legible at the one moment it matters.
   */
  const medicineBatchNote = useCallback(
    (medicineId: string): string => {
      const batch = medicineFefoBatch(medicineId);

      if (!batch) return "";

      const parts = [batch.batchNumber ? `batch ${batch.batchNumber}` : null];

      if (batch.expiryDate) {
        // Firestore Timestamp, Date or string all occur here — toMillis is
        // the one place that already knows that, and is what the FEFO sort
        // itself uses, so the date shown is the date ordered on.
        const ms = toMillis(batch.expiryDate as any, NaN);
        const d = new Date(ms);

        if (!isNaN(d.getTime())) {
          parts.push(
            `exp ${d.toLocaleDateString(undefined, {
              month: "short",
              year: "numeric",
            })}`,
          );
        }
      }

      const text = parts.filter(Boolean).join(", ");

      return text ? ` (${text})` : "";
    },
    [medicineFefoBatch],
  );

  useEffect(() => {
    if (!clinicId) return;

    (async () => {
      try {
        // Every catalogue is clinic-scoped; an empty one simply means nothing
        // of that kind is configured yet, which must not break the others.
        const [p, d, ex, at, lt, med, st, stk] = await Promise.all([
          patientService.getPatientsByClinic(clinicId).catch(() => []),
          doctorService.getDoctorsByClinic(clinicId).catch(() => []),
          expertService.getExpertsByClinic(clinicId).catch(() => []),
          appointmentTypeService
            .getAppointmentTypesByClinic(clinicId)
            .catch(() => []),
          // pathologyTestTypes is the priced billing catalogue —
          // pathologyTests holds per-patient test records (it requires a
          // patientName and carries a sampleNumber), which is not what a
          // billing counter picks from.
          pathologyService.getTestTypesByClinic(clinicId).catch(() => []),
          medicineService.getMedicinesByClinic(clinicId, true).catch(() => []),
          appointmentBillingService
            .getBillingSettings(clinicId)
            .catch(() => null),
          // Needed to price a medicine from the batch it will actually be
          // dispensed from — see medicineFefoBatch below.
          medicineService.getStockByClinic(clinicId).catch(() => []),
        ]);

        setPatients(p);
        setDoctors(d);
        setExperts(ex);
        setApptTypes(at);
        setLabTests(lt);
        setMedicines(med);
        setSettings(st);
        setMedicineStock(stk as MedicineStock[]);
      } finally {
        setLoading(false);
      }
    })();
  }, [clinicId]);

  // Pre-fill from a prescription once the catalogues are in, so prices and
  // names come from the medicine catalogue rather than from whatever the
  // prescription happened to record.
  useEffect(() => {
    if (!prescriptionId || loading || medicines.length === 0) return;

    let cancelled = false;

    (async () => {
      try {
        const { prescriptionService } = await import(
          "@/services/prescriptionService"
        );
        const rx =
          await prescriptionService.getPrescriptionById(prescriptionId);

        if (!rx || cancelled) return;

        // Prescribed medicines live in their own collection, not on the
        // prescription document.
        const rxItems = await prescriptionService.getPrescriptionItems(rx.id);

        if (cancelled) return;

        if (rx.patientId) {
          setCustomerType("patient");
          setPatientId(rx.patientId);
        }

        const lines = (rxItems || [])
          .map((item, index) => {
            const med = medicines.find((m) => m.id === item.medicineId);

            if (!med) return null;

            // A suggestion, not a commitment — staff can correct the quantity
            // before the invoice is created.
            //
            // Every prescription used to be written with a hardcoded
            // quantity of 1, and `item.quantity || …` treated that as a real
            // value — so this calculator never ran and the pharmacy handed
            // over (and charged for) a single unit no matter what course was
            // prescribed. A stored 1 is therefore treated as "no quantity
            // recorded" and the course length is used instead; anything
            // greater than 1 is a deliberate figure and is respected.
            const courseQuantity = suggestedDispenseQuantity(item);
            const quantity =
              item.quantity && item.quantity > 1
                ? item.quantity
                : courseQuantity || item.quantity || 1;
            const price = med.price || 0;

            return {
              id: `rx-${index}`,
              appointmentTypeId: med.id,
              appointmentTypeName: [med.name, med.strength]
                .filter(Boolean)
                .join(" "),
              price,
              quantity,
              amount: price * quantity,
              commission: 0,
              calculateCommission: false,
              isTaxable: Boolean(med.isVatApplied),
              taxRate: med.vatPercentage || undefined,
              hsCode: med.hsCode,
              lineKind: "medicine" as const,
              stockType: "regular" as const,
            };
          })
          .filter(Boolean) as AppointmentBillingItem[];

        const missing = (rxItems || []).length - lines.length;

        if (!cancelled) {
          setItems(lines);
          setPickKind("medicine");
          addToast({
            title: `Prescription loaded — ${lines.length} medicine line(s)`,
            description:
              missing > 0
                ? `${missing} prescribed item(s) are not in the medicine catalogue and were skipped. Quantities are suggestions — check them before billing.`
                : "Quantities are suggestions from the prescribed frequency and duration — check them before billing.",
            color: missing > 0 ? "warning" : "success",
          });
        }
      } catch (error: any) {
        addToast({
          title: "Could not load that prescription",
          description: error?.message || "Please add the medicines manually.",
          color: "danger",
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [prescriptionId, loading, medicines]);

  const taxPercentage = applyTax ? settings?.defaultTaxPercentage || 0 : 0;

  const totals = useMemo(
    () =>
      appointmentBillingService.calculateMixedInvoiceTotals(
        items,
        discountType,
        discountValue,
        taxPercentage,
      ),
    [items, discountType, discountValue, taxPercentage],
  );

  const catalogue = useMemo(() => {
    if (pickKind === "service") {
      return apptTypes.map((t) => ({
        id: t.id,
        name: t.name,
        price: t.price || 0,
        taxable: false,
      }));
    }
    if (pickKind === "lab") {
      return labTests.map((t) => ({
        id: t.id,
        name: t.name || "Lab Test",
        price: t.price || 0,
        // A test type carries its own tax treatment precisely so staff don't
        // have to remember it per invoice — honour it rather than defaulting.
        taxable: Boolean(t.isTaxable),
        taxRate: t.taxRate || undefined,
        hsCode: t.hsCode || undefined,
      }));
    }

    return medicines.map((m) => ({
      id: m.id,
      name: [m.name, m.strength].filter(Boolean).join(" "),
      // The batch this will actually be dispensed from decides the price,
      // not one flat catalogue figure. Stock has carried a per-batch
      // salePrice all along and FEFO already dispenses the earliest-expiring
      // batch, but the counter priced every line off medicines.price — so a
      // second batch bought at a different rate was stocked and dispensed
      // correctly while the patient was still charged the old catalogue
      // price. Falls back to the catalogue when a medicine has no stock
      // record, which is also what the picker showed before.
      price: medicineFefoBatch(m.id)?.salePrice ?? m.price ?? 0,
      // Which batch that price belongs to, shown next to it in the picker.
      note: medicineBatchNote(m.id),
      // Medicines carry their own VAT configuration in the catalogue, unlike
      // services and tests which are exempt here unless staff say otherwise.
      taxable: Boolean(m.isVatApplied),
      taxRate: m.vatPercentage || undefined,
      hsCode: m.hsCode || undefined,
    }));
  }, [pickKind, apptTypes, labTests, medicines, medicineFefoBatch, medicineBatchNote]);

  // A line can be performed by either a doctor or a non-doctor expert
  // (aesthetician, therapist, etc.) — AppointmentBillingItem already carries
  // performerKind for exactly this, this screen just never offered experts
  // as an option. One combined, kind-tagged list drives every clinician
  // picker below.
  const clinicians = useMemo(
    () => [
      ...doctors.map((d) => ({
        id: d.id,
        name: d.name,
        kind: "doctor" as const,
        defaultCommission: d.defaultCommission,
        consultationCharge: d.consultationCharge,
      })),
      ...experts.map((e) => ({
        id: e.id,
        name: e.name,
        kind: "expert" as const,
        defaultCommission: e.defaultCommission,
      })),
    ],
    [doctors, experts],
  );

  // A clinic configures commission per clinician, with a clinic-wide default
  // behind it, and the billing screen this counter replaced applied that
  // automatically. Starting every line at 0 instead would silently pay
  // treating clinicians nothing, with nothing on screen to say so.
  const defaultCommissionFor = (clinicianId: string | undefined) =>
    clinicians.find((c) => c.id === clinicianId)?.defaultCommission ??
    settings?.defaultCommission ??
    0;

  /**
   * A service line takes its price, tax treatment and commission from the
   * appointment type, through the same resolver front-office uses
   * (resolveTypePrice/resolveLineCommission) rather than this screen's own
   * parallel copy, which never understood a type billed by the clinician's
   * own consultation charge (pricedBy: "doctor") — it just read the
   * catalogue price field, which is blank/stale for a type configured that
   * way, so a "Doctor Consultation" sold here could silently go out free
   * or at a leftover number.
   *
   * The correct resolver REFUSES a doctor-priced type when the selected
   * clinician has no consultation charge set, rather than guessing — exactly
   * right for front-office, where that refusal stops the sale before any
   * money moves. Doing the same here outright would mean a live counter
   * screen starts blocking a sale the moment it hits a clinician whose
   * profile hasn't been filled in, with no way to know in advance how many
   * that is. So on a refusal, this falls back to the OLD catalogue-price
   * behavior (unchanged, not newly broken) and surfaces why — addLine turns
   * priceWarning into a toast telling staff exactly which doctor's profile
   * needs the fix, instead of a silent wrong price.
   */
  const resolveServiceFields = (apptTypeId: string, clinicianId?: string) => {
    const apptType = apptTypes.find((t) => t.id === apptTypeId);

    if (!apptType) return null;

    const clinician = clinicians.find((c) => c.id === clinicianId) || null;
    const priced = resolveTypePrice(apptType as any, clinician as any);
    // resolveLineCommission only knows "the type's own rate, else the
    // clinician's own default" — the clinic-wide fallback behind THAT is
    // this screen's own concept (see defaultCommissionFor's comment above),
    // so it's resolved first and handed in as the clinician's "default" as
    // far as resolveLineCommission is concerned, preserving the exact
    // three-tier precedence this screen already had.
    const { calculateCommission, commission } = resolveLineCommission(
      apptType,
      { defaultCommission: defaultCommissionFor(clinicianId) },
    );

    return {
      appointmentTypeName: apptType.name,
      price: priced.ok ? priced.price : apptType.price,
      categoryId: apptType.categoryId,
      commission,
      calculateCommission,
      isTaxable: apptType.isTaxable,
      taxRate: apptType.taxRate,
      hsCode: apptType.hsCode,
      priceWarning: priced.ok ? null : (priced as { reason: string }).reason,
    };
  };

  /**
   * Pick the attending clinician, and adopt any service line that does not
   * have one yet.
   *
   * A line resolves its commission once, when it is added, from whoever is
   * selected at that moment. Add the service first and choose the clinician
   * second — the natural order when the patient is standing there — and the
   * line froze at the clinic-wide default (0 here), while the clinician
   * landed only on the invoice header. recordPayment then grouped the money
   * to the right doctor but read the line's 0%, so the whole invoice paid no
   * commission at all and nothing on screen said so. Seen live on
   * INV-2083.084-0246: NPR 10,000 of Botox, NPR 0 to the doctor.
   *
   * Only lines with no clinician are adopted. An invoice can legitimately
   * split across people — a doctor's consultation beside an expert's
   * procedure — so a line that already names someone is never reassigned.
   */
  const selectAttendingClinician = (nextDoctorId: string) => {
    setDoctorId(nextDoctorId);

    if (!nextDoctorId) return;

    const clinician = clinicians.find((c) => c.id === nextDoctorId) || null;

    setItems((prev) =>
      prev.map((item) => {
        if (item.doctorId) return item;
        if (item.calculateCommission === false) return item;

        const apptType = apptTypes.find((t) => t.id === item.appointmentTypeId);

        if (!apptType) return item;

        const { calculateCommission, commission } = resolveLineCommission(
          apptType as any,
          { defaultCommission: defaultCommissionFor(nextDoctorId) },
        );

        return {
          ...item,
          doctorId: nextDoctorId,
          doctorName: clinician?.name,
          performerKind: clinician?.kind,
          calculateCommission,
          commission,
        };
      }),
    );
  };

  /**
   * What a given referrer's commission is calculated on.
   *
   * Two rules, both standard commission practice and both already applied by
   * the engine that actually pays this out — the screen was the only place
   * disagreeing with it.
   *
   * Net of discount, never gross: a percentage of a list price the clinic
   * never charged pays out on money that never arrived. Tax is excluded for
   * the same reason — VAT is collected for the government, not earned.
   * `item.amount` is already net of its own discount, and the bill-level
   * discount is applied as a ratio exactly as clinicianCommissionService does.
   *
   * And never on lines the referrer treated themselves: a referral fee is for
   * originating work somebody else performs. Earning it on your own work means
   * being paid twice for one service, which is why recordPayment already drops
   * those items before paying a doctor referrer.
   */
  const referralBaseFor = (referrerId: string) => {
    const net = (list: AppointmentBillingItem[]) =>
      list.reduce((sum, item) => sum + (item.amount || 0), 0);

    const allNet = net(items);

    if (allNet <= 0) return 0;

    const eligibleNet = net(
      items.filter((item) => item.doctorId !== referrerId),
    );
    const billDiscountRatio =
      (allNet - (totals.mainDiscountAmount || 0)) / allNet;

    return Math.max(0, eligibleNet * billDiscountRatio);
  };

  const addLine = () => {
    const entry = catalogue.find((c) => c.id === pickId);

    if (!entry) return;

    const clinician = clinicians.find((c) => c.id === doctorId);
    const isService = pickKind === "service";
    const resolved = isService
      ? resolveServiceFields(entry.id, doctorId)
      : null;

    // A doctor-priced type whose clinician has no consultation charge set
    // falls back to the catalogue price above rather than blocking the
    // sale — this surfaces exactly why, so staff know the line may be
    // priced wrong and an admin can fix the doctor's profile.
    if (resolved?.priceWarning) {
      addToast({
        title: "Price may be wrong",
        description: `${resolved.priceWarning} Billed at the catalogue price (NPR ${entry.price.toLocaleString()}) instead.`,
        color: "warning",
        duration: 10000,
      });
    }

    setItems((prev) => [
      ...prev,
      {
        id: `${Date.now()}-${prev.length}`,
        // The source catalogue id lives here, as it already does for every
        // other non-appointment charge on this model.
        appointmentTypeId: entry.id,
        appointmentTypeName: resolved?.appointmentTypeName ?? entry.name,
        price: resolved?.price ?? entry.price,
        quantity: 1,
        amount: resolved?.price ?? entry.price,
        categoryId: resolved?.categoryId,
        commission: resolved ? resolved.commission : 0,
        // Only a clinician's own service earns commission, and only when the
        // appointment type is configured to pay one. A lab test or a box of
        // tablets must not, or attaching a doctor to the visit would quietly
        // pay them a percentage of the pharmacy bill.
        calculateCommission: isService
          ? resolved?.calculateCommission !== false
          : false,
        doctorId: isService ? doctorId || undefined : undefined,
        doctorName: isService ? clinician?.name : undefined,
        performerKind: isService ? clinician?.kind : undefined,
        stockType: pickKind === "medicine" ? "regular" : undefined,
        isTaxable: resolved ? resolved.isTaxable === true : entry.taxable,
        taxRate: resolved
          ? resolved.taxRate
          : (entry as { taxRate?: number }).taxRate,
        hsCode: resolved
          ? resolved.hsCode
          : (entry as { hsCode?: string }).hsCode,
        lineKind: pickKind,
      },
    ]);
    setPickId("");
  };

  const patchLine = (id: string, patch: Partial<AppointmentBillingItem>) =>
    setItems((prev) =>
      prev.map((it) => {
        if (it.id !== id) return it;

        const next = { ...it, ...patch };
        const gross = (next.price || 0) * (next.quantity || 0);
        const itemDiscount =
          next.discountType === "percent"
            ? (gross * (next.discountValue || 0)) / 100
            : next.discountValue || 0;

        next.discountAmount = Math.min(itemDiscount, gross);
        next.amount = gross - next.discountAmount;

        return next;
      }),
    );

  const removeLine = (id: string) =>
    setItems((prev) => prev.filter((it) => it.id !== id));

  const patient = patients.find((p) => p.id === patientId);
  const hasMedicineLine = items.some((it) => it.lineKind === "medicine");
  const isWalkIn = customerType === "walk-in";
  const buyerName = isWalkIn ? walkInName.trim() : patient?.name || "";

  const submit = async () => {
    // Guards every later `await` in this function (the duplicate-open-visit
    // check below included) — without this, two click events dispatched
    // before React re-renders the disabled button both pass validation and
    // both create a real invoice, each with its own IRD-filed number and,
    // for a dispensing bill, its own stock deduction.
    if (submitting) return;
    if (!currentUser || !clinicId) return;

    if (!buyerName) {
      addToast({
        title: isWalkIn ? "Enter the customer's name" : "Select a patient",
        description: isWalkIn
          ? "IRD requires a buyer name on every invoice, including a walk-in sale."
          : "An invoice needs a patient before it can be issued.",
        color: "danger",
      });

      return;
    }

    if (items.length === 0) {
      addToast({
        title: "Nothing to bill",
        description: "Add at least one service, lab test or medicine.",
        color: "danger",
      });

      return;
    }

    // A medicine line at NPR 0 still leaves the shelf — the price field
    // accepts 0, and nothing else checked it, so stock went out with
    // nothing billed for it. Services and lab tests can legitimately be
    // free (a package session is a zero-price line), medicine cannot.
    const unpriced = items.find(
      (it) =>
        !(it.quantity > 0) || (it.lineKind === "medicine" && !(it.price > 0)),
    );

    if (unpriced) {
      addToast({
        title: `${unpriced.appointmentTypeName || "A line"} needs a quantity${
          unpriced.lineKind === "medicine" ? " and a price" : ""
        } above 0`,
        description:
          unpriced.lineKind === "medicine"
            ? "Dispensing medicine at NPR 0 would deduct stock with nothing billed for it."
            : "Set the quantity before issuing the invoice.",
        color: "danger",
      });

      return;
    }

    if (discountValue > 0) {
      if (!canDiscount) {
        addToast({
          title: "Not permitted",
          description: "Your role may not give a discount on an invoice.",
          color: "danger",
        });

        return;
      }
      if (
        discountExceedsCap(
          discountType,
          discountValue,
          totals.subtotal,
          discountCapPercent,
        )
      ) {
        addToast({
          title: "Over your discount limit",
          description: `This discount is over your role's ${discountCapPercent}% limit.`,
          color: "danger",
        });

        return;
      }
    }

    // Set before the first await below (the duplicate-open-visit check) —
    // every validation above this point is synchronous, so this is the
    // earliest point that actually closes the double-click window.
    setSubmitting(true);

    // This counter had no awareness of front office at all. Front office
    // now accumulates a visit's charges on the appointment and files ONE
    // invoice at checkout — and for that whole window the appointment
    // carries no invoice id, so billing the same patient here produced a
    // second, independent IRD filing for charges that were already going
    // to be billed (often with a deposit already collected against them).
    //
    // Scoped to a "service" line only: front-office's pendingVisitItems
    // are consultation/procedure charges, never pharmacy medicine or lab
    // tests (those are their own separate, always-immediate sale/dispense
    // flows that never touch the visit's accumulated items) — so a
    // medicine- or lab-only cart (e.g. fulfilling a prescription) can
    // never actually collide with what the open visit will invoice at
    // checkout. Blocking it anyway stopped legitimate, unrelated pharmacy
    // sales just because the same patient happened to also have an open
    // front-desk visit for something else that day.
    const hasServiceLine = items.some(
      (it) => (it.lineKind || "service") === "service",
    );

    if (!isWalkIn && patient && hasServiceLine) {
      try {
        const { appointmentService } = await import(
          "@/services/appointmentService"
        );
        const { getVisitPaymentGate } = await import(
          "@/services/core/visitBillingCore"
        );
        const patientAppointments =
          await appointmentService.getAppointmentsByPatient(patient.id);
        // getAppointmentsByPatient returns this patient's ENTIRE history,
        // not just today — without the isToday() bound, an old appointment
        // abandoned weeks or months ago (booked, maybe a charge added, then
        // never cancelled or checked out) matched this condition forever
        // and permanently blocked every future Billing Counter sale for
        // that patient. The message also points staff at "the Billing
        // Counter queue," which (like the front-office desk) only ever
        // shows ONE day — a stale visit from another day would never
        // actually appear there, so staff had no way to act on the warning
        // at all. Scoped to today: the one case this guard exists for (a
        // visit that's about to be checked out and invoiced right now).
        const openVisit = patientAppointments.find(
          (a: any) =>
            isToday(a.appointmentDate) &&
            a.status !== "cancelled" &&
            a.status !== "no-show" &&
            !a.billingId &&
            ((a.pendingVisitItems?.length || 0) > 0 ||
              getVisitPaymentGate(a, {
                taxPercentage: settings?.defaultTaxPercentage,
                isTaxEnabled: Boolean(settings?.enableTax),
              }).owed > 0),
        );

        if (openVisit) {
          addToast({
            title: "This patient has an open visit at the front desk",
            description:
              "Their charges are already recorded on that visit and will be invoiced at checkout. Settle it from the Billing Counter queue instead of raising a separate invoice here, or this patient will be billed twice.",
            color: "danger",
            duration: 12000,
          });
          setSubmitting(false);

          return;
        }
      } catch (guardErr) {
        // A failed lookup must not block a legitimate counter sale; the
        // duplicate risk is the lesser of the two failures here.
        console.error("Could not check for an open front-office visit:", guardErr);
      }
    }

    try {
      const firstService = items.find((it) => it.lineKind === "service");
      const clinician = clinicians.find((c) => c.id === doctorId);

      const data: Omit<AppointmentBilling, "id" | "createdAt" | "updatedAt"> = {
        invoiceNumber: "", // assigned by the Java ledger inside createBilling
        clinicId,
        branchId: "",
        // "walk-in" rather than a fabricated patient record: a counter sale to
        // someone who is not a patient must not create one, or the patient
        // list fills up with people who were never treated here.
        patientId: isWalkIn ? "walk-in" : patient!.id,
        patientName: buyerName,
        patientMobile: isWalkIn ? walkInPhone.trim() : undefined,
        // Both are populated from the one input: buyerPan is what the print
        // and Java/IRD payload read, patientPanVat is what the UI displays.
        patientPanVat: customerPan.trim(),
        buyerPan: customerPan.trim(),
        doctorId: firstService?.doctorId || doctorId || "",
        doctorName: firstService?.doctorName || clinician?.name || "",
        // Was hardcoded, so every counter invoice recorded its doctor as
        // "regular" however the doctor was actually configured.
        doctorType: billingDoctorType(
          doctors.find(
            (d) => d.id === (firstService?.doctorId || doctorId || ""),
          ),
        ),
        items,
        // Recomputed here, not trusted from the row state: lines can be added
        // after a percentage was typed, and the payout must follow the invoice
        // that is actually being issued.
        referrals: referrals.length
          ? referrals.map((r) => ({
              ...r,
              commissionAmount:
                (referralBaseFor(r.id) * r.commissionPercentage) / 100,
            }))
          : undefined,
        notes: notes.trim() || undefined,
        invoiceDate: parseLocalDate(invoiceDate),
        subtotal: totals.subtotal,
        discountType,
        discountValue,
        discountAmount: totals.totalDiscount,
        ...(discountValue > 0 && discountReason.trim()
          ? { discountReason: discountReason.trim() }
          : {}),
        itemDiscountAmount: totals.itemDiscountAmount,
        mainDiscountAmount: totals.mainDiscountAmount,
        taxPercentage,
        taxAmount: totals.taxAmount,
        taxableAmount: totals.taxableAmount,
        exemptAmount: totals.exemptAmount,
        totalAmount: totals.totalAmount,
        status: "draft",
        paymentStatus: "unpaid",
        paymentMethod,
        paidAmount: 0,
        balanceAmount: totals.totalAmount,
        createdBy: currentUser.uid,
      } as Omit<AppointmentBilling, "id" | "createdAt" | "updatedAt">;

      // A bill that dispenses medicine cannot use the ledger-first path:
      // stock leaving the shelf is irreversible, so it is committed together
      // with the invoice and an outbox entry, and filed afterwards. See
      // unifiedBillingService for why the two paths differ.
      const dispensing = hasDispensableLines(items);
      const { id, invoiceNumber, ...rest } = dispensing
        ? await createDispensingBill(data)
        : {
            ...(await appointmentBillingService.createBilling(data)),
            filedImmediately: true,
          };

      const queued =
        (rest as { filedImmediately?: boolean }).filedImmediately === false;

      // The Payment method field otherwise did nothing — every counter
      // invoice was saved unpaid regardless of what was picked, and staff
      // had to go find it on the invoice list afterward to actually record
      // the payment. "Credit" is the one method that means deferred/
      // on-account billing, so it alone is left unpaid on purpose.
      if (paymentMethod !== "credit" && totals.totalAmount > 0) {
        try {
          await appointmentBillingService.recordPayment(
            id,
            totals.totalAmount,
            paymentMethod,
            undefined,
            undefined,
            0,
          );
        } catch (paymentErr) {
          console.error(
            "Invoice created but recording its payment failed:",
            paymentErr,
          );
          addToast({
            title: "Invoice created, but not marked paid",
            description:
              "Record the payment manually from the invoice — it's currently showing as unpaid.",
            color: "warning",
            duration: 12000,
          });
        }
      }

      // createBilling (the non-dispensing path) already logs a discount
      // internally; createDispensingBill does not, so that branch needs an
      // explicit entry here or a discount on a dispensing bill goes unlogged.
      if (dispensing && discountValue > 0) {
        auditLogService
          .logDiscountTaxChange({
            performedBy: currentUser.uid,
            performedByName: userData?.displayName,
            clinicId,
            billingId: id,
            invoiceNumber,
            source: "settle",
            after: {
              discountType,
              discountValue,
              reason: discountReason.trim() || undefined,
            },
          })
          .catch((err) =>
            console.error("Error logging billing-counter discount audit event:", err),
          );
      }

      // Close out the prescription this sale fulfilled. Dispensing moved
      // from the pharmacy screen to this counter, but the step that marked
      // the prescription completed stayed behind — so a fulfilled
      // prescription kept showing in "Prescriptions from Doctors" with a
      // live Fulfill Sale button, could be dispensed and charged again
      // (deducting stock each time), and kept the patient parked in the
      // pharmacy queue on the front-office board.
      if (prescriptionId) {
        try {
          const { prescriptionService } = await import(
            "@/services/prescriptionService"
          );

          await prescriptionService.updatePrescription(prescriptionId, {
            status: "completed",
            notes: `Dispensed on invoice ${invoiceNumber} (${new Date().toLocaleDateString()})`,
          } as any);
        } catch (rxErr) {
          // The sale is already filed and the stock already moved, so this
          // must not fail the invoice — but it does need saying, or the
          // prescription silently stays dispensable a second time.
          console.error("Error closing out the fulfilled prescription:", rxErr);
          addToast({
            title: "Prescription still shows as pending",
            description:
              "The sale was completed, but this prescription could not be marked fulfilled — mark it manually so it isn't dispensed twice.",
            color: "warning",
            duration: 12000,
          });
        }
      }

      addToast({
        title: `Invoice ${invoiceNumber} created`,
        description: queued
          ? `${items.length} line(s), NPR ${money(totals.totalAmount)}. Stock deducted; filing with IRD is queued and will complete automatically.`
          : `${items.length} line(s), NPR ${money(totals.totalAmount)}.`,
        color: queued ? "warning" : "success",
      });
      navigate(`/dashboard/appointments-billing/${id}`);
    } catch (error: any) {
      addToast({
        title: "Could not create the invoice",
        description: error?.message || "Please try again.",
        color: "danger",
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="p-6 text-sm text-text-muted">Loading catalogues…</div>
    );
  }

  return (
    <div className="p-4 md:p-6 space-y-4">
      <div className="flex items-center gap-2">
        <IoReceiptOutline className="text-2xl text-primary" />
        <h1 className={title({ size: "sm" })}>Billing Counter</h1>
      </div>
      <p className="text-xs text-text-muted -mt-2">
        One invoice for the whole visit — consultation, lab tests and medicines
        on a single bill and a single IRD invoice number.
      </p>

      <Card>
        <CardHeader className="text-sm font-semibold">Customer</CardHeader>
        <CardBody className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {(
              [
                ["patient", "Registered patient"],
                ["walk-in", "Walk-in"],
              ] as Array<["patient" | "walk-in", string]>
            ).map(([value, label]) => (
              <Button
                key={value}
                size="sm"
                variant={customerType === value ? "solid" : "bordered"}
                onClick={() => setCustomerType(value)}
              >
                {label}
              </Button>
            ))}
          </div>

          <div className="grid gap-3 md:grid-cols-3">
            {isWalkIn ? (
              <>
                <Input
                  isRequired
                  label="Customer name"
                  placeholder="Name for the invoice"
                  value={walkInName}
                  onValueChange={setWalkInName}
                />
                <Input
                  label="Phone (optional)"
                  placeholder="98…"
                  value={walkInPhone}
                  onValueChange={setWalkInPhone}
                />
              </>
            ) : (
              /* A plain Select meant scrolling the clinic's whole patient
                 list to reach one person, with no way to type a name. The
                 service and medicine pickers on this same screen have always
                 been searchable, so this was the odd one out, and it only
                 gets worse as the list grows. Including the mobile in
                 textValue makes it searchable too, which is how the desk
                 tells apart two patients sharing a name. */
              <Autocomplete
                isRequired
                label="Patient"
                placeholder="Search by name or mobile..."
                selectedKey={patientId || null}
                onSelectionChange={(k) => setPatientId(k ? String(k) : "")}
              >
                {patients.map((p) => (
                  <AutocompleteItem
                    key={p.id}
                    textValue={`${p.name}${p.mobile ? ` — ${p.mobile}` : ""}`}
                  >
                    {`${p.name}${p.mobile ? ` — ${p.mobile}` : ""}`}
                  </AutocompleteItem>
                ))}
              </Autocomplete>
            )}
            <Input
              label="Customer PAN (optional)"
              placeholder="e.g. 601234567"
              value={customerPan}
              onValueChange={setCustomerPan}
            />
            <Select
              label="Attending clinician"
              placeholder="Optional — also fills any service line with no clinician"
              selectedKeys={doctorId ? [doctorId] : []}
              onSelectionChange={(k) =>
                selectAttendingClinician(String(Array.from(k)[0] ?? ""))
              }
            >
              {clinicians.map((c) => (
                <SelectItem key={c.id}>
                  {c.kind === "expert" ? `${c.name} (Expert)` : c.name}
                </SelectItem>
              ))}
            </Select>
            <Select
              label="Payment method"
              selectedKeys={[paymentMethod]}
              onSelectionChange={(k) =>
                setPaymentMethod(String(Array.from(k)[0] ?? "cash"))
              }
            >
              <SelectItem key="cash">Cash</SelectItem>
              <SelectItem key="card">Card</SelectItem>
              <SelectItem key="cheque">Cheque</SelectItem>
              <SelectItem key="credit">Credit</SelectItem>
            </Select>
            <Input
              label="Invoice date"
              type="date"
              value={invoiceDate}
              onValueChange={setInvoiceDate}
            />
            <Input
              label="Notes (optional)"
              placeholder="Appears on the invoice"
              value={notes}
              onValueChange={setNotes}
            />
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader className="text-sm font-semibold">Add a line</CardHeader>
        <CardBody className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {(Object.keys(KIND_META) as LineKind[]).map((k) => (
              <Button
                key={k}
                size="sm"
                variant={pickKind === k ? "solid" : "bordered"}
                onClick={() => {
                  setPickKind(k);
                  setPickId("");
                }}
              >
                <span className="flex items-center gap-1.5">
                  {KIND_META[k].icon}
                  {KIND_META[k].label}
                </span>
              </Button>
            ))}
          </div>

          {catalogue.length === 0 ? (
            <p className="text-xs text-warning">
              No {KIND_META[pickKind].label.toLowerCase()} entries are
              configured for this clinic yet.
            </p>
          ) : (
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-[260px] flex-1">
                <Autocomplete
                  label={KIND_META[pickKind].label}
                  placeholder={`Search ${KIND_META[pickKind].label.toLowerCase()}...`}
                  selectedKey={pickId || null}
                  onSelectionChange={(k) => setPickId(k ? String(k) : "")}
                >
                  {catalogue.map((c) => (
                    <AutocompleteItem
                      key={c.id}
                      textValue={`${c.name} — NPR ${money(c.price)}`}
                    >
                      {`${c.name} — NPR ${money(c.price)}`}
                      {/* Medicine only: names the batch the price came from.
                          Dispensing is earliest-expiry-first, so this is
                          often not the newest batch, and without saying so
                          the figure looks wrong against the stock list. */}
                      {"note" in c && (c as { note?: string }).note ? (
                        <span className="text-[11px] text-default-500">
                          {(c as { note?: string }).note}
                        </span>
                      ) : null}
                    </AutocompleteItem>
                  ))}
                </Autocomplete>
              </div>
              <Button color="primary" isDisabled={!pickId} onClick={addLine}>
                <span className="flex items-center gap-1.5">
                  <IoAddOutline /> Add
                </span>
              </Button>
            </div>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader className="text-sm font-semibold">
          Invoice lines ({items.length})
        </CardHeader>
        <CardBody className="space-y-3">
          {items.length === 0 ? (
            <p className="text-xs text-text-muted">
              Nothing added yet. Pick a service, lab test or medicine above.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-default-100">
                  <tr>
                    {[
                      "Kind",
                      "Item",
                      "HS Code",
                      "Clinician / pool",
                      "Inc. %",
                      "Qty",
                      "Rate",
                      "Discount",
                      "Tax",
                      "Amount",
                      "",
                    ].map((h) => (
                      <th
                        key={h}
                        className="px-2 py-1.5 text-left font-semibold whitespace-nowrap"
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {items.map((it) => {
                    const kind = (it.lineKind || "service") as LineKind;

                    return (
                      <tr key={it.id} className="border-t border-default-100">
                        <td className="px-2 py-1">
                          <span
                            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 ${KIND_META[kind].chip}`}
                          >
                            {KIND_META[kind].icon}
                            {KIND_META[kind].label}
                          </span>
                        </td>
                        <td className="px-2 py-1">{it.appointmentTypeName}</td>
                        <td className="px-2 py-1 whitespace-nowrap text-text-muted">
                          {it.hsCode || "-"}
                        </td>
                        <td className="px-2 py-1 w-44">
                          {kind === "service" ? (
                            // Per line, not per invoice: one bill can carry two
                            // clinicians' work, and each earns commission on
                            // their own items only.
                            <select
                              className="w-full rounded border border-border-base bg-surface px-1 py-1 text-xs"
                              value={it.doctorId || ""}
                              onChange={(e) => {
                                const picked = clinicians.find(
                                  (c) => c.id === e.target.value,
                                );

                                // The appointment type's own rate still wins
                                // where it has one; the clinician's default
                                // only fills in behind it.
                                const rate = resolveServiceFields(
                                  it.appointmentTypeId,
                                  e.target.value,
                                );

                                patchLine(it.id, {
                                  doctorId: e.target.value || undefined,
                                  doctorName: picked?.name,
                                  performerKind: picked?.kind,
                                  commission:
                                    rate?.commission ??
                                    defaultCommissionFor(e.target.value),
                                });
                              }}
                            >
                              <option value="">— none —</option>
                              {clinicians.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.kind === "expert"
                                    ? `${c.name} (Expert)`
                                    : c.name}
                                </option>
                              ))}
                            </select>
                          ) : kind === "medicine" ? (
                            <select
                              className="w-full rounded border border-border-base bg-surface px-1 py-1 text-xs"
                              value={it.stockType || "regular"}
                              onChange={(e) =>
                                patchLine(it.id, {
                                  stockType: e.target.value as
                                    | "regular"
                                    | "scheme",
                                })
                              }
                            >
                              <option value="regular">Regular stock</option>
                              <option value="scheme">Scheme stock</option>
                            </select>
                          ) : (
                            <span className="text-text-muted">—</span>
                          )}
                        </td>
                        <td className="px-2 py-1 w-20">
                          {kind === "service" ? (
                            <Input
                              min={0}
                              size="sm"
                              type="number"
                              value={String(it.commission ?? 0)}
                              onValueChange={(v) =>
                                patchLine(it.id, {
                                  commission: Number(v) || 0,
                                  calculateCommission: (Number(v) || 0) > 0,
                                })
                              }
                            />
                          ) : (
                            <span className="text-text-muted">—</span>
                          )}
                        </td>
                        <td className="px-2 py-1 w-20">
                          <Input
                            min={1}
                            size="sm"
                            type="number"
                            value={String(it.quantity)}
                            onValueChange={(v) =>
                              patchLine(it.id, { quantity: Number(v) || 1 })
                            }
                          />
                        </td>
                        <td className="px-2 py-1 w-24">
                          <Input
                            min={0}
                            size="sm"
                            type="number"
                            value={String(it.price)}
                            onValueChange={(v) =>
                              patchLine(it.id, { price: Number(v) || 0 })
                            }
                          />
                        </td>
                        <td className="px-2 py-1 w-36">
                          <div className="flex gap-1">
                            <Input
                              min={0}
                              size="sm"
                              type="number"
                              value={String(it.discountValue || 0)}
                              onValueChange={(v) =>
                                patchLine(it.id, {
                                  discountValue: Number(v) || 0,
                                })
                              }
                            />
                            <select
                              className="rounded border border-border-base bg-surface px-1 text-xs"
                              value={it.discountType || "flat"}
                              onChange={(e) =>
                                patchLine(it.id, {
                                  discountType: e.target.value as
                                    | "flat"
                                    | "percent",
                                })
                              }
                            >
                              <option value="flat">NPR</option>
                              <option value="percent">%</option>
                            </select>
                          </div>
                        </td>
                        <td className="px-2 py-1">
                          <label className="flex items-center gap-1">
                            <input
                              checked={Boolean(it.isTaxable)}
                              type="checkbox"
                              onChange={(e) =>
                                patchLine(it.id, {
                                  isTaxable: e.target.checked,
                                })
                              }
                            />
                            <span className="text-text-muted">
                              {it.isTaxable
                                ? `${it.taxRate ?? settings?.defaultTaxPercentage ?? 0}%`
                                : "Exempt"}
                            </span>
                          </label>
                        </td>
                        <td className="px-2 py-1 text-right font-semibold whitespace-nowrap">
                          {money(it.amount)}
                        </td>
                        <td className="px-2 py-1">
                          <Button
                            isIconOnly
                            color="danger"
                            size="sm"
                            variant="light"
                            onClick={() => removeLine(it.id)}
                          >
                            <IoTrashOutline />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader className="text-sm font-semibold">
          Referred by (optional)
        </CardHeader>
        <CardBody className="space-y-3">
          <p className="text-xs text-text-muted">
            A referrer earns their incentive when the invoice is paid, not when
            it is raised — the same rule every other billing screen follows. It
            is calculated on the discounted amount excluding VAT, and never on
            lines the referrer treated themselves, since that work already earns
            them a treating incentive.
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[240px] flex-1">
              <Select
                label="Referring clinician"
                placeholder="Select who referred this patient"
                selectedKeys={referrerId ? [referrerId] : []}
                onSelectionChange={(k) =>
                  setReferrerId(String(Array.from(k)[0] ?? ""))
                }
              >
                {doctors
                  .filter((d) => !referrals.some((r) => r.id === d.id))
                  .map((d) => (
                    <SelectItem key={d.id}>{d.name}</SelectItem>
                  ))}
              </Select>
            </div>
            <Button
              isDisabled={!referrerId}
              onClick={() => {
                const d = doctors.find((x) => x.id === referrerId);

                if (!d) return;
                setReferrals((prev) => [
                  ...prev,
                  {
                    type: "doctor",
                    id: d.id,
                    name: d.name,
                    commissionPercentage: d.defaultCommission || 0,
                    commissionAmount: 0,
                  },
                ]);
                setReferrerId("");
              }}
            >
              <span className="flex items-center gap-1.5">
                <IoAddOutline /> Add referrer
              </span>
            </Button>
          </div>

          {referrals.length > 0 ? (
            <div className="space-y-2">
              {referrals.map((r, idx) => (
                <div key={r.id} className="flex items-center gap-2 text-xs">
                  <span className="min-w-[160px]">{r.name}</span>
                  <div className="w-24">
                    <Input
                      min={0}
                      size="sm"
                      type="number"
                      value={String(r.commissionPercentage)}
                      onValueChange={(v) =>
                        setReferrals((prev) =>
                          prev.map((x, i) =>
                            i === idx
                              ? {
                                  ...x,
                                  commissionPercentage: Number(v) || 0,
                                  commissionAmount:
                                    (referralBaseFor(r.id) * (Number(v) || 0)) /
                                    100,
                                }
                              : x,
                          ),
                        )
                      }
                    />
                  </div>
                  {(() => {
                    const base = referralBaseFor(r.id);
                    const ownLines = items.filter(
                      (it) => it.doctorId === r.id,
                    ).length;

                    return (
                      <span className="text-text-muted">
                        % of NPR {money(base)} ={" "}
                        <strong>
                          NPR {money((base * r.commissionPercentage) / 100)}
                        </strong>
                        {ownLines > 0 ? (
                          <span className="text-warning">
                            {" "}
                            — excludes {ownLines} line
                            {ownLines > 1 ? "s" : ""} they treated
                          </span>
                        ) : null}
                      </span>
                    );
                  })()}
                  <Button
                    isIconOnly
                    color="danger"
                    size="sm"
                    variant="light"
                    onClick={() =>
                      setReferrals((prev) => prev.filter((_, i) => i !== idx))
                    }
                  >
                    <IoTrashOutline />
                  </Button>
                </div>
              ))}
            </div>
          ) : null}
        </CardBody>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader className="text-sm font-semibold">
            Invoice discount &amp; tax
          </CardHeader>
          <CardBody className="space-y-3">
            <div className="flex items-end gap-2">
              <Input
                isDisabled={!canDiscount}
                label="Discount on the whole bill"
                min={0}
                type="number"
                value={String(discountValue)}
                onValueChange={(v) => setDiscountValue(Number(v) || 0)}
              />
              <select
                className="h-10 rounded border border-border-base bg-surface px-2 text-sm disabled:opacity-50"
                disabled={!canDiscount}
                value={discountType}
                onChange={(e) =>
                  setDiscountType(e.target.value as "flat" | "percent")
                }
              >
                <option value="flat">NPR</option>
                <option value="percent">%</option>
              </select>
            </div>
            {!canDiscount && discountValue > 0 && (
              <p className="text-xs text-danger">
                Your role may not give a discount — ask a permitted role.
              </p>
            )}
            {canDiscount && discountValue > 0 && (
              <div className="space-y-1">
                <select
                  className="h-9 w-full rounded border border-border-base bg-surface px-2 text-sm"
                  value={discountReasonPreset}
                  onChange={(e) => {
                    const preset = e.target.value;

                    setDiscountReasonPreset(preset);
                    setDiscountReason(preset === "Other" ? "" : preset);
                  }}
                >
                  <option value="">Reason (optional)</option>
                  {DISCOUNT_REASON_OPTIONS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
                {discountReasonPreset === "Other" && (
                  <Input
                    label="Specify the reason"
                    value={discountReason}
                    onValueChange={(v) => setDiscountReason(v)}
                  />
                )}
                {discountCapPercent !== null && (
                  <p
                    className={`text-xs ${
                      discountExceedsCap(
                        discountType,
                        discountValue,
                        totals.subtotal,
                        discountCapPercent,
                      )
                        ? "text-danger font-medium"
                        : "text-text-muted"
                    }`}
                  >
                    {discountExceedsCap(
                      discountType,
                      discountValue,
                      totals.subtotal,
                      discountCapPercent,
                    )
                      ? `Over your limit of ${discountCapPercent}%.`
                      : `Up to ${discountCapPercent}% without a higher-capped role.`}
                  </p>
                )}
              </div>
            )}
            <label className="flex items-center gap-2 text-sm">
              <input
                checked={applyTax}
                type="checkbox"
                onChange={(e) => setApplyTax(e.target.checked)}
              />
              Apply {settings?.defaultTaxPercentage ?? 0}% VAT to taxable lines
            </label>
            {applyTax && items.length > 0 && totals.taxableAmount === 0 && (
              <p className="text-xs text-text-muted">
                No line on this invoice is currently marked Taxable, so VAT
                is NPR 0 even with this checked — this toggle only applies
                tax to lines already marked Taxable above, it never marks a
                line taxable on its own. Tick the Tax checkbox on a line to
                charge VAT on it, or fix its tax setting in the catalogue
                (Appointment Types / Test Prices / Medicine) if it should
                always be taxable.
              </p>
            )}
            {hasMedicineLine ? (
              <p className="text-xs text-text-muted">
                This bill dispenses medicine, so stock is deducted when it is
                created — earliest-expiring batches first. Medicine lines are
                repriced from the batches they actually come out of, which can
                differ from the catalogue price shown above.
              </p>
            ) : null}
          </CardBody>
        </Card>

        <Card>
          <CardHeader className="text-sm font-semibold">Totals</CardHeader>
          <CardBody className="space-y-1 text-sm">
            {[
              ["Subtotal", totals.subtotal],
              ["Item discounts", -totals.itemDiscountAmount],
              ["Bill discount", -totals.mainDiscountAmount],
              ["Taxable", totals.taxableAmount],
              ["Exempt", totals.exemptAmount],
              ["VAT", totals.taxAmount],
            ].map(([label, value]) => (
              <div key={String(label)} className="flex justify-between">
                <span className="text-text-muted">{label}</span>
                <span>{money(Number(value))}</span>
              </div>
            ))}
            <div className="flex justify-between border-t border-border-base pt-2 text-base font-semibold">
              <span>Total</span>
              <span>NPR {money(totals.totalAmount)}</span>
            </div>
            <Button
              fullWidth
              className="mt-3"
              color="primary"
              isDisabled={submitting || items.length === 0 || !buyerName}
              onClick={submit}
            >
              {submitting ? "Creating invoice…" : "Create one invoice"}
            </Button>
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
