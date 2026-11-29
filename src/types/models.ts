// Core data models for the multi-tenant clinic platform

// Clinic (Tenant) model
export interface Clinic {
  id: string;
  name: string;
  city: string;
  clinicType: string;
  phone: string;
  email: string;
  address?: string; // Added address
  zipCode?: string; // Added zipCode
  state?: string; // Added state
  country?: string; // Added country
  logo?: string;
  panNumber?: string;

  // IRD CBMS Integration Settings
  irdEnabled?: boolean;
  irdEnvironment?: "mock" | "sandbox" | "live";
  irdApiUrl?: string; // Live or Test URL
  irdApiUsername?: string; // Taxpayer Portal Username
  irdApiPassword?: string; // Taxpayer Portal Password
  /**
   * Whether this clinic is VAT-registered. Defaults to true (existing
   * behavior) since CBMS is fundamentally a VAT-context system. When
   * explicitly set false, invoices print IRD Schedule 6's plain "Invoice"
   * format (income-tax-only businesses) instead of Tax/Abbreviated Tax
   * Invoice — no Taxable Amount or VAT rows at all.
   */
  isVatRegistered?: boolean;

  description?: string;
  subscriptionStatus: "active" | "suspended" | "cancelled";
  subscriptionPlan: string;
  subscriptionStartDate: Date;
  subscriptionEndDate?: Date;
  subscriptionType: "monthly" | "yearly"; // Added subscription type field
  // Multi-branch support
  isMultiBranchEnabled: boolean; // Platform admin controls this
  totalBranches?: number; // Current number of branches
  maxBranches?: number; // Maximum branches allowed (based on subscription)
  createdAt: Date;
  updatedAt: Date;
}

// Branch model for multi-branch clinics
export interface Branch {
  id: string;
  clinicId: string; // Parent clinic
  name: string; // Branch name (e.g., "Main Branch", "Downtown Branch")
  code: string; // Unique branch code within clinic (e.g., "MB", "DT")
  address: string;
  city: string;
  phone: string;
  email?: string;
  isMainBranch: boolean; // One branch per clinic should be marked as main
  isActive: boolean;
  managerId?: string; // User ID of the branch admin/manager
  // Branch-specific settings
  operatingHours?: {
    monday?: { open: string; close: string; isOpen: boolean };
    tuesday?: { open: string; close: string; isOpen: boolean };
    wednesday?: { open: string; close: string; isOpen: boolean };
    thursday?: { open: string; close: string; isOpen: boolean };
    friday?: { open: string; close: string; isOpen: boolean };
    saturday?: { open: string; close: string; isOpen: boolean };
    sunday?: { open: string; close: string; isOpen: boolean };
  };
  createdAt: Date;
  updatedAt: Date;
  createdBy: string; // User ID who created the branch
}

// User model with clinic association and role information
export interface User {
  id: string;
  email: string;
  displayName: string;
  photoURL?: string;
  phone?: string;
  clinicId?: string;
  branchId?: string;
  role: UserRole;
  isActive: boolean;
  /** Set when the account was created by accepting an invitation; the
   * security rules verify the granted role and clinic against it. */
  invitationId?: string;
  createdAt: Date;
  updatedAt: Date;
  lastLogin?: Date;
}

// Possible user roles in the system
export type UserRole = "clinic-admin" | "staff" | "doctor" | "expert" | "hr";

// Clinic Type model for categorizing clinics
export interface ClinicType {
  id: string;
  name: string;
  description?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string; // User ID of the creator
}

// Subscription Plan model for different subscription tiers
export interface SubscriptionPlan {
  id: string;
  name: string;
  description: string;
  monthlyPrice: number; // Monthly price in NPR
  yearlyPrice: number; // Yearly price in NPR (should be cheaper than monthly × 12)
  discountedMonthlyPrice?: number; // Optional discounted monthly price in NPR
  discountedYearlyPrice?: number; // Optional discounted yearly price in NPR
  features: string[];
  isActive: boolean;
  maxUsers: number; // Maximum number of users allowed
  maxPatients: number; // Maximum number of patients allowed
  storageLimitGB: number; // Storage limit in GB
  createdAt: Date;
  updatedAt: Date;
}

// Permission definition
export interface Permission {
  id: string;
  name: string;
  description: string;
  resource: string; // e.g., 'patients', 'appointments', 'staff'
  action: "create" | "read" | "update" | "delete" | "manage";
}

// Role with associated permissions
export interface Role {
  id: string;
  clinicId: string | null; // Associated clinic (null for system-defined roles)
  branchId?: string; // Associated branch (null for clinic-wide or system-defined roles)
  name: string;
  description: string;
  permissions: string[]; // Permission IDs
  isDefault: boolean; // Is this a default role for the clinic
  isBranchSpecific: boolean; // Whether this role is specific to a branch
  linkedToDoctor: boolean; // Whether this role is linked to doctors for user creation
  linkedToExpert?: boolean; // Whether this role is linked to experts for user creation
  createdAt: Date;
  updatedAt: Date;
}

// User-Role assignment (many-to-many relationship)
export interface UserRoleAssignment {
  userId: string;
  roleId: string;
  clinicId: string;
}

// Invitation to join a clinic
export interface Invitation {
  id: string;
  email: string;
  clinicId: string;
  role: string; // Role to be assigned upon acceptance
  status: "pending" | "accepted" | "expired";
  invitedBy: string; // User ID who sent the invitation
  invitedAt: Date;
  expiresAt: Date;
  acceptedAt?: Date;
}

// Page model for system pages that can be assigned to clinic types
export interface Page {
  id: string;
  name: string;
  path: string;
  description: string;
  icon?: string;
  isActive: boolean;
  order: number;
  autoAssign?: boolean; // Auto-assign to new clinic types
  showInSidebar?: boolean; // Whether to show this page in the sidebar navigation
  parentId?: string; // For sub-menu functionality - references parent page
  hasSubmenu?: boolean; // Whether this page has child pages
  level?: number; // Depth level (0 = root, 1 = sub-menu, etc.)
  createdAt: Date;
  updatedAt: Date;
}

