import { useState, useEffect } from "react";
import { useNavigate, Link } from "react-router-dom";
import {
  IoDocumentTextOutline,
  IoDownloadOutline,
  IoCalendarOutline,
  IoPeopleOutline,
  IoMedicalOutline,
  IoReceiptOutline,
  IoStatsChartOutline,
  IoWalletOutline,
} from "react-icons/io5";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Divider } from "@/components/ui/divider";
import { Chip } from "@/components/ui/chip";
import { Spinner } from "@/components/ui/spinner";
import { addToast } from "@/components/ui/toast";
import { useAuthContext } from "@/context/AuthContext";
import {
  dailyReportService,
  DailyReportData,
  DailyBillingSummary,
} from "@/services/dailyReportService";
import {
  shareOfInvoiceForKind,
  sumNonWalletPayments,
  type RevenueByKind,
} from "@/services/core/cashLedgerCore";
import {
  exportDailyReportToExcel,
  exportDailyReportToPDF,
} from "@/utils/reportExports";
import { patientService } from "@/services/patientService";
import { doctorService } from "@/services/doctorService";
import { expertService } from "@/services/expertService";
import { appointmentTypeService } from "@/services/appointmentTypeService";
import { Patient, Doctor, Expert, AppointmentType } from "@/types/models";
import { todayLocalDateString } from "@/services/core/visitBillingCore";
import { parseLocalDate } from "@/utils/localDate";

/**
 * What each revenue card should count, by what was actually sold.
 *
 * These cards used to filter on `b.type`, i.e. on which collection the
 * invoice came from. That stopped being the same question once the billing
 * counter started putting a consultation, lab tests and medicines on ONE
 * invoice: all three ended up in the appointment collection, so medicines
 * and lab tests sold there were reported as clinical revenue and the
 * Pharmacy and Pathology cards read zero.
 *
 * `revenueByKind` is computed per invoice from its own lines. The fallback
 * below reproduces the old behaviour for any record that lacks it.
 */
const kindSplitOf = (b: DailyBillingSummary): RevenueByKind =>
  b.revenueByKind || {
    clinical: b.type === "appointment" ? b.totalAmount || 0 : 0,
    pathology: b.type === "pathology" ? b.totalAmount || 0 : 0,
    pharmacy: b.type === "pharmacy" ? b.totalAmount || 0 : 0,
  };

const revenueOf = (b: DailyBillingSummary) => b.totalAmount || 0;
const paidOf = (b: DailyBillingSummary) => b.paidAmount || 0;
const balanceOf = (b: DailyBillingSummary) => b.balanceAmount || 0;

const sumByKind = (
  invoices: DailyBillingSummary[],
  kind: keyof RevenueByKind,
  pick: (b: DailyBillingSummary) => number,
): number =>
  invoices.reduce(
    (sum, b) =>
      sum +
      shareOfInvoiceForKind(b.totalAmount || 0, kindSplitOf(b)[kind], pick(b)),
    0,
  );