// ClinicTypePage represents the relation between clinic types and pages
export interface ClinicTypePage {
  id: string;
  clinicTypeId: string;
  pageId: string;
  isEnabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

// Patient model for storing patient information
export interface Patient {
  id: string;
  regNumber: string; // Registration number
  name: string;
  address: string;
  mobile: string;
  email?: string;
  gender: "male" | "female" | "other";
  dob: Date; // Date of birth
  bsDate?: Date; // B.S Date (Bikram Sambat)
  bloodGroup?: "A+" | "A-" | "B+" | "B-" | "AB+" | "AB-" | "O+" | "O-";
  age: string | number;
  referredBy?: string;
  phone?: string;
  patientPanVat?: string;
  picture?: string; // URL to the patient's picture
  doctorId: string; // ID of the assigned doctor
  assignedExpertId?: string; // ID of the assigned expert (optional)
  medicalConditions: string[]; // Array of medical conditions
  clinicId: string; // Associated clinic
  branchId: string; // Associated branch
  isActive: boolean;
  isCritical: boolean; // Critical patient indicator
  criticalReason?: string; // Optional reason for critical status
  criticalDate?: Date; // Date when marked as critical
  referralPartnerId?: string; // Linked referral partner
  referrals?: Array<{
    type: "referral-partner" | "doctor" | "expert" | "staff";
    id: string;
    name: string;
    commissionPercentage: number;
    referredById?: string; // Optional specific doctor/expert associated with this partner
    referredByName?: string; // Name of specific doctor/expert
  }>;
  walletBalance?: number; // Total available advance deposit balance
  /** Procedures a clinician planned for a later visit; no charge until performed. */
  plannedProcedures?: Array<{
    appointmentTypeId: string;
    name: string;
    recommendedBy: string;
    recommendedAt: Date;
    performedBy?: string;
  }>;
  /** True when dob was derived from an age typed at intake. */
  dobApproximate?: boolean;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string; // User ID who created the patient record
}

// Wallet Transaction model for recording patient deposits and deductions
export interface WalletTransaction {
  id: string;
  patientId: string;
  clinicId: string;
  branchId: string;
  type: "deposit" | "deduction" | "refund";
  amount: number;
  paymentMethod?: string; // e.g. "cash", "card" for deposits
  referenceId?: string; // invoiceId or patientPackageId depending on referenceType, or external reference for deposit
  // Disambiguates what referenceId actually points to — a deduction can be
  // either "paying an invoice with wallet funds" (referenceId = invoice id,
  // links to Appointment Billing) or "consuming a package session"
  // (referenceId = patientPackage id, which has no invoice page at all).
  // Missing on old transactions predating this field — treat as "invoice"
  // for backward compatibility with existing deduction rows.
  referenceType?: "invoice" | "package" | "appointment";
  /** The eSewa / Khalti / card / bank transaction id — distinct from referenceId. */
  paymentReference?: string;
  notes?: string;
  createdAt: Date;
  createdBy: string;
}

// Treatment Category model for categorizing services/appointment types
export interface TreatmentCategory {
  id: string;
  name: string;
  description?: string;
  clinicId: string;
  branchId?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Treatment Package model for selling bulk sessions that fund the wallet
export interface TreatmentPackage {
  id: string;
  name: string;
  description?: string;
  price: number; // The cost the patient pays
  walletCreditAmount: number; // The amount credited to their wallet (usually same as price)
  totalSessions?: number; // Visual tracking of sessions
  validityDays?: number; // Expiration period from purchase date
  clinicId: string;
  branchId?: string;
  isActive: boolean;
  // Same category-driven commission model as AppointmentType — whether
  // consuming a session of this package earns the performing clinician a
  // commission, and at what rate, configured once on the package instead
  // of relying solely on the clinician's own blanket default.
  calculateCommission?: boolean; // false = never earns commission on this package's sessions, regardless of clinician defaults
  defaultCommission?: number; // this package's own commission %, taking priority over the performing clinician's own default when set
  /** VAT on the sale invoice, gated by the clinic master switch like an AppointmentType. Absent → not taxable. */
  isTaxable?: boolean;
  taxRate?: number;
  /** Who performs a session of this package. Absent → "expert". */
  sessionPerformerKind?: "expert" | "doctor" | "either";
  /** Prefilled performer for sessions. */
  defaultPerformerId?: string;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

export interface PackageSessionTicket {
  sessionNumber: number;
  status: "pending" | "in-progress" | "completed";
  appointmentId?: string;
  clinicianId?: string;
  clinicianName?: string;
  consumedAt?: Date;
}

// Patient Package model for tracking purchased packages and their consumed sessions
export interface PatientPackage {
  id: string;
  patientId: string;
  packageId: string;
  packageName: string;
  clinicId: string;
  branchId: string;
  totalSessions: number;
  usedSessions: number;
  billingId?: string; // Links to the AppointmentBilling invoice this package was sold on
  /**
   * ONE per-session value, fixed at sale (walletCreditAmount / totalSessions,
   * 2 dp) and used by the wallet deduction at consume, the refund cap and
   * the session line's commission base alike — they used to be computed
   * three ways. Legacy packages are backfilled with the whole-rupee figure
   * they had been deducting.
   */
  perSessionValue?: number;
  sessions?: PackageSessionTicket[]; // Explicit ticket tracking
  sessionHistory?: {
    consumedAt: Date;
    appointmentId: string;
    clinicianId?: string;
    clinicianName?: string;
  }[];
  status: "active" | "completed" | "expired" | "refunded";
  expiresAt?: Date;
  /**
   * When the NEXT pending session is expected — set by staff (optional),
   * shown next to that ticket in the Session Checklist and printable as a
   * take-home slip. Distinct from expiresAt (the whole package's deadline):
   * this is a specific appointment date, not a window. Cleared/replaced
   * each time it's updated; not auto-set by consumeSession itself (staff
   * picks the date, since only they know when the patient is actually
   * coming back).
   */
  nextVisitDate?: Date;
  // Set when unused sessions are refunded (see patientPackageService.refundUnusedSessions)
  refundedAt?: Date;
  refundedAmount?: number;
  refundReason?: string;
  refundedSessions?: number; // How many unused sessions were refunded
  /** How the refund was actually given back — "wallet" (store credit, the historical default) or cash/card/other (handed back directly, outside the app). */
  refundMethod?: string;
  /**
   * Internal concurrency guard — see refundUnusedSessions. Claimed
   * transactionally right before any wallet/commission/credit-note side
   * effect runs, so a second overlapping refund attempt (two tabs, a
   * double-click, or a concurrent consumeSession changing usedSessions
   * mid-flight) is rejected before it can double-apply money, rather than
   * after. Expires after a short window so a call that dies mid-flight
   * doesn't permanently strand the package. Never read or shown anywhere
   * outside that one function.
   */
  refundClaimedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Appointment Type model for configurable appointment types with pricing in Nepali Rupees
export interface AppointmentType {
  id: string;
  name: string;
  price: number; // Price in Nepali Rupees (NPR)
  clinicId: string; // Associated clinic
  branchId?: string; // Associated branch (optional for individual clinics)
  isActive: boolean;
  categoryId?: string; // Reference to TreatmentCategory
  color?: string; // Color identifier for theme-dynamic blinking rows
  billAtFrontDesk?: boolean; // Whether to bill automatically at check-in
  calculateCommission?: boolean; // Whether to include in doctor/expert commission calculations
  /** Whether this specific service is taxable — sourced automatically into
   * invoice items billed for this type, instead of staff manually toggling
   * tax per invoice regardless of what service is actually being charged. */
  isTaxable?: boolean;
  /** VAT %, e.g. 13. Only meaningful when isTaxable is true. Falls back to
   * the clinic's defaultTaxPercentage when unset (a type can be taxable
   * without specifying its own rate). */
  taxRate?: number;
  /** Tax classification code. Per VAT Rules 2053 r.17, mandatory only for
   * imported goods, optional for domestic goods, and not applicable to
   * services at all — most types here will correctly have none. Set once
   * here and copied onto every invoice line billed for this type. */
  hsCode?: string;
  /** This service's own commission %, taking priority over the performing
   * clinician's blanket defaultCommission when set. Only meaningful when
   * calculateCommission isn't false. Blank/unset falls back to the
   * clinician's own default, exactly as before this field existed. */
  defaultCommission?: number;
  /**
   * Where this type's price comes from. "doctor" bills the performing
   * doctor's own consultationCharge (the consultation); "catalogue" bills
   * `price`. Replaces the substring test on the type's NAME ("consult")
   * that decided this before. Absent on legacy types → "catalogue".
   */
  pricedBy?: "catalogue" | "doctor";
  /** Who performs this service. Absent → "either". */
  performerKind?: "doctor" | "expert" | "either";
  /** Which clinical log the procedure sheet shows for it. Absent → "none". */
  procedureLog?: "none" | "laser";
  createdAt: Date;
  updatedAt: Date;
  createdBy: string; // User ID who created the appointment type
}

// Appointment model for patient appointments
export interface Appointment {
  id: string;
  patientId: string;
  clinicId: string;
  branchId: string; // Associated branch
  doctorId: string;
  assignedExpertId?: string;
  appointmentDate: Date;
  appointmentBS?: Date; // B.S Date
  startTime?: string;
  endTime?: string;
  appointmentTypeId: string; // Reference to AppointmentType
  appointmentType:
  | "initial"
  | "followup"
  | "emergency"
  | "routine"
  | "screening"
  | "vaccination"
  | "lab-review"
  | "pre-op"
  | "post-op"
  | "therapy"; // Keep for backward compatibility
  status:
  | "scheduled"
  | "confirmed"
  | "in-progress"
  | "completed"
  | "cancelled"
  | "no-show";
  reason?: string; // Reason for the appointment visit
  notes?: string;
  registrationDate: Date;
  billingId?: string | null;
  billingStatus?: "unpaid" | "partial" | "paid" | null;
  paymentStatus?: "unpaid" | "partial" | "paid" | null;
  consultationBillingId?: string | null;
  consultationBillingStatus?: "unpaid" | "partial" | "paid" | null;
  /**
   * Charges accumulated during the visit (consultation fee, procedure items,
   * booked-type fees) that have not yet been filed as a real invoice. Nothing
   * is a locked, IRD-filed document until checkout runs calculateInvoiceTotals
   * + createBilling once over this whole array — see
   * "One Invoice Per Visit: Deposit at Check-in, Bill at Checkout".
   */
  pendingVisitItems?: AppointmentBillingItem[];
  /** Referral commissions accumulated mid-visit alongside pendingVisitItems, merged at checkout. */
  pendingVisitReferrals?: AppointmentBilling["referrals"];
  /**
   * A visit-level discount, settable wherever a permitted role is asked for
   * one — Quick Intake (gates the wallet deposit down before it's taken) and
   * the settle sheet (the final say, pre-filled from whatever's here). Every
   * change is recorded in pendingVisitDiscountHistory.
   */
  pendingVisitDiscountType?: "flat" | "percent";
  pendingVisitDiscountValue?: number;
  /** Why the current pendingVisitDiscountType/Value was given — the latest entry's reason once it's in pendingVisitDiscountHistory too. */
  pendingVisitDiscountReason?: string | null;
  /**
   * Set on the sibling appointments Quick Intake creates for extra
   * clinicians on a multi-clinician visit. Their charges are all appended
   * to the PRIMARY appointment's pendingVisitItems, so these legitimately
   * have none of their own — without this marker, checkout cannot tell
   * them apart from a genuinely unbilled visit and would fabricate a
   * duplicate catalogue-price invoice for a fee already billed.
   */
  billedOnAppointmentId?: string;
  /**
   * When triage vitals were recorded. Structured replacement for the
   * "[Triage Vitals Recorded]" substring that used to live in `notes` and
   * drive both the patient's stage and the checkout gate — a user-editable
   * free-text field that other flows append to, so the marker could be
   * erased by an unrelated edit or typed by hand to fake documentation.
   */
  triageCompletedAt?: Date;
  triageRecordedBy?: string;
  /** Running total deposited into the patient's wallet for this visit specifically. Derived cache — source of truth is the tagged wallet transactions. */
  depositedAmount?: number;
  /** The wallet ledger rows behind depositedAmount. Invariant: their amounts sum to it. */
  depositTxnIds?: string[];
  /**
   * The share of depositedAmount that was taken OUT of the wallet as standing
   * credit at check-in (the rest is cash/card paid in and still held in the
   * wallet). Checkout applies this share without deducting the wallet again;
   * a no-show returns it. Deriving it from depositedAmount alone charged the
   * credit twice.
   */
  depositFromCredit?: number;
  /** Set when the last check-in deposit attempt failed after the fee was put on the visit; cleared when one succeeds. */
  checkInDepositFailedAt?: Date | null;
  /**
   * Internal-only claim marker for a cancel/no-show's deposit-to-wallet
   * refund — set right before the refund is issued, so a retry after the
   * refund succeeded but the status write failed can't re-refund the same
   * deposit. Self-expires after 60s (see appointmentService.claimVisitReversal)
   * so a genuinely abandoned attempt doesn't strand the visit forever.
   */
  depositReversalClaimedAt?: Date;
  checkoutCompleted?: boolean;
  /** When the patient actually arrived; wait time and escalation run from here, not from creation. */
  checkedInAt?: Date;
  closedAt?: Date;
  cancelReason?: string;
  /** Who sent the patient to a cabin without triage (permissioned). */
  triageSkippedBy?: string;
  /** 0 (absent) for the first filing; incremented by a reissue. Drives the idempotency key. */
  invoiceRevision?: number;
  /** Invoices this visit filed and later voided by a reissue; never treated as live. */
  voidedInvoiceIds?: string[];
  /** Every change to the visit discount, so it is auditable and resettable. */
  pendingVisitDiscountHistory?: Array<{
    from: { type: "flat" | "percent"; value: number } | null;
    to: { type: "flat" | "percent"; value: number } | null;
    by: string;
    at: Date;
    reason?: string;
  }>;
  /** Typed replacement for the untyped recommendedProcedure blob. */
  recommendedItems?: VisitRecommendedItem[];
  /** Structured clinical log entries recorded during the visit. */
  procedureLog?: VisitProcedureLogEntry[];
  /** Set when a visit closes with no chargeable line and therefore no invoice. */
  unbilledClosure?: {
    items: AppointmentBillingItem[];
    reason: "no-chargeable-lines" | "prepaid-session";
    at: Date;
    by: string;
  };
  doctorConsultationCompleted?: boolean;
  cabinName?: string;
  patientPackageId?: string; // Links this appointment to a specific active package session
  /** Patient temporarily stepped out / paused mid-visit — surfaced on the
   * front-office board as a static "On Hold" indicator instead of a
   * ticking wait-time counter, and excluded from the >30min auto-urgent
   * escalation, so a legitimate pause doesn't look like neglect. */
  onHold?: boolean;
  onHoldReason?: string;
  /** Manually flagged by front-office staff for a clinically-urgent walk-in
   * (e.g. visibly distressed patient) — independent of the >30min
   * auto-urgent wait-time escalation, since that only fires after a long
   * wait and this needs to surface immediately regardless of wait time. */
  isUrgent?: boolean;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Doctor model for storing doctor information
export interface Doctor {
  id: string;
  name: string;
  doctorType: "regular" | "visiting";
  defaultCommission: number;
  speciality: string;
  phone: string;
  email?: string;
  nmcNumber: string; // NMC License Number
  clinicId: string;
  branchId: string; // Associated branch
  isActive: boolean;
  isDeleted?: boolean; // Soft delete flag - deleted doctors won't show in list
  /** Live day-to-day presence at the clinic (checked in today, on break,
   * etc.) — distinct from `isActive`, which is an account-enabled flag set
   * in settings, not a daily status. `undefined` is treated as on-duty so
   * existing records aren't silently hidden from routing the day this
   * field is introduced. */
  isOnDuty?: boolean;
  totalCommissionBalance?: number; // Current pending balance to be paid
  totalCommissionEarned?: number; // Lifetime total commission earned
  consultationCharge?: number; // Custom charge per doctor consultation
  /** Room the triage sheet pre-selects for this doctor. */
  defaultRoomId?: string;
  monthlyTarget?: number; // Monthly business target
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Expert model for storing expert information (similar to Doctor)
export interface Expert {
  id: string;
  name: string;
  expertType: "regular" | "visiting";
  defaultCommission: number;
  speciality: string;
  phone: string;
  email?: string;
  licenseNumber: string; // Expert License/Registration Number
  clinicId: string;
  branchId: string; // Associated branch
  isActive: boolean;
  isDeleted?: boolean; // Soft delete flag
  /** See `Doctor.isOnDuty` — same meaning, same "undefined = on-duty"
   * default. */
  isOnDuty?: boolean;
  /** Room the triage sheet pre-selects for this expert. */
  defaultRoomId?: string;
  totalCommissionBalance?: number; // Current pending balance to be paid
  totalCommissionEarned?: number; // Lifetime total commission earned
  monthlyTarget?: number; // Monthly business target
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Referral Partner model for managing external referral sources with commissions
export interface ReferralPartner {
  id: string;
  name: string;
  phone: string;
  email?: string;
  address?: string;
  partnerType: "individual" | "lab" | "clinic" | "other";
  defaultCommission: number; // Commission percentage (e.g., 10 for 10%)
  clinicId: string;
  branchId: string; // Associated branch
  isActive: boolean;
  isDeleted?: boolean; // Soft delete flag
  totalCommissionBalance?: number; // Current pending balance to be paid
  totalCommissionEarned?: number; // Lifetime total commission earned
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Doctor Speciality model for managing medical specialities
export interface DoctorSpeciality {
  id: string;
  name: string; // Display name (e.g., "General Medicine")
  key: string; // Unique key (e.g., "general-medicine")
  description?: string; // Optional description
  isActive: boolean;
  clinicId: string;
  branchId: string; // Associated branch
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Medical Report Field model for configurable fields in patient medical reports
export interface MedicalReportField {
  id: string;
  fieldLabel: string; // Field name/label
  fieldKey: string; // Unique key for the field
  fieldType:
  | "text"
  | "textarea"
  | "select"
  | "checkbox"
  | "radio"
  | "number"
  | "date"
  | "yes-no";
  options?: string[]; // For select, radio, checkbox types
  placeholder?: string;
  description?: string;
  isRequired: boolean;
  isActive: boolean;
  displayOrder: number; // Display order
  clinicId: string;
  branchId: string; // Associated branch
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Medical Report Response model for storing patient responses to medical report fields
export interface MedicalReportResponse {
  id: string;
  clinicId: string;
  branchId: string; // Associated branch
  patientId: string;
  fieldValues: Record<string, any>; // Field key to value mapping
  submittedBy: string;
  submittedByName?: string; // Display name of the submitter, for listing
  submittedAt: Date;
  updatedAt: Date;
}

// Medical Document model for storing patient documents with just note and file
export interface MedicalDocument {
  id: string;
  patientId: string;
  clinicId: string;
  note: string; // Simple note/description
  file?: string; // Firebase Storage File URL
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

// X-ray Record model for storing patient X-ray information with just note and file
export interface XrayRecord {
  id: string;
  patientId: string;
  clinicId: string;
  note: string; // Simple note/description
  file?: string; // Firebase Storage File URL for X-ray image
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

// Notes Section model for configurable note sections in patient notes
export interface NotesSection {
  id: string;
  sectionLabel: string; // Section name/label
  sectionKey: string; // Unique key for the section
  description?: string;
  isActive: boolean;
  displayOrder: number; // Display order
  clinicId: string;
  branchId: string; // Associated branch
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Patient Notes model for storing patient notes content
export interface PatientNotes {
  id: string;
  clinicId: string;
  branchId: string; // Associated branch
  patientId: string;
  sectionValues: Record<string, string>; // Section key to content mapping
  lastModifiedBy: string;
  lastModifiedAt: Date;
  createdAt: Date;
}

// Individual Patient Note Entry model for timestamped note entries
export interface PatientNoteEntry {
  id: string;
  clinicId: string;
  branchId: string; // Associated branch
  patientId: string;
  sectionKey: string;
  sectionLabel: string; // Store label for display purposes
  content: string;
  createdBy: string;
  createdAt: Date;
}

// Medicine Brand model for organizing medicines by brands
export interface MedicineBrand {
  id: string;
  name: string;
  description?: string;
  manufacturer?: string;
  isActive: boolean;
  clinicId: string;
  branchId: string; // Associated branch
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Medicine Category model for categorizing medicines
export interface MedicineCategory {
  id: string;
  name: string;
  description?: string;
  isActive: boolean;
  clinicId: string;
  branchId: string; // Associated branch
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Medicine model for storing medicine information
export interface Medicine {
  id: string;
  name: string;
  genericName?: string;
  brandId?: string; // Reference to MedicineBrand
  categoryId?: string; // Reference to MedicineCategory
  type: string;
  strength?: string; // e.g., "500mg", "10ml"
  unit: "tablet" | "capsule" | "ml" | "bottle" | "vial" | "tube" | "piece";
  description?: string;
  manufacturer?: string;
  supplierId?: string; // Reference to Supplier
  batchNumber?: string;
  expiryDate?: Date;
  price?: number; // Price per unit in NPR (null for non-medicine-selling clinics)
  costPrice?: number; // Cost price for profit calculation
  barcode?: string;
  prescriptionRequired: boolean;
  isActive: boolean;
  isVatApplied: boolean;
  vatPercentage: number;
  /** Tax classification code. Per VAT Rules 2053 r.17, mandatory only when
   * this medicine is imported — optional for domestically-made ones. Set
   * once here and copied onto every invoice line dispensing it. */
  hsCode?: string;
  clinicId: string;
  branchId: string; // Associated branch
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Medicine Stock model for inventory management
export interface MedicineStock {
  id: string;
  medicineId: string;
  currentStock: number;
  schemeStock: number; // Scheme stock quantity (doctor-received medicines)
  minimumStock: number;
  maximumStock?: number;
  reorderLevel: number;
  lastRestocked?: Date;
  location?: string; // Storage location in clinic
  clinicId: string;
  branchId: string; // Associated branch
  batchNumber?: string; // Batch number for this specific stock
  expiryDate?: Date; // Expiry date for this specific stock
  manufactureDate?: Date; // Manufacturing date for this batch
  costPrice?: number; // Cost price (purchase price) for this batch
  salePrice?: number; // Sale price (selling price) for this batch
  schemePrice?: number; // Scheme price (selling price for scheme stock) for this batch
  supplierId?: string; // Supplier of this batch
  invoiceNumber?: string; // Invoice number associated with this batch
  createdAt: Date;
  updatedAt: Date;
  updatedBy: string;
}

// Stock Transaction model for tracking stock movements
export interface StockTransaction {
  id: string;
  medicineId: string;
  type:
  | "purchase"
  | "sale"
  | "adjustment"
  | "deduction"
  | "expired"
  | "damaged"
  /** Patient returning medicine back to the pharmacy — stock increases.
   * Written both here (manual entry) and by the sales-return/credit-note
   * restoration path in unifiedBillingService.ts/pharmacyService.ts. */
  | "returned"
  /** Pharmacy returning stock to its supplier — stock decreases. Distinct
   * from "returned" above, which moves stock the opposite direction. */
  | "purchaseReturn";
  quantity: number;
  previousStock: number;
  newStock: number;
  unitPrice?: number; // Price at time of transaction (legacy)
  totalAmount?: number;
  batchNumber?: string;
  expiryDate?: Date;
  manufacturer?: string; // Manufacturer for this batch
  supplierId?: string;
  invoiceNumber?: string;
  reason?: string; // For adjustments, expired, damaged items
  referenceId?: string; // Reference to sale invoice, purchase order, etc.
  isSchemeStock?: boolean; // Flag indicating if this transaction is for scheme stock
  salePrice?: number; // Sale price for this specific refill/transaction
  costPrice?: number; // Cost price for this specific refill/transaction
  schemePrice?: number; // Scheme stock sale price (if isSchemeStock is true)
  clinicId: string;
  branchId: string; // Associated branch
  createdAt: Date;
  createdBy: string;
}

// Supplier model for medicine suppliers
export interface Supplier {
  id: string;
  name: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  address?: string;
  licenseNumber?: string;
  isActive: boolean;
  clinicId: string;
  branchId: string; // Associated branch
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Purchase Order model for medicine purchases
export interface PurchaseOrder {
  id: string;
  orderNumber: string;
  supplierId: string;
  orderDate: Date;
  expectedDeliveryDate?: Date;
  status: "pending" | "ordered" | "received" | "cancelled";
  items: PurchaseOrderItem[];
  subtotal: number;
  tax?: number;
  discount?: number;
  totalAmount: number;
  notes?: string;
  clinicId: string;
  branchId: string; // Associated branch
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Purchase Order Item model
export interface PurchaseOrderItem {
  medicineId: string;
  medicineName: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  batchNumber?: string;
  expiryDate?: Date;
}

// Enhanced Clinic model to include medicine selling capability
export interface ClinicSettings {
  id: string;
  clinicId: string;
  sellsMedicines: boolean; // Whether clinic sells medicines or just prescribes
  enableInventoryManagement: boolean;
  enableLowStockAlerts: boolean;
  lowStockThreshold?: number; // Threshold for low stock alerts
  enableExpiryAlerts?: boolean; // Whether to enable expiry alerts
  expiryAlertDays?: number; // Days before expiry to alert
  defaultMarkupPercentage?: number; // Default markup for medicine pricing
  taxRate?: number; // Tax rate for medicine sales
  allowNegativeStock: boolean;
  requireBatchTracking: boolean;
  requireExpiryTracking: boolean;
  autoGenerateBarcode: boolean;

  irdEnabled?: boolean;
  irdEnvironment?: "mock" | "sandbox" | "live";
  irdApiUrl?: string;
  irdApiUsername?: string;
  irdApiPassword?: string;

  createdAt: Date;
  updatedAt: Date;
  updatedBy: string;
}

// Visitor model for Front Office - Manage Visitors
export interface Visitor {
  id: string;
  clinicId: string;
  branchId: string; // Associated branch
  purpose: string;
  name: string;
  phone: string;
  date: Date;
  notes?: string;
  createdBy: string; // User ID who created the visitor record
  createdAt: Date;
  updatedAt: Date;
}

// Call Log model for Front Office - Manage Call Logs
export interface CallLog {
  id: string;
  clinicId: string;
  branchId: string; // Associated branch
  name: string;
  phone: string;
  receivedOn: Date;
  callType: "incoming" | "outgoing";
  notes?: string;
  createdBy: string; // User ID who created the call log record
  createdAt: Date;
  updatedAt: Date;
}

// ============= PHARMACY MANAGEMENT MODELS =============

// Item model for non-medicine inventory items
export interface Item {
  id: string;
  name: string;
  description?: string;
  purchasePrice?: number;
  salePrice: number;
  quantity: number; // Current quantity in stock
  category: string;
  unit?: string; // e.g., "piece", "box", "bottle"
  barcode?: string;
  purchaseDate?: Date;
  supplierName?: string;
  condition?: "new" | "used" | "damaged";
  itemType?: "asset" | "consumable"; // asset needs return, consumable is depleted
  isDisposed?: boolean;
  disposalDate?: Date;
  disposalReason?: string;
  isActive: boolean;
  clinicId: string;
  branchId: string; // Associated branch
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Item Purchase model for tracking refills and purchase bills of items
export interface ItemPurchase {
  id: string;
  itemId: string;
  itemName: string;
  quantity: number;
  unitPrice: number;
  totalAmount: number;
  purchaseDate: Date;
  invoiceNumber?: string;
  notes?: string;
  clinicId: string;
  branchId: string;
  createdAt: Date;
  createdBy: string;
}

// Purchase Medicine Item model for individual items in a purchase
export interface MedicinePurchaseItem {
  id: string;
  medicineId: string;
  medicineName: string;
  expiryDate: string;
  /** The MRP (tax-INCLUSIVE) — Nepal pharmacy convention. There is no
   * separate tax-exclusive price field: taxableAmount/vat for this line are
   * always back-calculated from this value using taxRate
   * (taxable = salePrice / (1 + rate/100)), never added on top. */
  salePrice: number;
  quantity: number;
  amount: number;
  batchNumber?: string; // Batch sold from (display string, may span multiple batches)
  type?: "medicine" | "item"; // Support both medicines and items
  discountType?: "flat" | "percentage";
  discountValue?: number;
  /** Per-line VAT rate, e.g. 13 — auto-filled from the selected Medicine's
   * catalog taxRate, editable per line. Falls back to the purchase-level
   * taxPercentage when the medicine has no catalog rate configured. */
  taxRate?: number;
  /** Tax classification code, copied from the selected Medicine's catalog
   * hsCode at the time this line was added. Per VAT Rules 2053 r.17, only
   * mandatory for imported goods — optional for domestic ones, so this is
   * routinely blank and that's correct. */
  hsCode?: string;
  /** Structured per-batch breakdown of this line item's FEFO allocation —
   * lets a return restore quantity to the exact batch(es) sold from,
   * unlike the display-only batchNumber string above. */
  batchAllocations?: { stockDocId: string; quantity: number }[];
}

// Line item inside a medicine purchase return
export interface MedicinePurchaseReturnItem {
  id: string;
  /** Id of the original purchase line (MedicinePurchaseItem.id) */
  purchaseItemId: string;
  medicineId: string;
  medicineName: string;
  /** Quantity being returned in this return record */
  quantity: number;
  /** Amount attributed to this line in the return (after discount/tax allocation) */
  amount: number;
  /** VAT rate the original line was sold at — copied from it, so the
   * credit note reverses this line's own VAT rather than a cart-wide ratio. */
  taxRate?: number;
  /** VAT backed out of this line's MRP-inclusive refund at taxRate. */
  taxAmount?: number;
  /** Copied from the original line; see MedicinePurchaseItem.hsCode. */
  hsCode?: string;
  reason?: string;
}

// Return record linked to an existing medicine purchase (patient sales return)
export interface MedicinePurchaseReturn {
  id: string;
  clinicId: string;
  branchId: string;
  purchaseId: string;
  /** Negative value representing the credit/refund to the patient */
  totalAmount: number;
  /** Positive split of totalAmount, summed per line at each line's own
   * rate — the figures the credit note is filed with. */
  taxableAmount?: number;
  taxAmount?: number;
  exemptAmount?: number;
  /** How the refund/credit was given (cash, card, adjustment, etc.) */
  refundMethod?: string;
  /** Mandatory documented reason for the return — required per IRD's reversal provisions. */
  notes: string;
  items: MedicinePurchaseReturnItem[];
  createdAt: Date;
  createdBy: string;
  // IRD CBMS Tracking — mirrors Invoice/AppointmentBilling/PathologyBilling
  // so a return's actual sync outcome can be audited later, not just logged.
  javaInvoiceId?: number;
  irdSynced?: boolean;
  cbmsResponseCode?: string;
  /** Set by the Java backend after repeated automatic retry failures — see IrdSyncBadge. */
  irdNeedsManualReview?: boolean;
}

// Purchase Item model for unified purchase handling
export interface PurchaseItem {
  id: string;
  type: "medicine" | "item";
  productId: string;
  productName: string;
  expiryDate?: string;
  salePrice: number;
  quantity: number;
  amount: number;
}

// Item Purchase Item model for individual items in a purchase
export interface ItemPurchaseItem {
  id: string;
  itemId: string;
  itemName: string;
  salePrice: number;
  quantity: number;
  amount: number;
}

// Medicine Purchase model for recording medicine purchases
export interface MedicinePurchase {
  id: string;
  purchaseNo: string;
  items: MedicinePurchaseItem[];
  total: number;
  discount: number;
  /** Why the invoice-level discount was given — optional, mirrors front-office's discount governance. */
  discountReason?: string;
  taxPercentage: number;
  taxAmount: number;
  /**
   * Sum of each item's own back-calculated taxable base (post-discount,
   * VAT-exclusive) across only the items that actually carry a tax rate.
   * Persisted separately from `total`/`netAmount` because a mixed-rate
   * purchase (some medicines taxable, some VAT-exempt) has no single
   * correct "taxable amount" derivable from the invoice-level fields alone
   * — printing/IRD reporting needs this real per-item-summed figure, not a
   * blanket percentage of the whole invoice.
   */
  taxableAmount?: number;
  /** Sum of exempt (0%-rate) items' post-discount amounts. See taxableAmount. */
  exemptAmount?: number;
  netAmount: number;
  /**
   * Key of the payment method used for this purchase. Should correspond to
   * `PaymentMethod.key` from the clinic's Pharmacy Settings. Storing the key
   * (instead of a narrow string union) makes the system extensible for any
   * custom payment methods that clinics might introduce.
   */
  paymentType: string;
  paymentStatus: "paid" | "pending" | "partial" | "unpaid";
  paymentNote?: string;
  patientName?: string;
  patientPhone?: string;
  patientAddress?: string;
  patientPanVat?: string;
  /**
   * Number of days the prescribed medicines are expected to last.
   * Used for dashboard reminders when the course is about to end.
   */
  medicationDurationDays?: number;
  purchaseDate: Date;
  clinicId: string;
  branchId: string; // Associated branch