// Helper function to format date
const formatDate = (date: Date | string): string => {
  const d = parseLocalDate(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");

  return `${month}/${day}/${year}`;
};

// Helper function to format time
const formatTime = (time: string | undefined, dateObj?: Date): string => {
  if (!time) {
    if (dateObj) {
      return dateObj.toLocaleTimeString("en-US", {
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      });
    }

    return "N/A";
  }
  const [hours, minutes] = time.split(":");

  if (!hours || !minutes) return time;
  const hour24 = parseInt(hours, 10);
  const hour12 = hour24 === 0 ? 12 : hour24 > 12 ? hour24 - 12 : hour24;
  const ampm = hour24 >= 12 ? "PM" : "AM";

  return `${hour12}:${minutes} ${ampm}`;
};

// Helper function to format currency
const formatCurrency = (amount: number): string => {
  return `NPR ${Math.round(amount).toLocaleString("en-US")}`;
};

export default function DailyReportPage() {
  const { clinicId, userData } = useAuthContext();
  const navigate = useNavigate();
  // Local calendar date, not toISOString() — that returns the UTC date, so
  // in Nepal (UTC+5:45) the report defaulted to YESTERDAY between midnight
  // and 05:45 local.
  const [selectedDate, setSelectedDate] = useState<string>(
    todayLocalDateString(),
  );
  const [loading, setLoading] = useState(false);
  const [reportData, setReportData] = useState<DailyReportData>({
    patients: [],
    appointments: [],
    billing: [],
    walletTransactions: [],
    cash: {
      depositsCollected: 0,
      directInvoicePayments: 0,
      walletApplied: 0,
      cashRefunded: 0,
      totalCollected: 0,
      byMethod: {},
    },
  });
  const [patients, setPatients] = useState<Patient[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [experts, setExperts] = useState<Expert[]>([]);
  const [appointmentTypes, setAppointmentTypes] = useState<AppointmentType[]>(
    [],
  );
  const [isExporting, setIsExporting] = useState(false);

  const isClinicAdmin = userData?.role === "clinic-admin";

  // Resolve current doctor ID if the user is a doctor
  const [currentDoctorId, setCurrentDoctorId] = useState<string | null>(null);

  useEffect(() => {
    if (!clinicId || !userData?.email) return;
    if (isClinicAdmin) return;

    (async () => {
      try {
        const doc = await doctorService.getDoctorByEmail(
          userData.email!,
          clinicId,
        );

        if (doc) setCurrentDoctorId(doc.id);
      } catch {
        // non-critical
      }
    })();
  }, [clinicId, userData?.email, isClinicAdmin]);

  // Load supporting data (patients, doctors, appointment types) for display; scope by branch when set
  useEffect(() => {
    const loadSupportingData = async () => {
      if (!clinicId) return;

      try {
        const [patientsData, doctorsData, expertsData, appointmentTypesData] =
          await Promise.all([
            patientService.getPatientsByClinic(clinicId),
            doctorService.getDoctorsByClinic(clinicId),
            expertService.getExpertsByClinic(clinicId),
            appointmentTypeService.getActiveAppointmentTypesByClinic(clinicId),
          ]);

        setPatients(patientsData);
        setDoctors(doctorsData);
        setExperts(expertsData);
        setAppointmentTypes(appointmentTypesData);
      } catch (error) {
        console.error("Error loading supporting data:", error);
      }
    };

    loadSupportingData();
  }, [clinicId]);

  // Load daily report data when date changes
  useEffect(() => {
    const loadReportData = async () => {
      if (!clinicId || !selectedDate) return;

      setLoading(true);
      try {
        const date = parseLocalDate(selectedDate);
        const data = await dailyReportService.getDailyReportData(
          clinicId,
          date,
        );

        // Filter data if the user is a doctor
        if (!isClinicAdmin && currentDoctorId) {
          data.appointments = data.appointments.filter(
            (a) => a.doctorId === currentDoctorId,
          );
          data.patients = data.patients.filter(
            (p) => p.doctorId === currentDoctorId,
          );
          // Only show appointment billing for this doctor. Matched by
          // doctorId directly — matching by name failed whenever a
          // billing record's stored doctorName lacked the "Dr. " prefix
          // (front office settle adds it; the billing counter's own
          // line-level doctorName never does), silently hiding a doctor's
          // own invoices and reporting their revenue/collected as zero.
          data.billing = data.billing.filter(
            (b) => b.type === "appointment" && b.doctorId === currentDoctorId,
          );
        }

        setReportData(data);
      } catch (error) {
        console.error("Error loading daily report data:", error);
        addToast({
          title: "Error",
          description: "Failed to load daily report data. Please try again.",
          color: "danger",
        });
      } finally {
        setLoading(false);
      }
    };

    loadReportData();
  }, [clinicId, selectedDate, isClinicAdmin, currentDoctorId, doctors]);

  // Helper functions to get names
  const getPatientNameById = (patientId: string): string => {
    const patient = patients.find((p) => p.id === patientId);

    return patient ? patient.name : "Unknown Patient";
  };

  // A visit can be assigned to a doctor OR an expert — looking up only
  // doctors meant every expert-performed appointment showed "Unknown
  // Doctor" in this table, even though the clinician was known and
  // correctly recorded, just not a doctor.
  const getClinicianNameForAppointment = (appointment: {
    doctorId?: string | null;
    assignedExpertId?: string | null;
  }): string => {
    if (appointment.doctorId && appointment.doctorId !== "unassigned") {
      const doctor = doctors.find((d) => d.id === appointment.doctorId);

      if (doctor) return doctor.name;
    }
    if (appointment.assignedExpertId) {
      const expert = experts.find((e) => e.id === appointment.assignedExpertId);

      if (expert) return `${expert.name} (Expert)`;
    }

    return "Unassigned";
  };

  const getAppointmentTypeNameById = (appointmentTypeId: string): string => {
    const appointmentType = appointmentTypes.find(
      (at) => at.id === appointmentTypeId,
    );

    return appointmentType ? appointmentType.name : "Unknown Type";
  };

  // Helper to check if an invoice was created on the selected date
  const isCreatedOnSelectedDate = (dateObj: Date | string) => {
    const d = parseLocalDate(dateObj);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");

    return `${yyyy}-${mm}-${dd}` === selectedDate;
  };

  // Calculate summary statistics
  const invoicesCreatedToday = reportData.billing.filter((b) =>
    isCreatedOnSelectedDate(b.date),
  );
  // Invoices raised on an earlier day whose dues were collected today.
  const oldInvoices = reportData.billing.filter((b) => !b.isCreatedToday);

  const summaryStats = {
    totalPatients: reportData.patients.length,
    totalAppointments: reportData.appointments.length,
    scheduledAppointments: reportData.appointments.filter(
      (a) => a.status === "scheduled",
    ).length,
    completedAppointments: reportData.appointments.filter(
      (a) => a.status === "completed",
    ).length,
    cancelledAppointments: reportData.appointments.filter(
      (a) => a.status === "cancelled",
    ).length,
    totalInvoices: invoicesCreatedToday.length,
    paidInvoices: invoicesCreatedToday.filter((b) => b.paymentStatus === "paid")
      .length,
    partialInvoices: invoicesCreatedToday.filter(
      (b) => b.paymentStatus === "partial",
    ).length,
    unpaidInvoices: invoicesCreatedToday.filter(
      (b) => b.paymentStatus === "unpaid",
    ).length,
    totalRevenue: invoicesCreatedToday.reduce(
      (sum, b) => sum + (b.totalAmount || 0),
      0,
    ),
    // "Collected" for a revenue card must only count payments against
    // invoices from THIS SAME revenue bucket (created today) — otherwise a
    // same-day payment clearing an OLD invoice's due (e.g. a prior clinical
    // visit) shows up as "Collected" next to a Revenue figure that never
    // included it, making a category look like it collected money it has
    // zero recorded revenue for. That old-due money is now surfaced
    // separately as `*DueCollected` instead of being folded in silently.
    totalRevenueCollected: invoicesCreatedToday.reduce(
      (sum, b) => sum + (b.paidAmount || 0),
      0,
    ),
    totalDueCollected: reportData.billing
      .filter((b) => !b.isCreatedToday)
      .reduce((sum, b) => sum + (b.paidAmount || 0), 0),
    // True total cash received today regardless of when the invoice was
    // created — today's revenue collected + old dues cleared today.
    totalCashCollected: reportData.billing.reduce(
      (sum, b) => sum + (b.paidAmount || 0),
      0,
    ),
    totalDue: invoicesCreatedToday.reduce(
      (sum, b) => sum + (b.balanceAmount || 0),
      0,
    ),
    clinicalRevenue: sumByKind(invoicesCreatedToday, "clinical", revenueOf),
    clinicalRevenueCollected: sumByKind(
      invoicesCreatedToday,
      "clinical",
      paidOf,
    ),
    clinicalDueCollected: sumByKind(oldInvoices, "clinical", paidOf),
    clinicalCashCollected: sumByKind(reportData.billing, "clinical", paidOf),
    clinicalDue: sumByKind(invoicesCreatedToday, "clinical", balanceOf),
    pathologyRevenue: sumByKind(invoicesCreatedToday, "pathology", revenueOf),
    pathologyRevenueCollected: sumByKind(
      invoicesCreatedToday,
      "pathology",
      paidOf,
    ),
    pathologyDueCollected: sumByKind(oldInvoices, "pathology", paidOf),
    pathologyDue: sumByKind(invoicesCreatedToday, "pathology", balanceOf),
    pharmacyRevenue: sumByKind(invoicesCreatedToday, "pharmacy", revenueOf),
    pharmacyRevenueCollected: sumByKind(
      invoicesCreatedToday,
      "pharmacy",
      paidOf,
    ),
    pharmacyDueCollected: sumByKind(oldInvoices, "pharmacy", paidOf),
    pharmacyDue: sumByKind(invoicesCreatedToday, "pharmacy", balanceOf),
  };

  // Handle export
  const handleExportExcel = () => {
    setIsExporting(true);
    try {
      const date = parseLocalDate(selectedDate);

      exportDailyReportToExcel(
        reportData,
        date,
        undefined,
        undefined,
        patients,
        doctors,
        appointmentTypes,
      );
    } catch (error) {
      console.error("Error exporting to Excel:", error);
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportPDF = () => {
    setIsExporting(true);
    try {
      const date = parseLocalDate(selectedDate);

      exportDailyReportToPDF(
        reportData,
        date,
        undefined,
        undefined,
        patients,
        doctors,
        appointmentTypes,
      );
    } catch (error) {
      console.error("Error exporting to PDF:", error);
    } finally {
      setIsExporting(false);
    }
  };

  // Get status color
  const getStatusColor = (status: string) => {
    switch (status?.toLowerCase()) {
      case "scheduled":
        return "primary";
      case "completed":
        return "success";
      case "cancelled":
        return "danger";
      case "no-show":
        return "warning";
      case "in-progress":
        return "secondary";
      default:
        return "default";
    }
  };

  // Get payment status color
  const getPaymentStatusColor = (status: string) => {
    switch (status?.toLowerCase()) {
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

  return (
    <>
      <div className="flex flex-col gap-6">
        {/* Page header */}
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 border-b border-border-base pb-4">
          <div>
            <h1 className="text-[18px] font-bold text-text-main">
              Daily Report
              
            </h1>
            <p className="text-[12px] text-text-muted mt-0.5">
              View and export daily statistics for patients, appointments, and
              finance
            </p>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <div className="w-40 shrink-0 flex flex-col gap-1">
              <span className="text-[10px] font-semibold text-text-muted uppercase tracking-wider pl-0.5">
                Date Filter
              </span>
              <div className="relative">
                <IoCalendarOutline className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-text-muted" />
                <input
                  className="w-full h-8 pl-8 pr-2.5 text-[11.5px] bg-surface border border-border-base rounded-md text-text-main focus:outline-none focus:border-primary transition-colors"
                  type="date"
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                />
              </div>
            </div>
            <button
              className="h-8 px-3 rounded-md text-[11.5px] font-semibold bg-success text-white hover:bg-success/90 transition-colors flex items-center gap-1.5 disabled:opacity-50"
              disabled={loading || isExporting}
              onClick={handleExportExcel}
            >
              <IoDownloadOutline className="w-3.5 h-3.5" />
              {isExporting ? "Exporting..." : "Excel"}
            </button>
            <button
              className="h-8 px-3 rounded-md text-[11.5px] font-semibold bg-primary text-white hover:bg-primary/90 transition-colors flex items-center gap-1.5 disabled:opacity-50"
              disabled={loading || isExporting}
              onClick={handleExportPDF}
            >
              <IoDocumentTextOutline className="w-3.5 h-3.5" />
              {isExporting ? "Exporting..." : "PDF"}
            </button>
          </div>
        </div>

        {loading ? (
          <div className="flex justify-center items-center py-12">
            <Spinner
              color="primary"
              label="Loading daily report..."
              size="lg"
            />
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
              {/* New Patients */}
              <div
                className="bg-surface border border-border-base rounded-md p-3.5 flex flex-col justify-between cursor-pointer hover:border-primary/40 transition-colors shadow-sm min-h-[90px]"
                onClick={() =>
                  navigate(
                    `/dashboard/patients?regStart=${selectedDate}&regEnd=${selectedDate}`,
                  )
                }
              >
                <div className="flex items-start justify-between">
                  <div>
                    <p className="text-[10.5px] font-bold uppercase tracking-wider text-text-muted mb-1">
                      New Patients
                    </p>
                    <p className="text-[16px] font-bold text-text-main leading-none">
                      {summaryStats.totalPatients}
                    </p>
                  </div>
                  <div className="bg-surface-2 p-1.5 rounded flex items-center justify-center">
                    <IoPeopleOutline className="w-4 h-4 text-primary" />
                  </div>
                </div>
              </div>

              {/* Appointments */}
              <div
                className="bg-surface border border-border-base rounded-md p-3.5 flex flex-col justify-between cursor-pointer hover:border-primary/40 transition-colors shadow-sm min-h-[90px]"
                onClick={() =>
                  navigate(`/dashboard/appointments?date=${selectedDate}`)
                }
              >
                <div className="flex items-start justify-between mb-2">
                  <div>
                    <p className="text-[10.5px] font-bold uppercase tracking-wider text-text-muted mb-1">
                      Appointments
                    </p>
                    <p className="text-[16px] font-bold text-text-main leading-none">
                      {summaryStats.totalAppointments}
                    </p>
                  </div>
                  <div className="bg-surface-2 p-1.5 rounded flex items-center justify-center">
                    <IoMedicalOutline className="w-4 h-4 text-primary" />
                  </div>
                </div>
                <p className="text-[9.5px] font-medium text-text-muted flex gap-2">
                  <span className="text-emerald-600 font-semibold">
                    {summaryStats.completedAppointments} completed
                  </span>
                  <span>{summaryStats.cancelledAppointments} cancelled</span>
                </p>
              </div>

              {/* Total Revenue */}
              <div
                className="bg-surface border border-border-base rounded-md p-3.5 flex flex-col justify-between cursor-pointer hover:border-primary/40 transition-colors shadow-sm min-h-[90px]"
                onClick={() =>
                  navigate(
                    `/dashboard/appointments-billing?date=${selectedDate}`,
                  )
                }
              >
                <div className="flex items-start justify-between mb-3">
                  <div>
                    <p className="text-[10.5px] font-bold uppercase tracking-wider text-text-muted mb-1">
                      Total Revenue
                    </p>
                    <p className="text-[15px] font-bold text-text-main leading-none">
                      {formatCurrency(summaryStats.totalRevenue)}
                    </p>
                  </div>
                  <div className="bg-surface-2 p-1.5 rounded flex items-center justify-center">
                    <IoReceiptOutline className="w-4 h-4 text-primary" />
                  </div>
                </div>
                <div className="space-y-1 text-[9.5px]">
                  {summaryStats.totalRevenueCollected > 0 && (
                    <div className="flex justify-between items-center bg-emerald-500/10 text-emerald-600 px-1.5 py-0.5 rounded font-medium">
                      <span>Collected</span>
                      <span>
                        {formatCurrency(summaryStats.totalRevenueCollected)}
                      </span>
                    </div>
                  )}
                  {summaryStats.totalDueCollected > 0 && (
                    <div
                      className="flex justify-between items-center bg-amber-500/10 text-amber-600 px-1.5 py-0.5 rounded font-medium"
                      title="Payments received today against invoices created on OTHER days (old dues cleared) — not part of Total Revenue above"
                    >
                      <span>Old Due Collected</span>
                      <span>
                        {formatCurrency(summaryStats.totalDueCollected)}
                      </span>
                    </div>
                  )}
                  {summaryStats.totalDue > 0 && (
                    <div className="flex justify-between items-center bg-red-500/10 text-red-600 px-1.5 py-0.5 rounded font-medium">
                      <span>Due</span>
                      <span>{formatCurrency(summaryStats.totalDue)}</span>
                    </div>
                  )}
                  {summaryStats.totalRevenueCollected === 0 &&
                    summaryStats.totalDueCollected === 0 &&
                    summaryStats.totalDue === 0 && (
                      <span className="text-text-muted opacity-60">
                        No revenue data
                      </span>
                    )}
                </div>
              </div>

              {/* Clinical Revenue (Appt & Procedure) — ?kind= keeps this
                  distinct from the Total Revenue card above, which
                  deliberately lands on the same list with no kind filter. */}
              <div
                className="bg-surface border border-border-base rounded-md p-3.5 flex flex-col justify-between cursor-pointer hover:border-primary/40 transition-colors shadow-sm min-h-[90px]"
                onClick={() =>
                  navigate(
                    `/dashboard/appointments-billing?date=${selectedDate}&kind=clinical`,
                  )
                }
              >
                <div className="flex items-start justify-between mb-3">
                  <div>
                    <p
                      className="text-[10.5px] font-bold uppercase tracking-wider text-text-muted mb-1"
                      title="Revenue from appointments and procedures (excluding pharmacy and pathology)"
                    >
                      Clinical Revenue
                    </p>
                    <p className="text-[15px] font-bold text-text-main leading-none">
                      {formatCurrency(summaryStats.clinicalRevenue)}
                    </p>
                  </div>
                  <div className="bg-surface-2 p-1.5 rounded flex items-center justify-center">
                    <IoDocumentTextOutline className="w-4 h-4 text-primary" />
                  </div>
                </div>
                <div className="space-y-1 text-[9.5px]">
                  {summaryStats.clinicalRevenueCollected > 0 && (
                    <div className="flex justify-between items-center bg-emerald-500/10 text-emerald-600 px-1.5 py-0.5 rounded font-medium">
                      <span>Collected</span>
                      <span>
                        {formatCurrency(summaryStats.clinicalRevenueCollected)}
                      </span>
                    </div>
                  )}
                  {summaryStats.clinicalDueCollected > 0 && (
                    <div
                      className="flex justify-between items-center bg-amber-500/10 text-amber-600 px-1.5 py-0.5 rounded font-medium"
                      title="Payments received today against clinical invoices created on OTHER days (old dues cleared) — not part of Clinical Revenue above"
                    >
                      <span>Old Due Collected</span>
                      <span>
                        {formatCurrency(summaryStats.clinicalDueCollected)}
                      </span>
                    </div>
                  )}
                  {summaryStats.clinicalDue > 0 && (
                    <div className="flex justify-between items-center bg-red-500/10 text-red-600 px-1.5 py-0.5 rounded font-medium">
                      <span>Due</span>
                      <span>{formatCurrency(summaryStats.clinicalDue)}</span>
                    </div>
                  )}
                  {summaryStats.clinicalRevenueCollected === 0 &&
                    summaryStats.clinicalDueCollected === 0 &&
                    summaryStats.clinicalDue === 0 && (
                      <span className="text-text-muted opacity-60">
                        No revenue data
                      </span>
                    )}
                </div>
              </div>

              {/* Pathology Revenue */}
              <div
                className="bg-surface border border-border-base rounded-md p-3.5 flex flex-col justify-between cursor-pointer hover:border-primary/40 transition-colors shadow-sm min-h-[90px]"
                onClick={() =>
                  navigate(
                    `/dashboard/pathology?tab=billing&date=${selectedDate}`,
                  )
                }
              >
                <div className="flex items-start justify-between mb-3">
                  <div>
                    <p
                      className="text-[10.5px] font-bold uppercase tracking-wider text-text-muted mb-1"
                      title="Revenue from pathology lab"
                    >
                      Pathology Revenue
                    </p>
                    <p className="text-[15px] font-bold text-text-main leading-none">
                      {formatCurrency(summaryStats.pathologyRevenue)}
                    </p>
                  </div>
                  <div className="bg-surface-2 p-1.5 rounded flex items-center justify-center">
                    <IoDocumentTextOutline className="w-4 h-4 text-primary" />
                  </div>
                </div>
                <div className="space-y-1 text-[9.5px]">
                  {summaryStats.pathologyRevenueCollected > 0 && (
                    <div className="flex justify-between items-center bg-emerald-500/10 text-emerald-600 px-1.5 py-0.5 rounded font-medium">
                      <span>Collected</span>
                      <span>
                        {formatCurrency(summaryStats.pathologyRevenueCollected)}
                      </span>
                    </div>
                  )}
                  {summaryStats.pathologyDueCollected > 0 && (
                    <div
                      className="flex justify-between items-center bg-amber-500/10 text-amber-600 px-1.5 py-0.5 rounded font-medium"
                      title="Payments received today against pathology invoices created on OTHER days (old dues cleared) — not part of Pathology Revenue above"
                    >
                      <span>Old Due Collected</span>
                      <span>
                        {formatCurrency(summaryStats.pathologyDueCollected)}
                      </span>
                    </div>
                  )}
                  {summaryStats.pathologyDue > 0 && (
                    <div className="flex justify-between items-center bg-red-500/10 text-red-600 px-1.5 py-0.5 rounded font-medium">
                      <span>Due</span>
                      <span>{formatCurrency(summaryStats.pathologyDue)}</span>
                    </div>
                  )}
                  {summaryStats.pathologyRevenueCollected === 0 &&
                    summaryStats.pathologyDueCollected === 0 &&
                    summaryStats.pathologyDue === 0 && (
                      <span className="text-text-muted opacity-60">
                        No revenue data
                      </span>
                    )}
                </div>
              </div>

              {/* Pharmacy Revenue */}
              <div
                className="bg-surface border border-border-base rounded-md p-3.5 flex flex-col justify-between cursor-pointer hover:border-primary/40 transition-colors shadow-sm min-h-[90px]"
                onClick={() =>
                  navigate(
                    `/dashboard/pharmacy?tab=purchased&date=${selectedDate}`,
                  )
                }
              >
                <div className="flex items-start justify-between mb-3">
                  <div>
                    <p
                      className="text-[10.5px] font-bold uppercase tracking-wider text-text-muted mb-1"
                      title="Revenue from pharmacy purchases"
                    >
                      Pharmacy Revenue
                    </p>
                    <p className="text-[15px] font-bold text-text-main leading-none">
                      {formatCurrency(summaryStats.pharmacyRevenue)}
                    </p>
                  </div>
                  <div className="bg-surface-2 p-1.5 rounded flex items-center justify-center">
                    <IoDocumentTextOutline className="w-4 h-4 text-primary" />
                  </div>
                </div>
                <div className="space-y-1 text-[9.5px]">
                  {summaryStats.pharmacyRevenueCollected > 0 && (
                    <div className="flex justify-between items-center bg-emerald-500/10 text-emerald-600 px-1.5 py-0.5 rounded font-medium">
                      <span>Collected</span>
                      <span>
                        {formatCurrency(summaryStats.pharmacyRevenueCollected)}
                      </span>
                    </div>
                  )}
                  {summaryStats.pharmacyDueCollected > 0 && (
                    <div
                      className="flex justify-between items-center bg-amber-500/10 text-amber-600 px-1.5 py-0.5 rounded font-medium"
                      title="Payments received today against pharmacy invoices created on OTHER days (old dues cleared) — not part of Pharmacy Revenue above"
                    >
                      <span>Old Due Collected</span>
                      <span>
                        {formatCurrency(summaryStats.pharmacyDueCollected)}
                      </span>
                    </div>
                  )}
                  {summaryStats.pharmacyDue > 0 && (
                    <div className="flex justify-between items-center bg-red-500/10 text-red-600 px-1.5 py-0.5 rounded font-medium">
                      <span>Due</span>
                      <span>{formatCurrency(summaryStats.pharmacyDue)}</span>
                    </div>
                  )}
                  {summaryStats.pharmacyRevenueCollected === 0 &&
                    summaryStats.pharmacyDueCollected === 0 &&
                    summaryStats.pharmacyDue === 0 && (
                      <span className="text-text-muted opacity-60">
                        No revenue data
                      </span>
                    )}
                </div>
              </div>

              {/* Total Invoices */}
              <div
                className="bg-surface border border-border-base rounded-md p-3.5 flex flex-col justify-between cursor-pointer hover:border-primary/40 transition-colors shadow-sm min-h-[90px]"
                onClick={() =>
                  navigate(
                    `/dashboard/appointments-billing?date=${selectedDate}`,
                  )
                }
              >
                <div className="flex items-start justify-between mb-3">
                  <div>
                    <p className="text-[10.5px] font-bold uppercase tracking-wider text-text-muted mb-1">
                      Total Invoices
                    </p>
                    <p className="text-[16px] font-bold text-text-main leading-none">
                      {summaryStats.totalInvoices}
                    </p>
                  </div>
                  <div className="bg-surface-2 p-1.5 rounded flex items-center justify-center">
                    <IoStatsChartOutline className="w-4 h-4 text-primary" />
                  </div>
                </div>
                <div className="space-y-1 text-[9.5px]">
                  {summaryStats.paidInvoices > 0 && (
                    <div className="flex justify-between items-center bg-emerald-500/10 text-emerald-600 px-1.5 py-0.5 rounded font-medium">
                      <span>Paid</span>
                      <span>{summaryStats.paidInvoices}</span>
                    </div>
                  )}
                  {summaryStats.partialInvoices > 0 && (
                    <div className="flex justify-between items-center bg-amber-500/10 text-amber-600 px-1.5 py-0.5 rounded font-medium">
                      <span>Partial</span>
                      <span>{summaryStats.partialInvoices}</span>
                    </div>
                  )}
                  {summaryStats.unpaidInvoices > 0 && (
                    <div className="flex justify-between items-center bg-red-500/10 text-red-600 px-1.5 py-0.5 rounded font-medium">
                      <span>Unpaid</span>
                      <span>{summaryStats.unpaidInvoices}</span>
                    </div>
                  )}
                  {summaryStats.totalInvoices === 0 && (
                    <span className="text-text-muted opacity-60">
                      No invoices
                    </span>
                  )}
                </div>
              </div>

              {/* Cash Collection Widget */}
              <div
                className="bg-emerald-50 border border-emerald-200/50 rounded-md p-3.5 flex flex-col justify-between cursor-pointer hover:border-emerald-300 transition-colors shadow-sm min-h-[90px]"
                onClick={() =>
                  navigate(
                    `/dashboard/appointments-billing?date=${selectedDate}`,
                  )
                }
              >
                <div className="flex items-start justify-between mb-3">
                  <div>
                    <p className="text-[10.5px] font-bold uppercase tracking-wider text-emerald-700 mb-1">
                      {!isClinicAdmin && currentDoctorId
                        ? "Collected (Your Invoices)"
                        : "Cash Collection"}
                    </p>
                    {/* Money that physically arrived today. Summing invoice
                        payments alone missed front-desk cash taken for a
                        visit that checks out later (or never), and counted
                        a wallet-funded payment as a fresh collection on the
                        day it was applied rather than the day it was
                        taken. See cashLedgerCore.

                        For a doctor login this is scoped to their OWN
                        invoices instead — reportData.cash is clinic-wide
                        (every doctor's visits, plus pharmacy and lab), and
                        every other card on this page is already scoped to
                        this doctor. */}
                    <p className="text-[16px] font-bold text-emerald-900 leading-none">
                      {formatCurrency(
                        !isClinicAdmin && currentDoctorId
                          ? reportData.billing.reduce(
                              (sum, b) =>
                                sum +
                                (b.paymentsToday && b.paymentsToday.length > 0
                                  ? sumNonWalletPayments(b.paymentsToday)
                                  : b.paidAmount || 0),
                              0,
                            )
                          : reportData.cash.totalCollected,
                      )}
                    </p>
                  </div>
                  <div className="bg-emerald-100 p-1.5 rounded flex items-center justify-center">
                    <IoWalletOutline className="w-4 h-4 text-emerald-700" />
                  </div>
                </div>
                <div className="space-y-1">
                  <span className="inline-flex items-center text-[9px] font-bold text-emerald-700 bg-emerald-100/80 px-1.5 py-0.5 rounded uppercase tracking-widest">
                    Actual Received
                  </span>
                  {!isClinicAdmin && currentDoctorId ? (
                    <p className="text-[10px] text-emerald-800">
                      Paid against your invoices today — visit deposits and
                      clinic-wide totals are on the full Cash Collection
                      report.
                    </p>
                  ) : (
                    <>
                      {reportData.cash.depositsCollected > 0 && (
                        <p className="text-[10px] text-emerald-800">
                          incl. {formatCurrency(reportData.cash.depositsCollected)}{" "}
                          taken as visit deposits
                        </p>
                      )}
                      {reportData.cash.walletApplied > 0 && (
                        <p className="text-[10px] text-emerald-700/80">
                          {formatCurrency(reportData.cash.walletApplied)} applied
                          from wallet (counted when deposited, not today)
                        </p>
                      )}
                      {reportData.cash.cashRefunded > 0 && (
                        <p className="text-[10px] text-rose-700">
                          -{formatCurrency(reportData.cash.cashRefunded)} refunded
                          in cash today
                        </p>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Patients Section — clarity-card, clarity-table */}
            <Card className="clarity-card border border-mountain-200">
              <CardHeader className="px-3 py-2 border-b border-mountain-100">
                <div className="flex items-center gap-2">
                  <IoPeopleOutline className="text-mountain-500" size={18} />
                  <h3 className="text-[13px] font-semibold text-mountain-900">
                    New Patients ({reportData.patients.length})
                  </h3>
                </div>
              </CardHeader>
              <Divider className="border-mountain-100" />
              <CardBody className="p-0">
                {reportData.patients.length === 0 ? (
                  <div className="text-center py-8 text-mountain-500 text-[13px]">
                    No patients registered on {formatDate(selectedDate)}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="clarity-table min-w-full w-full border-collapse">
                      <thead>
                        <tr>
                          <th className="text-left py-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-mountain-500">
                            Name
                          </th>
                          <th className="text-left py-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-mountain-500">
                            Reg Number
                          </th>
                          <th className="text-left py-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-mountain-500">
                            Mobile
                          </th>
                          <th className="text-left py-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-mountain-500">
                            Email
                          </th>
                          <th className="text-left py-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-mountain-500">
                            Registration Date
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {reportData.patients.map((patient) => (
                          <tr
                            key={patient.id}
                            className="border-b border-mountain-100 hover:bg-slate-50"
                          >
                            <td className="py-1.5 px-3 text-[13px] text-mountain-900">
                              <Link
                                className="text-primary hover:underline font-medium"
                                to={`/dashboard/patients/${patient.id}`}
                              >
                                {patient.name}
                              </Link>
                            </td>
                            <td className="py-1.5 px-3 text-[13px] text-mountain-700">
                              {patient.regNumber || "N/A"}
                            </td>
                            <td className="py-1.5 px-3 text-[13px] text-mountain-700">
                              {patient.mobile || "N/A"}
                            </td>
                            <td className="py-1.5 px-3 text-[13px] text-mountain-700">
                              {patient.email || "N/A"}
                            </td>
                            <td className="py-1.5 px-3 text-[13px] text-mountain-700">
                              {formatDate(patient.createdAt)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardBody>
            </Card>

            {/* Appointments Section — clarity-card, clarity-table */}
            <Card className="clarity-card border border-mountain-200">
              <CardHeader className="px-3 py-2 border-b border-mountain-100">
                <div className="flex items-center gap-2">
                  <IoMedicalOutline className="text-mountain-500" size={18} />
                  <h3 className="text-[13px] font-semibold text-mountain-900">
                    Appointments ({reportData.appointments.length})
                  </h3>
                </div>
              </CardHeader>
              <Divider className="border-mountain-100" />
              <CardBody className="p-0">
                {reportData.appointments.length === 0 ? (
                  <div className="text-center py-8 text-mountain-500 text-[13px]">
                    No appointments scheduled for {formatDate(selectedDate)}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="clarity-table min-w-full w-full border-collapse">
                      <thead>
                        <tr>
                          <th className="text-left py-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-mountain-500">
                            Time
                          </th>
                          <th className="text-left py-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-mountain-500">
                            Patient
                          </th>
                          <th className="text-left py-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-mountain-500">
                            Doctor
                          </th>
                          <th className="text-left py-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-mountain-500">
                            Status
                          </th>
                          <th className="text-left py-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-mountain-500">
                            Type
                          </th>
                          <th className="text-left py-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-mountain-500">
                            Reason
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {reportData.appointments.map((appointment) => (
                          <tr
                            key={appointment.id}
                            className="border-b border-mountain-100 hover:bg-slate-50"
                          >
                            <td className="py-1.5 px-3 text-[13px] text-mountain-900">
                              {formatTime(
                                appointment.startTime,
                                appointment.appointmentDate,
                              )}
                            </td>
                            <td className="py-1.5 px-3 text-[13px] text-mountain-700">
                              {patients.some(
                                (p) => p.id === appointment.patientId,
                              ) ? (
                                <Link
                                  className="text-primary hover:underline font-medium"
                                  to={`/dashboard/patients/${appointment.patientId}`}
                                >
                                  {getPatientNameById(appointment.patientId)}
                                </Link>
                              ) : (
                                getPatientNameById(appointment.patientId)
                              )}
                            </td>
                            <td className="py-1.5 px-3 text-[13px] text-mountain-700">
                              {doctors.some(
                                (d) => d.id === appointment.doctorId,
                              ) ? (
                                <Link
                                  className="text-primary hover:underline font-medium"
                                  to={`/dashboard/doctors/${appointment.doctorId}`}
                                >
                                  {getClinicianNameForAppointment(appointment)}
                                </Link>
                              ) : experts.some(
                                  (e) => e.id === appointment.assignedExpertId,
                                ) ? (
                                <Link
                                  className="text-primary hover:underline font-medium"
                                  to={`/dashboard/experts/${appointment.assignedExpertId}`}
                                >
                                  {getClinicianNameForAppointment(appointment)}
                                </Link>
                              ) : (
                                getClinicianNameForAppointment(appointment)
                              )}
                            </td>
                            <td className="py-1.5 px-3">
                              <Chip
                                color={getStatusColor(appointment.status)}
                                size="sm"
                                variant="flat"
                              >
                                {appointment.status}
                              </Chip>
                            </td>
                            <td className="py-1.5 px-3 text-[13px] text-mountain-700">
                              {getAppointmentTypeNameById(
                                appointment.appointmentTypeId,
                              )}
                            </td>
                            <td className="py-1.5 px-3 text-[13px] text-mountain-700">
                              {appointment.reason || "N/A"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardBody>
            </Card>

            {/* Finance Section — clarity-card, clarity-table */}
            <Card className="clarity-card border border-mountain-200">
              <CardHeader className="px-3 py-2 border-b border-mountain-100">
                <div className="flex items-center gap-2">
                  <IoReceiptOutline className="text-mountain-500" size={18} />
                  <h3 className="text-[13px] font-semibold text-mountain-900">
                    Finance - Invoices ({reportData.billing.length})
                  </h3>
                </div>
              </CardHeader>
              <Divider className="border-mountain-100" />
              <CardBody className="p-0">
                {reportData.billing.length === 0 ? (
                  <div className="text-center py-8 text-mountain-500 text-[13px]">
                    No invoices generated on {formatDate(selectedDate)}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="clarity-table min-w-full w-full border-collapse">
                      <thead>
                        <tr>
                          <th className="text-left py-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-mountain-500">
                            Invoice Number
                          </th>
                          <th className="text-left py-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-mountain-500">
                            Patient
                          </th>
                          <th className="text-left py-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-mountain-500">
                            Doctor
                          </th>
                          <th className="text-left py-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-mountain-500">
                            Total Amount
                          </th>
                          <th className="text-left py-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-mountain-500">
                            Payment Status
                          </th>
                          <th className="text-left py-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-mountain-500">
                            Invoice Date
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {reportData.billing.map((billing) => (
                          <tr
                            key={billing.id}
                            className="border-b border-mountain-100 hover:bg-slate-50"
                          >
                            <td className="py-1.5 px-3 text-[13px] font-medium text-mountain-900">
                              <Link
                                className="text-primary hover:underline"
                                to={
                                  billing.type === "pharmacy"
                                    ? `/dashboard/pharmacy/purchase/${billing.id}`
                                    : billing.type === "pathology"
                                      ? `/dashboard/pathology-billing/${billing.id}`
                                      : `/dashboard/appointments-billing/${billing.id}`
                                }
                              >
                                {billing.invoiceNumber}
                              </Link>
                            </td>
                            <td className="py-1.5 px-3 text-[13px] text-mountain-700">
                              {billing.patientId ? (
                                <Link
                                  className="text-primary hover:underline font-medium"
                                  to={`/dashboard/patients/${billing.patientId}`}
                                >
                                  {billing.patientName || "N/A"}
                                </Link>
                              ) : (
                                billing.patientName || "N/A"
                              )}
                            </td>
                            <td className="py-1.5 px-3 text-[13px] text-mountain-700">
                              {billing.doctorId ? (
                                <Link
                                  className="text-primary hover:underline font-medium"
                                  to={`/dashboard/doctors/${billing.doctorId}`}
                                >
                                  {billing.doctorName || "N/A"}
                                </Link>
                              ) : (
                                billing.doctorName || "N/A"
                              )}
                            </td>
                            <td className="py-1.5 px-3 text-[13px] font-semibold text-mountain-900">
                              {formatCurrency(billing.totalAmount || 0)}
                            </td>
                            <td className="py-1.5 px-3">
                              <Chip
                                color={getPaymentStatusColor(
                                  billing.paymentStatus,
                                )}
                                size="sm"
                                variant="flat"
                              >
                                {billing.paymentStatus}
                              </Chip>
                            </td>
                            <td className="py-1.5 px-3 text-[13px] text-mountain-700">
                              {formatDate(billing.date)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardBody>
            </Card>
          </>
        )}
      </div>
    </>
  );
}