  // IRD CBMS Tracking
  irdSynced?: boolean;
  irdSyncDate?: Date;
  cbmsResponseCode?: string;
  /** Set by the Java backend after repeated automatic retry failures — see IrdSyncBadge. */
  irdNeedsManualReview?: boolean;

  printCount?: number;

  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  /**
   * Optional list of sales return records created against this purchase.
   * This keeps the original invoice immutable while tracking adjustments.
   */
  returns?: MedicinePurchaseReturn[];
  /**
   * Cached total of all returns (absolute positive amount). Useful for fast UI
   * calculations without scanning the returns array on every render.
   */
  totalReturnedAmount?: number;
  paymentHistory?: PaymentEvent[]; // Array of all payments made
}

// Supplier Purchase Record model for tracking purchases from suppliers
export interface SupplierPurchaseRecord {
  id: string;
  supplierId: string;
  supplierName: string;
  purchaseDate: Date;
  billNumber: string;
  totalAmount: number;
  paidAmount: number;
  dueAmount: number;
  paymentStatus: "paid" | "pending" | "partial" | "overdue";
  paymentDone: boolean;
  paymentMethod?: string;
  notes?: string;
  items?: any[]; // List of medicines in this purchase
  clinicId: string;
  branchId: string; // Associated branch
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  /** The matching debit entry this record created in the supplier ledger,
   * so editing or deleting this record can keep that entry in sync instead
   * of leaving the ledger permanently out of step. Absent on records
   * created before this existed, or when the ledger write itself failed. */
  ledgerEntryId?: string;
}

export interface SupplierPayment {
  id: string;
  supplierId: string;
  supplierName: string;
  clinicId: string;
  branchId: string;
  amount: number;
  type: "payment" | "refund";
  date: Date;
  referenceNumber?: string;
  notes?: string;
  recordedBy: string;
  createdAt: Date;
  updatedAt: Date;
}

// Supplier Ledger Entry model for transaction-based ledger
export interface SupplierLedgerEntry {
  id: string;
  supplierId: string;
  supplierName: string;
  billNumber?: string; // Optional, for purchases only
  transactionDate: Date;
  debitAmount: number; // For purchases
  creditAmount: number; // For payments
  balanceAmount: number; // Running total balance
  type: "purchase" | "payment";
  notes?: string;
  referenceNumber?: string;
  clinicId: string;
  branchId: string;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

// Enquiry model for tracking marketing leads
export type EnquiryStatus =
  | "new"
  | "contacted"
  | "scheduled"
  | "converted"
  | "lost"
  | "closed";

// ============= ACCOUNTS & FINANCIAL MODELS =============

/**
 * AccountBill model for tracking all purchase bills (Accounts Payable)
 * This includes medicine purchases, hospital equipment, utilities, rent, etc.
 */
/** Why, when and by whom a bill was superseded by a corrected one. */
export interface BillCorrection {
  reason: string;
  correctedBy: string; // user id
  correctedByName?: string;
  correctedAt: Date;
  replacedByBillId: string;
  replacedByBillNumber: string;
}

/** One payment recorded against a bill through "Pay Due". */
export interface BillPayment {
  amount: number;
  method: string;
  date: Date;
  recordedBy: string; // user id
}

export interface AccountBill {
  id: string;
  category:
  | "medicine"
  | "equipment"
  | "utility"
  | "salary"
  | "rent"
  | "office_supply"
  | "other";
  itemName?: string; // Generic name for equipment, inventory, or assets
  vendorName: string;
  vendorId?: string; // Optional link to a Vendor or Supplier record
  billNumber: string;
  billDate: Date;
  totalAmount: number;
  paidAmount: number;
  dueAmount: number;
  paymentStatus: "paid" | "partial" | "pending";
  paymentMethod?: string;
  payments?: BillPayment[]; // later payments recorded via Pay Due (not the amount paid at entry)
  // IRD 6(ख)/6(ट): bills are never edited in place or deleted. A correction saves a
  // new bill (correctsBillId) and ends this one's effectiveness (isEffective=false).
  // Missing isEffective means effective, so existing bills need no migration.
  isEffective?: boolean;
  correctsBillId?: string; // set on the replacement bill: the bill it supersedes
  correction?: BillCorrection; // set on the superseded bill
  description?: string;
  attachmentUrl?: string; // URL for the scanned bill/receipt file
  clinicId: string;
  branchId: string;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Vendor model for tracking non-medicine suppliers, utility companies, etc.
 */
export interface Vendor {
  id: string;
  name: string;
  category: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  address?: string;
  isActive: boolean;
  clinicId: string;
  branchId: string;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// ============= HR & STAFF MODELS =============

/**
 * StaffMember model for tracking clinic employees
 */
export interface StaffMember {
  id: string;
  name: string;
  role: string;
  age: number;
  email: string;
  phone: string;
  photoUrl?: string;
  joiningDate: Date;
  salary: number;
  status: "active" | "resigned" | "on_leave" | "on_break" | "in_surgery";
  address?: string;
  performanceNotes?: string;
  taskCompletionScore?: number;
  shiftStartTime?: string; // Format: "HH:mm"
  shiftEndTime?: string; // Format: "HH:mm"
  allowedLeavesPerMonth?: number; // Number of paid leaves allowed per month
  totalCommissionBalance?: number; // Current pending balance to be paid
  totalCommissionEarned?: number; // Lifetime total commission earned
  defaultCommission: number; // Default commission percentage
  clinicId: string;
  branchId: string;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

/**
 * StaffCommission model for tracking commissions earned by staff
 */
export interface StaffCommission {
  id: string;
  staffId: string;
  staffName: string;
  clinicId: string;
  branchId: string;
  billingId: string;
  billingType: "appointment" | "pathology" | "pharmacy";
  invoiceNumber: string;
  appointmentDate: Date;
  patientId: string;
  patientName: string;
  serviceNames: string[];
  totalInvoiceAmount: number;
  commissionPercentage: number;
  commissionAmount: number;
  status: "pending" | "paid" | "cancelled";
  /**
   * Set on a clawback: the id of the paid-out commission this record owes
   * back. commissionAmount is NEGATIVE on such a record. See
   * services/core/commissionClawbackCore.
   */
  clawbackOf?: string;
  clawbackReason?: string;
  paidAmount?: number;
  paymentMethod?: string;
  paymentReference?: string;
  paymentNotes?: string;
  paidDate?: Date;
  paidBy?: string;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

/**
 * StaffAttendance model for tracking daily clock-in/out
 */
export interface StaffAttendance {
  id: string;
  staffId: string;
  staffName: string;
  date: Date;
  checkIn: Date | null;
  checkOut: Date | null;
  status: "present" | "absent" | "late" | "half_day" | "on_break";
  totalHours?: number; // Calculated hours for the session
  lateByMinutes?: number; // Minutes late relative to expected start time
  notes?: string;
  leaveType?: "paid" | "unpaid"; // Only relevant when status === "absent"
  clinicId: string;
  branchId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ClinicHoliday {
  id?: string;
  clinicId: string;
  date: Date;
  name: string;
  type?: "paid" | "unpaid";
}

/**
 * LeaveRequest model for formal staff leave management workflow
 */
export interface LeaveRequest {
  id: string;
  staffId: string;
  staffName: string;
  staffRole: string;
  clinicId: string;
  branchId: string;

  // Leave details
  leaveType: string;
  startDate: Date;
  endDate: Date;
  totalDays: number;
  reason: string;
  attachmentUrl?: string; // Medical certificate, etc.

  // Workflow
  status: "pending" | "approved" | "rejected" | "cancelled";
  reviewedBy?: string; // userId who approved/rejected
  reviewerName?: string;
  reviewedAt?: Date;
  reviewNotes?: string; // Manager's note on decision

  // Payroll impact
  isPaid: boolean; // Computed from leaveType

  createdAt: Date;
  updatedAt: Date;
}

/**
 * LeaveBalance model for tracking annual leave quotas per staff
 */
export interface LeaveType {
  id: string;
  clinicId: string;
  name: string;
  defaultDays: number;
  color: string;
  isPaid: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface StaffLeaveAssignment {
  leaveTypeId: string;
  assignedDays: number;
  usedDays: number;
  isActive: boolean;
}

export interface LeaveBalance {
  id: string;
  staffId: string;
  staffName: string;
  clinicId: string;
  year: number; // Calendar year e.g. 2025
  assignments: StaffLeaveAssignment[];
  unpaidUsed: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface Enquiry {
  id: string;
  clinicId: string;
  branchId: string;
  fullName: string;
  phone: string;
  reasonForVisit?: string;
  appointmentDate?: Date;
  source?: string;
  note?: string;
  lastContactedAt?: Date;
  nextContactAt?: Date;
  action?: "call" | "offer" | "council";
  status: EnquiryStatus;
  createdBy: string;
  assignedTo?: string;
  isDeleted?: boolean;
  /** Set once "Register Patient" successfully creates a patient from this
   * enquiry — ties the two records together and lets the UI distinguish
   * "already converted" from "never converted" instead of relying on
   * status alone (which staff could otherwise forget to flip). */
  convertedPatientId?: string;
  createdAt: Date;
  updatedAt: Date;
}

// Medicine Usage model for tracking medicine consumption
export interface MedicineUsage {
  id: string;
  medicineId: string;
  medicineName: string;
  quantityUsed: number;
  usageDate: Date;
  reason?: string; // Reason for usage (patient treatment, expired, damaged, etc.)
  patientId?: string; // If used for a specific patient
  appointmentId?: string; // If used during an appointment
  notes?: string;
  clinicId: string;
  branchId: string; // Associated branch
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

// Pharmacy Settings model for clinic-specific pharmacy configuration
export interface PharmacySettings {
  id: string;
  clinicId: string;
  branchId: string; // Associated branch
  // Tax Configuration
  defaultTaxPercentage: number; // Default tax percentage for purchases
  enableTax: boolean; // Whether tax is enabled
  taxLabel?: string; // Custom label for tax (e.g., "VAT", "GST", "Tax")

  // Payment Methods Configuration
  enabledPaymentMethods: PaymentMethod[];
  defaultPaymentMethod: string; // Changed from union type to string to support custom payment methods

  // Other Settings
  enableDiscount: boolean; // Whether discount is enabled on purchases
  defaultDiscountPercentage?: number; // Default discount percentage

  // Invoice Settings
  invoicePrefix?: string; // Prefix for purchase numbers (e.g., "PUR")
  nextInvoiceNumber: number; // Next invoice number sequence
  currentFiscalYear?: string; // Current fiscal year for sequence reset

  /** Who may edit a batch's cost/sale price (the Refill/Restock modal). */
  editPriceRoles?: UserRole[];
  /** Who may deactivate a medicine from the catalogue. */
  deactivateMedicineRoles?: UserRole[];
  /** Who may issue a pharmacy return/credit note. */
  issueReturnRoles?: UserRole[];
  /** Who may give a discount on a pharmacy sale. */
  discountRoles?: UserRole[];
  /** Who may write off expired/damaged stock. */
  writeOffStockRoles?: UserRole[];
  /** Who may record a supplier purchase/payment or edit a ledger entry. */
  manageSupplierLedgerRoles?: UserRole[];
  /** Max discount % a role may give without a higher-capped role — absent means unlimited. */
  discountCapPercent?: Partial<Record<UserRole, number>>;
  /** Max % a role may change a batch's sale/cost price by in one edit (vs. the current price) — absent means unlimited. */
  priceChangeCapPercent?: Partial<Record<UserRole, number>>;

  createdAt: Date;
  updatedAt: Date;
  updatedBy: string;
}

// Payment Method model for configuring available payment methods
export interface PaymentMethod {
  /** Primary id (generated with `crypto.randomUUID()` on the client). */
  id: string;
  /** Display label, e.g. "Cash", "Credit Card", "eSewa" */
  name: string;
  /**
   * Stable programmatic identifier (lower-cased, snake_cased).
   * This value is stored in purchase records via `MedicinePurchase.paymentType`.
   */
  key: string;
  /** Whether the clinic has enabled this payment method. */
  isEnabled: boolean;
  /** If selected, users must enter a reference / txn id when recording payment. */
  requiresReference: boolean;
  /** Optional emoji / short text icon for nicer UX in the UI list. */
  icon?: string;
  /** Optional longer description shown in the settings page. */
  description?: string;
  /** `true` if the method was created by the clinic (as opposed to default ones). */
  isCustom: boolean;
  /** Audit fields */
  createdAt?: Date;
  updatedAt?: Date;
  updatedBy?: string;
}

// ============= PRESCRIPTION MANAGEMENT MODELS =============

// Prescription model for storing prescription information
// ============= PATIENT FOLLOW-UP MANAGEMENT =============
// Tracks multi-step follow-up schedules per patient visit, mirroring
// the clinic's internal "Patient Follow up" sheet.

export type FollowupStatus =
  | "pending"
  | "completed"
  | "no-answer"
  | "wrong-no"
  | "cancelled"
  | "satisfy"
  | "not-satisfy"
  | "will-come"
  | "angry"
  | "complain";

export type FollowupInitStatus =
  | "good"
  | "complain"
  | "neutral"
  | "satisfy"
  | "not-satisfy"
  | "angry"
  | "will-come";

export type FollowupUpdatedStatus =
  | "good"
  | "solved"
  | "not-solved"
  | "wrong-no"
  | "no-answer"
  | "neutral"
  | "satisfy"
  | "not-satisfy"
  | "angry"
  | "will-come"
  | "complain";
export type FollowupCategory =
  | "general"
  | "appointment"
  | "pharmacy"
  | "pathology";

export interface PatientFollowup {
  id: string;
  clinicId: string;
  branchId: string;

  // Category
  category?: FollowupCategory;

  // Patient info (denormalized for performance)
  patientId: string;
  patientName: string;
  patientMobile: string;

  // Visit context
  appointmentId?: string; // Optional link to the originating appointment
  /** Id of the originating AppointmentBilling/PathologyBilling record —
   * distinct from appointmentId, which some auto-creation call sites were
   * incorrectly populating with this same billing id. */
  billingId?: string;
  /** Id of the originating MedicinePurchase record, for pharmacy-category follow-ups. */
  purchaseId?: string;
  visitDate?: Date; // The date of the original visit
  session?: string; // e.g. "1st", "2nd", "3rd"

  // Status tracking (matches Excel init/updated status columns)
  initStatus: FollowupInitStatus;
  updatedStatus?: FollowupUpdatedStatus;

  // Store statuses per session
  sessionStatuses?: {
    [session: string]: {
      initStatus?: FollowupInitStatus;
      updatedStatus?: FollowupUpdatedStatus;
    };
  };

  // Follow-up date chain (up to 5 sequential follow-ups per Excel)
  followupDates: {
    first?: Date;
    second?: Date;
    third?: Date;
    fourth?: Date;
    fifth?: Date;
  };

  nextFollowupDate?: Date; // Next explicitly set follow-up date
  followedBy?: string; // Display name of the staff assigned (denormalized, for display only)
  /** Real uid of the assigned staff member — followedBy alone was a free-text
   * display-name string with no reliable way to query "my assigned follow-ups"
   * by identity. Populate both going forward; followedBy stays for display. */
  followedByUserId?: string;
  /** Set instead of followedByUserId when the follow-up is assigned to an
   * expert who has no login account (the picker lists all experts). */
  followedByExpertId?: string;

  // Clinical notes
  service?: string; // Service received (e.g. "HYDRAFACIAL ST", "PRP FACE")
  product?: string; // Product used/sold (e.g. "TPS NIACINAMIDE 5% serum")
  notes?: string; // General free-text notes

  noteHistory?: {
    date: Date;
    note: string;
    user?: string;
  }[];

  // Computed status for the module view
  overallStatus: FollowupStatus;

  // Action Log / History timeline
  logs?: {
    date: Date;
    note: string;
    user?: string;
  }[];

  // Audit fields
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// ============= END PATIENT FOLLOW-UP MANAGEMENT =============

export interface Prescription {
  id: string;
  prescriptionNo: string; // Generated prescription number
  patientId: string;
  clinicId: string;
  branchId: string; // Associated branch
  doctorId: string;
  appointmentId?: string; // Optional link to appointment
  prescriptionDate: Date;
  status: "active" | "completed" | "cancelled";
  notes?: string;
  // Appointment context (for easy reference when linked)
  appointmentDate?: Date;
  appointmentType?: string;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
  sendToPharmacy?: boolean;
}

// Prescription Item model for individual medicines in a prescription
export interface PrescriptionItem {
  id: string;
  prescriptionId: string;
  medicineId: string;
  medicineName: string; // Denormalized for easy display
  dosage: string; // e.g., "500mg", "1 tablet"
  frequency: string; // e.g., "twice daily", "once daily"
  duration: string; // e.g., "7 days", "2 weeks"
  time: string; // e.g., "morning", "evening", "after meals"
  instructions?: string; // Additional instructions
  quantity?: number; // Total quantity prescribed
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
  sendToPharmacy?: boolean;
}

// Prescription Template model for saving commonly used prescriptions
export interface PrescriptionTemplate {
  id: string;
  name: string;
  description?: string;
  doctorId: string; // Doctor who created the template
  clinicId: string;
  branchId: string;
  items: PrescriptionTemplateItem[];
  isActive: boolean;
  usageCount: number; // Track how often this template is used
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Prescription Template Item model
export interface PrescriptionTemplateItem {
  medicineId: string;
  medicineName: string;
  dosage: string;
  frequency: string;
  duration: string;
  time: string;
  instructions?: string;
  quantity?: number;
}

// Prescription History model for tracking prescription changes
export interface PrescriptionHistory {
  id: string;
  prescriptionId: string;
  changeType: "created" | "updated" | "cancelled" | "completed";
  changeDescription: string;
  previousData?: any; // Store previous state for audit
  newData?: any; // Store new state for audit
  changedBy: string;
  changedAt: Date;
}

// ============= END PRESCRIPTION MANAGEMENT MODELS =============

// ============= SMS REMINDER MANAGEMENT MODELS =============

// Appointment Reminder model for tracking scheduled SMS reminders
export interface AppointmentReminder {
  id: string;
  appointmentId: string;
  patientId: string;
  doctorId: string;
  assignedExpertId?: string;
  clinicId: string;
  branchId: string;
  appointmentDate: Date;
  reminderDate: Date;
  reminderHours: number; // Hours before appointment when reminder was/will be sent
  originalReminderHours: number; // Original hours from settings (before smart scheduling)
  smartSchedulingApplied: boolean; // Whether smart scheduling logic was applied
  hoursUntilAppointment: number; // How many hours until appointment when reminder was scheduled
  status: "scheduled" | "sent" | "failed" | "cancelled";
  sentAt?: Date; // When the reminder was actually sent
  errorMessage?: string; // Error message if sending failed
  createdAt: Date;
  updatedAt?: Date;
  createdBy?: string; // User ID who created the reminder (or 'system' for automated)
}

// ============= END SMS REMINDER MANAGEMENT MODELS =============

// Print Layout Configuration model
export interface PrintLayoutConfig {
  id?: string;
  clinicId: string;
  phone?: string; // Optional override, default is clinic profile value
  email?: string; // Optional override, default is clinic profile value
  createdAt: Date;
  updatedAt: Date;
  updatedBy: string;
}

// Item Category model for inventory categorization
export interface ItemCategory {
  id: string;
  name: string;
  description?: string;
  isActive: boolean;
  clinicId: string;
  branchId: string;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Issued Item model for tracking item issuance
export interface IssuedItem {
  id: string;
  itemId: string;
  itemName: string;
  itemCategory: string;
  quantity: number;
  issuedDate: Date;
  returnDate?: Date;
  returnCondition?: "new" | "used" | "damaged";
  returnNotes?: string;
  expectedReturnDate?: Date;
  returnedQuantity?: number;
  status: "issued" | "returned" | "overdue" | "consumed";
  issuedTo?: string; // Person or department
  issuedBy: string; // User ID who issued the item
  returnedBy?: string; // User ID who processed the return
  notes?: string;
  clinicId: string;
  branchId: string;
  createdAt: Date;
  updatedAt: Date;
}

// Appointment Billing models

// Appointment Billing Settings for clinic-specific configuration
/** Where on the visit a pending line came from. */
export type VisitLineOrigin = "booked" | "procedure" | "session" | "manual";

/** A procedure a clinician recorded for this visit, typed. */
export interface VisitRecommendedItem {
  id: string;
  appointmentTypeId: string;
  name: string;
  quantity: number;
  performedBy: { id: string; kind: "doctor" | "expert"; name: string };
  recommendedBy: string;
  doToday: boolean;
  status: "recommended" | "performed" | "deferred" | "declined";
  note?: string;
  decidedAt?: Date;
  decidedBy?: string;
}

export interface VisitProcedureLogEntry {
  appointmentTypeId: string;
  area?: string;
  laser?: { energy?: number; spotSize?: number; pulseWidth?: number; passes?: number };
  notes?: string;
  by: string;
  at: Date;
}

export interface FrontOfficeRoom {
  id: string;
  name: string;
  /** Only one patient at a time. */
  isExclusive: boolean;
}

/**
 * Front-office behaviour the clinic configures once. Role lists rather than
 * RBAC keys: the role editor validates permissions as page ids only, so a
 * key like "billing.discount" cannot be saved on a role.
 */
export interface FrontOfficeSettings {
  defaultConsultationTypeId?: string;
  defaultExpertTypeId?: string;
  rooms: FrontOfficeRoom[];
  discountRoles: UserRole[];
  priceOverrideRoles: UserRole[];
  lineRemovalRoles: UserRole[];
  skipTriageRoles: UserRole[];
  settleRoles: UserRole[];
  refundRoles: UserRole[];
  sellPackageRoles: UserRole[];
  /** Max discount % a role may give without a second approver — a role absent here is unlimited. Flat discounts are checked as a % of the subtotal they're given against. */
  discountCapPercent?: Partial<Record<UserRole, number>>;
  triageForExpertVisits: boolean;
  collectProcedureBeforePerforming: boolean;
  /** Transitional: the new settle sheet. Removed once the old path is deleted. */
  settleV2: boolean;
  /** Transitional: the new intake sheet. */
  intakeV2: boolean;
}

export interface AppointmentBillingSettings {
  id: string;
  clinicId: string;
  branchId: string; // Associated branch
  /** Front-office flow configuration; absent on clinics configured before it existed (defaults apply). */
  frontOffice?: Partial<FrontOfficeSettings>;
  // Feature Configuration
  enabledByAdmin: boolean; // Platform super admin controls this
  isActive: boolean; // Clinic can enable/disable locally

  // Invoice Settings
  invoicePrefix: string; // Prefix for invoice numbers (e.g., "INV")
  nextInvoiceNumber: number; // Next invoice number sequence (shared across branches)
  currentFiscalYear?: string; // Current fiscal year for sequence reset

  // Default Settings
  defaultDiscountType: "flat" | "percent";
  defaultDiscountValue: number;
  defaultCommission: number; // Default commission percentage

  // Tax Configuration
  enableTax: boolean;
  defaultTaxPercentage: number;
  taxLabel?: string; // Custom label for tax (e.g., "VAT", "Service Tax")

  // Payment Methods Configuration
  paymentMethods: PaymentMethod[]; // Available payment methods for this clinic
  defaultPaymentMethod: string; // Default payment method key

  createdAt: Date;
  updatedAt: Date;
  updatedBy: string;
}

// Individual line item in an appointment invoice
export interface AppointmentBillingItem {
  id: string;
  appointmentTypeId: string;
  appointmentTypeName: string; // Denormalized for easy display
  price: number; // Price per appointment (auto-fetched from appointment type)
  quantity: number; // Number of appointments (default 1)
  commission: number; // Commission percentage for this item
  calculateCommission?: boolean; // Whether to include in doctor/expert commission calculations
  doctorId?: string; // Specific doctor for this item (multi-doctor support)
  doctorName?: string; // Denormalized for display
  categoryId?: string; // Treatment category for this item
  discountType?: "flat" | "percent";
  discountValue?: number;
  discountAmount?: number;
  isTaxable?: boolean; // Whether tax applies to this item
  taxRate?: number; // Per-item VAT rate override, e.g. 13. Falls back to the clinic's defaultTaxPercentage when unset. Only meaningful when isTaxable is true.
  /** Tax classification code, copied from the source catalogue entry
   * (AppointmentType/PathologyTestType/Medicine per lineKind) at the time
   * this line was added. Per VAT Rules 2053 r.17, only mandatory for
   * imported goods — not applicable to services at all, and optional for
   * domestic goods — so most lines correctly have none. */
  hsCode?: string;
  amount: number; // (price * quantity) - discountAmount
  /**
   * What this line actually charges for, so a single invoice can mix a
   * consultation, a lab test and a dispensed medicine — which is what the
   * unified billing counter produces. Absent on every record written before
   * that counter existed, and those are all services, so `undefined` must be
   * read as "service" rather than as missing data.
   *
   * `appointmentTypeId` carries the source catalogue id for a lab or medicine
   * line (the pathologyTests / medicines document id). That field has always
   * held free-form values here ("manual", "consultation-fee", a package id),
   * so no parallel id field is introduced.
   */
  lineKind?: "service" | "lab" | "medicine";
  /** Which collection doctorId resolves against. */
  performerKind?: "doctor" | "expert";
  /** Where on the visit this line came from. */
  origin?: VisitLineOrigin;
  /** Copied from the type at append; drives the check-in payment gate. */
  collectAtCheckIn?: boolean;
  /** On session lines: the PatientPackage consumed. */
  patientPackageId?: string;
  /** On expert-performed lines: the doctor who recommended it. */
  recommendedBy?: string;
  addedBy?: string;
  addedAt?: Date;
  /** A permissioned, reasoned departure from the catalogue price; the line keeps its catalogue id and tax flags. */
  priceOverride?: { from: number; reason: string; by: string; at: Date };
  /**
   * Which stock pool a medicine line is dispensed from. "scheme" is the
   * doctor-received stock pharmacy tracks separately from stock it bought, and
   * it is priced separately too — billing it as regular stock would both
   * misprice the line and draw down the wrong pool. Only meaningful when
   * lineKind is "medicine"; absent means regular.
   */
  stockType?: "regular" | "scheme";
  /**
   * Which stock batches a medicine line was actually dispensed from. Recorded
   * so a credit note can put the quantity back on the SPECIFIC batch documents
   * the sale drew down, instead of guessing at whichever medicineStock
   * document a plain medicineId query happens to return first. Same field name
   * and shape pharmacy persists on a sale item, so one restoration helper
   * serves both.
   */
  batchAllocations?: Array<{
    stockDocId: string;
    quantity: number;
    batchNumber?: string;
    price?: number;
    expiryDate?: any;
    isSchemeStock?: boolean;
  }>;
}

// Main appointment billing/invoice record
export interface AppointmentBilling {
  id: string;
  /** How the invoice was funded, row by row; paymentMethod is the single method when all agree, else "mixed". */
  fundingMethods?: Array<{ method: string; amount: number }>;
  invoiceRevision?: number;
  /**
   * The visit this invoice settled — set by front-office checkout
   * (handleSettleBilling), the one place a single appointment unambiguously
   * maps to the whole invoice. Absent on invoices from other creation
   * paths (package sales, ad-hoc tab billing, the counter) where there is
   * no single "the" visit, and on invoices filed before this field
   * existed. This was previously declared as `sourceAppointmentId`, never
   * actually written anywhere — renamed to match the field front-office
   * was already writing under this name, rather than adding a second one.
   */
  appointmentId?: string;
  invoiceNumber: string; // Generated invoice number (prefix + sequence)
  clinicId: string;
  branchId: string; // Associated branch

  // Patient and Doctor Information
  patientId: string;
  patientName: string; // Denormalized for easy display
  patientPanVat?: string;
  doctorId: string;
  doctorName: string; // Denormalized for easy display
  doctorType: "regular" | "visitor"; // Default: regular
  referralPartnerId?: string; // Optional link to referral partner
  referralCommissionAmount?: number; // Calculated commission for the referrer
  referrals?: Array<{
    type: "referral-partner" | "doctor" | "expert" | "staff";
    id: string;
    name: string;
    commissionPercentage: number;
    commissionAmount: number;
    referredById?: string; // Optional specific doctor/expert associated with this partner
    referredByName?: string; // Name of specific doctor/expert
  }>;

  // Invoice Details
  invoiceDate: Date; // Default: today's date
  items: AppointmentBillingItem[]; // One or more appointment billing items

  // Totals and Calculations
  subtotal: number; // Sum of all item amounts (before any discounts)
  itemDiscountAmount: number; // Total amount from individual item discounts
  mainDiscountAmount: number; // Amount from the final invoice-level discount
  discountType: "flat" | "percent";
  discountValue: number; // Discount amount or percentage
  discountAmount: number; // Total calculated discount amount (item + main)
  discountReason?: string; // Why the invoice-level discount was given
  taxPercentage: number; // Tax percentage applied
  taxAmount: number; // Calculated tax amount in NPR
  totalAmount: number; // Final amount after discount and tax

  // IRD CBMS Sync Fields
  buyerPan?: string;
  taxableAmount?: number;
  vatAmount?: number;
  exemptAmount?: number;
  cbmsSyncStatus?: "pending" | "success" | "failed";
  cbmsSyncResponse?: any;
  isPrinted?: boolean;
  printCount?: number;

  // Status and Audit
  status: "draft" | "finalized" | "paid" | "cancelled";
  paymentStatus: "unpaid" | "partial" | "paid";
  paidAmount: number; // Amount paid so far
  balanceAmount: number; // Remaining balance

  // Payment Information
  paymentMethod?: string; // Payment method if paid
  paymentReference?: string; // Payment reference/transaction ID
  paymentDate?: Date; // Date of payment
  paymentNotes?: string; // Payment related notes
  paymentHistory?: PaymentEvent[]; // Array of all payments made

  // Metadata
  notes?: string; // General notes about the invoice

  // IRD CBMS Tracking
  irdSynced?: boolean;
  irdSyncDate?: Date;
  cbmsResponseCode?: string;
  javaInvoiceId?: number;
  /** Set by the Java backend after repeated automatic retry failures — see IrdSyncBadge. */
  irdNeedsManualReview?: boolean;

  // Credit Note / Returns
  isCreditNote?: boolean;
  linkedInvoiceId?: string; // ID of the original invoice this credit note reverses
  linkedInvoiceNumber?: string; // invoice NUMBER (not doc id) of the original — sent to IRD as ref_invoice_number
  creditNoteReason?: string;
  hasCreditNote?: boolean; // set on the ORIGINAL invoice once it has been reversed — prevents issuing a second Credit Note against it
  /**
   * Internal-only claim marker, set on the ORIGINAL invoice right before
   * a credit note's stock-restore/IRD-filing step runs — closes the
   * window where two concurrent issueCreditNote calls could both pass
   * the hasCreditNote check and both physically double-restore stock /
   * double-file with IRD before either reached the after-the-fact
   * hasCreditNote write. Self-expires after 60s; see
   * claimCreditNoteIntent in appointmentBillingService.ts.
   */
  creditNoteClaimedAt?: Date | null;
  /**
   * How a credit note's reversed amount, or a cancelled invoice's
   * already-collected payment, was actually given back (cash/card/wallet/
   * other) — pure reporting metadata read by dailyReportService to feed
   * Cash Collection, never sent to IRD/CBMS. See
   * billingLifecycleCore.creditNoteDocumentTail and
   * appointmentBillingService.cancelBilling.
   */
  refundMethod?: string;
  /**
   * The non-wallet portion of refundMethod's amount — distinct from a
   * credit note's totalAmount (the full accounting reversal, which can
   * exceed what was ever collected). See buildItemizedCreditNoteSkeleton
   * and cancelBilling.
   */
  refundedAmount?: number;
  /** Set by cancelBilling — when a cancelled invoice's refund (if any) actually happened, for same-day Cash Collection attribution. */
  cancelledAt?: Date;

  createdAt: Date;
  updatedAt: Date;
  createdBy: string; // User ID who created the invoice
  finalizedBy?: string; // User ID who finalized the invoice
  finalizedAt?: Date; // When the invoice was finalized
}

// Bed Category model for categorizing beds
export interface BedCategory {
  id: string;
  name: string;
  description?: string;
  isActive: boolean;
  clinicId: string;
  branchId: string;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Bed model for storing bed information
export interface Bed {
  id: string;
  bedNumber: string; // Unique bed identifier
  roomNumber?: string; // Optional room number
  categoryId: string; // Reference to BedCategory
  categoryName: string; // Denormalized for display
  status: "available" | "occupied" | "maintenance";
  clinicId: string;
  branchId: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Bed Allotment model for tracking bed assignments to patients
export interface BedAllotment {
  id: string;
  bedId: string; // Reference to Bed
  bedNumber: string; // Denormalized for display
  patientId: string; // Reference to Patient
  patientName: string; // Denormalized for display
  doctorId?: string; // Optional reference to Doctor
  doctorName?: string; // Denormalized for display
  allotmentDate: Date; // When bed was allotted
  dischargeDate?: Date; // When patient was discharged
  status: "active" | "discharged" | "cancelled";
  clinicId: string;
  branchId: string;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

export interface DoctorCommission {
  id: string;
  doctorId: string;
  doctorName: string;
  clinicId: string;
  branchId: string;
  billingId: string; // Reference to the appointment billing
  invoiceNumber: string;
  appointmentDate: Date;
  patientId: string;
  patientName: string;
  serviceNames: string[]; // Array of service names (tests or appointment types)
  billingType: "appointment" | "pathology"; // Type of billing
  totalInvoiceAmount: number; // Total invoice amount
  commissionPercentage: number; // Commission percentage at the time
  commissionAmount: number; // Calculated commission
  status: "pending" | "paid" | "cancelled";
  /**
   * Set on a clawback: the id of the paid-out commission this record owes
   * back. commissionAmount is NEGATIVE on such a record. See
   * services/core/commissionClawbackCore.
   */
  clawbackOf?: string;
  clawbackReason?: string;

  paidDate?: Date;
  paidAmount?: number;
  paymentMethod?: string;
  paymentReference?: string;
  paymentNotes?: string;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
  paidBy?: string;
}

// Expert Commission model for tracking commissions earned by experts
export interface ExpertCommission {
  id: string;
  expertId: string;
  expertName: string;
  clinicId: string;
  branchId: string;
  billingId: string;
  billingType: "appointment" | "pathology" | "other"; // Type of billing this commission is from
  invoiceNumber: string;
  date: Date;
  patientId: string;
  patientName: string;
  serviceNames: string[];
  totalInvoiceAmount: number;
  commissionPercentage: number;
  commissionAmount: number;
  paidAmount?: number;
  paymentMethod?: string;
  paymentReference?: string;
  paymentNotes?: string;
  paidDate?: Date;
  status: "pending" | "paid" | "cancelled";
  /**
   * Set on a clawback: the id of the paid-out commission this record owes
   * back. commissionAmount is NEGATIVE on such a record. See
   * services/core/commissionClawbackCore.
   */
  clawbackOf?: string;
  clawbackReason?: string;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
  paidBy?: string;
}

// Audit Log for tracking role and user creation events
export interface AuditLog {
  id: string;
  eventType:
  | "role_created"
  | "role_updated"
  | "role_deleted"
  | "user_created"
  | "user_updated"
  | "user_deactivated"
  | "user_activated"
  | "user_deleted"
  | "roles_assigned"
  | "roles_removed"
  | "validation_failed"
  | "operation_failed"
  | "invoice_created"
  | "payment_recorded"
  | "ird_synced"
  | "ird_sync_failed"
  | "refund_issued"
  | "billing_discount_tax_changed"
  | "visit_marked_no_show"
  | "visit_cancelled"
  | "pharmacy_price_changed"
  | "pharmacy_stock_adjusted"
  | "supplier_ledger_changed"
  | "pharmacy_settings_changed"
  | "doctor_profile_created"
  | "doctor_profile_updated"
  | "expert_profile_created"
  | "expert_profile_updated"
  | "wallet_transaction"
  | "package_session_event"
  | "commission_event"
  | "enquiry_deleted"
  | "enquiry_created"
  | "enquiry_updated"
  | "enquiry_status_changed"
  | "patient_created"
  | "patient_deleted"
  | "appointment_created"
  | "appointment_deleted"
  | "bed_allotment_created"
  | "bed_allotment_discharged"
  | "bed_allotment_deleted"
  | "account_bill_created"
  | "account_bill_corrected"
  | "account_bill_payment_recorded"
  | "vendor_created"
  | "vendor_updated"
  | "staff_created"
  | "staff_updated"
  | "leave_approved"
  | "leave_rejected"
  | "leave_cancelled";
  performedBy: string; // User ID who performed the action
  performedByEmail?: string; // User email for display
  performedByName?: string; // User name for display
  clinicId: string;
  branchId?: string;
  targetUserId?: string; // For user-related events
  targetRoleId?: string; // For role-related events
  details: {
    // Event-specific details (role data, user data, changes, errors, etc.)
    [key: string]: any;
  };
  status: "success" | "failure" | "partial";
  errorMessage?: string;
  timestamp: Date;
  createdAt: Date;
}

// Pathology Management Models

// Pathology Category model for categorizing pathology tests
export interface PathologyCategory {
  id: string;
  name: string;
  clinicId: string;
  branchId: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Pathology Test Price model for configuring prices for Categories or Parameters
export interface PathologyTestType {
  id: string;
  name?: string; // Optional denormalized name
  targetId?: string; // Reference ID for category or parameter
  targetType?: "category" | "parameter";
  price: number; // Price in NPR (Nepali Rupees)
  clinicId: string;
  branchId: string;
  isActive: boolean;
  /** Whether this specific test is taxable — sourced automatically into
   * invoice items billed for this test type, instead of staff manually
   * toggling tax per invoice regardless of which test is being charged. */
  isTaxable?: boolean;
  /** VAT %, e.g. 13. Only meaningful when isTaxable is true. Falls back to
   * the clinic's defaultTaxPercentage when unset. */
  taxRate?: number;
  /** Tax classification code. Per VAT Rules 2053 r.17, this doesn't apply
   * to services at all (goods/imports only), so a lab test correctly has
   * none. Kept for the rare case a test maps to a dispensed physical kit. */
  hsCode?: string;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Pathology Unit model for measurement units
export interface PathologyUnit {
  id: string;
  name: string;
  clinicId: string;
  branchId: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Pathology Parameter model for test parameters (Sub-categories)
export interface PathologyParameter {
  id: string;
  categoryId?: string; // Reference to PathologyCategory (Optional for legacy compatibility)
  name: string;
  referenceRange: string; // Display string (e.g., "135 - 145")
  referenceRangeMale?: string;
  referenceRangeFemale?: string;
  unit: string; // Unit ID reference or string

  // Dynamic Configuration
  resultType: "numeric" | "boolean" | "select" | "text" | "richText";
  options?: string[]; // Predefined options for 'select' type (e.g., ["Nil", "Trace", "1+"])
  minValue?: number; // Numeric lower bound for validation
  maxValue?: number; // Numeric upper bound for validation
  minValueMale?: number;
  maxValueMale?: number;
  minValueFemale?: number;
  maxValueFemale?: number;
  criticalLow?: number; // Panic value lower bound
  criticalHigh?: number; // Panic value upper bound
  defaultValue?: string; // Default result value

  clinicId: string;
  branchId: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Pathology Test Parameter (nested within a test)
export interface PathologyTestParameter {
  parameterId: string; // Reference to PathologyParameter
  parameterName: string; // Denormalized for display
  categoryId?: string; // Reference to PathologyCategory (for UI filtering)
  patientResult: string;
  referenceRange: string;
  unit: string;
  resultType?: "numeric" | "boolean" | "select" | "text" | "richText";
  options?: string[];
  minValue?: number;
  maxValue?: number;
  criticalLow?: number;
  criticalHigh?: number;
}

// Pathology Test model
export interface PathologyTest {
  id: string;
  patientId?: string; // Optional - for backward compatibility with existing tests
  patientName: string; // Required - can be any name (including outsiders)
  patientEmail?: string; // Denormalized for display
  patientAge?: string | number; // Patient age
  patientGender?: "male" | "female" | "other"; // Patient gender
  patientType?: string; // OPD, IPD, Emergency, etc.
  sampleNumber?: string; // Lab sample ID
  testName: string;
  shortName?: string;
  testType?: string;
  categoryId: string; // Reference to PathologyCategory
  categoryName: string; // Denormalized for display
  unit?: string;
  subCategory?: string;
  method?: string;
  reportDays?: number;
  chargeCategory?: string;
  standardCharge?: number; // In NPR (Nepali Rupees)
  parameters: PathologyTestParameter[]; // Array of test parameters
  labTechnicianId?: string; // Optional reference to LabTechnician
  labTechnicianName?: string; // Denormalized for display
  clinicId: string;
  branchId: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Lab Technician model for managing lab technicians
export interface LabTechnician {
  id: string;
  name: string;
  employeeId?: string; // Optional employee ID
  phone?: string;
  email?: string;
  address?: string;
  specialization?: string; // Area of specialization
  qualifications?: string; // Educational qualifications, certifications
  isActive: boolean; // Availability status
  clinicId: string;
  branchId: string;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}

// Pathology Billing models

// Pathology Billing Settings for clinic-specific configuration
export interface PathologyBillingSettings {
  id: string;
  clinicId: string;
  branchId: string; // Associated branch
  // Feature Configuration
  enabledByAdmin: boolean; // Platform super admin controls this
  isActive: boolean; // Clinic can enable/disable locally

  // Invoice Settings
  invoicePrefix: string; // Prefix for invoice numbers (e.g., "PATH-INV")
  nextInvoiceNumber: number; // Next invoice number sequence (shared across branches)
  currentFiscalYear?: string; // Current fiscal year for sequence reset

  // Default Settings
  defaultDiscountType: "flat" | "percent";
  defaultDiscountValue: number;

  // Tax Configuration
  enableTax: boolean;
  defaultTaxPercentage: number;
  taxLabel?: string; // Custom label for tax (e.g., "VAT", "Service Tax")

  // Payment Methods Configuration
  paymentMethods: PaymentMethod[]; // Available payment methods for this clinic
  defaultPaymentMethod: string; // Default payment method key

  createdAt: Date;
  updatedAt: Date;
  updatedBy: string;
}

// Individual line item in a pathology invoice
export interface PathologyBillingItem {
  id: string;
  testId: string; // Reference to PathologyTest
  testName: string; // Denormalized for easy display
  testType?: string; // Test type name (optional)
  price: number; // Price per test (from test's standardCharge or test type)
  quantity: number; // Number of tests (default 1)
  discountType?: "flat" | "percent"; // Per-item discount type
  discountValue?: number; // Per-item discount value
  discountAmount?: number; // Calculated per-item discount amount
  amount: number; // (price * quantity) - discountAmount
  sampleType?: string; // e.g., "Blood", "Urine"
  isUrgent?: boolean; // Fast-track status
  isTaxable?: boolean; // Whether tax applies to this test (default true — most tests are taxable goods/services)
  taxRate?: number; // Per-item VAT rate override, e.g. 13. Falls back to the clinic's defaultTaxPercentage when unset. Only meaningful when isTaxable is true.
  /** Tax classification code, copied from the matched PathologyTestType at
   * the time this line was added. Routinely blank — see the note on
   * PathologyTestType.hsCode. */
  hsCode?: string;
}

// Payment Event model for tracking multiple payment installments
export interface PaymentEvent {
  id: string;
  amount: number;
  method: string; // Key of the payment method
  reference?: string; // Transaction ID / Reference
  date: Date;
  recordedBy: string; // User ID
  notes?: string;
}

// Main pathology billing/invoice record
export interface PathologyBilling {
  id: string;
  invoiceNumber: string; // Generated invoice number (prefix + sequence)
  clinicId: string;
  branchId: string; // Associated branch

  // Patient Information (can be external/outsider)
  patientId?: string; // Reference to existing patient if available
  patientName: string; // Required - can be any name
  patientPanVat?: string;
  patientEmail?: string;
  patientPhone?: string;
  patientAddress?: string;
  patientAge?: string | number;
  patientGender?: string;

  // Invoice Details
  invoiceDate: Date; // Default: today's date
  items: PathologyBillingItem[]; // One or more pathology billing items

  // Totals and Calculations
  subtotal: number; // Sum of all item amounts
  discountType: "flat" | "percent";
  discountValue: number; // Discount amount or percentage
  discountAmount: number; // Calculated discount amount
  taxPercentage: number; // Tax percentage applied
  taxAmount: number; // Calculated tax amount
  taxableAmount?: number; // Net taxable base actually subject to VAT (per-item, category-driven — may be less than subtotal-discount when only some tests are taxable)
  exemptAmount?: number; // Net exempt base (tests marked non-taxable)
  totalAmount: number; // Final amount after discount and tax

  // Status and Audit
  status: "draft" | "finalized" | "paid" | "cancelled";
  paymentStatus: "unpaid" | "partial" | "paid";
  paidAmount: number; // Amount paid so far
  balanceAmount: number; // Remaining balance

  // Payment Information
  paymentMethod?: string; // Payment method if paid
  paymentReference?: string; // Payment reference/transaction ID
  paymentDate?: Date; // Date of payment
  paymentNotes?: string; // Payment related notes

  referringDoctors?: ReferringDoctor[]; // Multiple referring doctors with commissions

  // Metadata
  notes?: string; // General notes about the invoice
  printCount?: number; // Number of times the invoice has been printed

  // IRD CBMS Tracking
  irdSynced?: boolean;
  irdSyncDate?: Date;
  cbmsResponseCode?: string;
  /** Set by the Java backend after repeated automatic retry failures — see IrdSyncBadge. */
  irdNeedsManualReview?: boolean;

  // Credit Note / Returns
  isCreditNote?: boolean;
  linkedInvoiceId?: string; // ID of the original invoice this credit note reverses
  linkedInvoiceNumber?: string; // invoice NUMBER (not doc id) of the original — sent to IRD as ref_invoice_number
  creditNoteReason?: string;
  hasCreditNote?: boolean; // set on the ORIGINAL invoice once it has been reversed — prevents issuing a second Credit Note against it
  /**
   * Internal-only claim marker, set on the ORIGINAL invoice right before
   * a credit note's stock-restore/IRD-filing step runs — closes the
   * window where two concurrent issueCreditNote calls could both pass
   * the hasCreditNote check and both physically double-restore stock /
   * double-file with IRD before either reached the after-the-fact
   * hasCreditNote write. Self-expires after 60s; see
   * claimCreditNoteIntent in appointmentBillingService.ts.
   */
  creditNoteClaimedAt?: Date | null;
  /** See AppointmentBilling.refundMethod — same meaning, mirrored here for pathology. */
  refundMethod?: string;
  /** See AppointmentBilling.refundedAmount. */
  refundedAmount?: number;
  /** Set by cancelBilling — when a cancelled invoice's refund (if any) actually happened, for same-day Cash Collection attribution. */
  cancelledAt?: Date;

  /**
   * Set only on a row synthesised from the lab lines of a Billing Counter
   * invoice (an appointmentBilling document that mixed a consultation or
   * medicine with lab tests), not a real pathologyBilling document. The
   * pathology screens read only their own collection, so lab tests billed
   * through the counter were invisible to them while the hospital-wide
   * Daily Report counted them. Actions that need a real pathologyBilling
   * document do not apply to such a row.
   */
  sourceType?: "billing-counter";
  sourceBillingId?: string;

  // Robust Pathology Workflow Fields
  labReferenceNo?: string; // Internal Lab tracking ID
  sampleCollectionDate?: Date;
  expectedReportDate?: Date;
  reportStatus:
  | "pending_collection"
  | "collected"
  | "in_lab"
  | "partially_ready"
  | "ready"
  | "delivered";
  paymentHistory?: PaymentEvent[]; // List of all payments made

  createdAt: Date;
  updatedAt: Date;
  createdBy: string; // User ID who created the invoice
  finalizedBy?: string; // User ID who finalized the invoice
  finalizedAt?: Date; // When the invoice was finalized
}

// Interface for multiple referring doctors in pathology
export interface ReferringDoctor {
  doctorId: string;
  doctorName: string;
  commissionType: "percent" | "flat";
  commissionValue: number;
  calculatedAmount: number;
  type?: "doctor" | "partner";
}

// Referral Commission model for tracking commissions earned by referral partners
export interface ReferralCommission {
  id?: string;
  partnerId: string;
  partnerName: string;
  clinicId: string;
  branchId: string;
  billingId: string;
  invoiceNumber: string;
  invoiceDate: Date;
  patientId: string;
  patientName: string;
  serviceNames?: string[];
  totalInvoiceAmount: number;
  commissionPercentage: number;
  commissionAmount: number;
  status: "pending" | "paid" | "cancelled";
  /**
   * Set on a clawback: the id of the paid-out commission this record owes
   * back. commissionAmount is NEGATIVE on such a record. See
   * services/core/commissionClawbackCore.
   */
  clawbackOf?: string;
  clawbackReason?: string;
  paidAmount: number;
  paymentMethod?: string;
  paymentReference?: string;
  paidDate?: Date;
  paidBy?: string;
  paymentNotes?: string;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
}
