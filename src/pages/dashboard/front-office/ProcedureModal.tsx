import React from "react";
import { createPortal } from "react-dom";
import { IoCloseOutline, IoReceiptOutline } from "react-icons/io5";

import { Checkbox } from "@/components/ui";

export interface ProcedureState {
  procedureType: string;
  energy: string;
  spotSize: string;
  pulseWidth: string;
  passes: string;
  area: string;
  fee: string;
  notes: string;
}

interface ProcedureModalProps {
  isOpen: boolean;
  onClose: () => void;
  appointment: any;
  patientName: string;
  procedure: ProcedureState;
  setProcedure: React.Dispatch<React.SetStateAction<ProcedureState>>;
  appointmentTypes: any[];
  modalActivePackages: any[];
  procedureSaving: boolean;
  onSave: (
    e: React.MouseEvent,
    target: "doctor" | "billing" | "expert",
  ) => void;
  loadingHistory: boolean;
  historicalProcedures: any[];
  getApptTypeLabel: (id: string | undefined) => string;
  isDoctorCabin?: boolean;
  hasExpert?: boolean;
}

export const ProcedureModal: React.FC<ProcedureModalProps> = ({
  isOpen,
  onClose,
  appointment,
  patientName,
  procedure,
  setProcedure,
  appointmentTypes,
  modalActivePackages,
  procedureSaving,
  onSave,
  loadingHistory,
  historicalProcedures,
  getApptTypeLabel,
  isDoctorCabin,
  hasExpert,
}) => {
  const [procedureSearch, setProcedureSearch] = React.useState("");

  // Stable option order: built once when modal opens, never re-sorted during interaction.
  // This prevents items from jumping around when the user checks/unchecks them.
  const stableOptionOrder = React.useRef<string[]>([]);

  const getBookedApptTypeOption = () => {
    const label = getApptTypeLabel(appointment?.appointmentTypeId);

    if (appointment?.appointmentTypeId === "package-session") {
      return null;
    }
    const isDynamicPresent = appointmentTypes.some((t) => t.name === label);

    if (!isDynamicPresent) {
      return label;
    }

    return null;
  };

  const getProcedureList = (typeStr: string): string[] => {
    if (!typeStr) return [];
    const bookedLabel = getBookedApptTypeOption();
    const orderedIds = stableOptionOrder.current.length > 0
      ? stableOptionOrder.current
      : [
        ...(bookedLabel ? [bookedLabel] : []),
        ...modalActivePackages.map((p) => `consume_pkg_${p.id}`),
        ...appointmentTypes.map((t) => t.name),
        "Other",
      ];

    const sortedOptions = [...orderedIds].sort((a, b) => b.length - a.length);
    const selected: string[] = [];
    let remaining = typeStr;

    for (const option of sortedOptions) {
      if (!option) continue;
      const idx = remaining.indexOf(option);
      if (idx !== -1) {
        selected.push(option);
        remaining = remaining.substring(0, idx) + remaining.substring(idx + option.length);
      }
    }

    // Also pick up any items in the string that are NOT in orderedIds
    // (e.g. procedures added before they were registered as appointment types)
    const knownSelected = orderedIds.filter((id) => selected.includes(id));
    const unknownTokens = remaining
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !orderedIds.includes(s));

    return [...knownSelected, ...unknownTokens];
  };

  React.useEffect(() => {
    if (!isOpen || !appointment) return;

    // This modal is mounted once and reused across every patient all day
    // (unlike QuickIntakeModal, which remounts) — a search term typed for
    // one patient otherwise stayed in the box for the next patient opened
    // after it, silently filtering out procedures that should be visible.
    setProcedureSearch("");

    const ids: string[] = [];

    // 1. Booked procedure first (if not a standard type)
    const bookedLabel = getApptTypeLabel(appointment.appointmentTypeId);

    if (appointment.appointmentTypeId !== "package-session") {
      const isDynamic = appointmentTypes.some((t) => t.name === bookedLabel);

      if (!isDynamic && bookedLabel) ids.push(bookedLabel);
    }

    // 2. Parse any already-selected items from the current procedureType string
    //    so pre-selected items (including those not in appointmentTypes) appear first
    const apptTypeNames = new Set(appointmentTypes.map((t) => t.name));
    const allKnownIds = new Set([
      ...ids,
      ...modalActivePackages.map((p) => `consume_pkg_${p.id}`),
      ...apptTypeNames,
      "Other",
    ]);

    // Extract already-selected items that aren't in the known list
    if (procedure.procedureType) {
      // First pass: strip known items out, leftovers are unknown tokens
      let remaining = procedure.procedureType;
      const knownSorted = [...allKnownIds].sort((a, b) => b.length - a.length);
      const foundKnown: string[] = [];
      for (const opt of knownSorted) {
        const idx = remaining.indexOf(opt);
        if (idx !== -1) {
          foundKnown.push(opt);
          remaining = remaining.substring(0, idx) + remaining.substring(idx + opt.length);
        }
      }
      // Unknown tokens (comma-split what's left)
      const unknownTokens = remaining
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);

      // Add found known items first (in stable order)
      foundKnown.forEach((v) => { if (!ids.includes(v)) ids.push(v); });
      // Then add unknown (not-in-DB) items right after so they appear in the list
      unknownTokens.forEach((v) => { if (!ids.includes(v)) ids.push(v); });
    }

    // 3. Packages
    modalActivePackages.forEach((pkg) => {
      const val = `consume_pkg_${pkg.id}`;

      if (!ids.includes(val)) ids.push(val);
    });

    // 4. Appointment types (sorted alphabetically)
    [...appointmentTypes]
      .sort((a, b) => a.name.localeCompare(b.name))
      .forEach((type) => {
        if (!ids.includes(type.name)) ids.push(type.name);
      });

    // 5. Other
    if (!ids.includes("Other")) ids.push("Other");

    stableOptionOrder.current = ids;
    // Rebuild when modal opens OR when appointmentTypes finishes loading
  }, [isOpen, appointment?.id, appointmentTypes.length]);

  if (!isOpen || !appointment) return null;

  const modalRoot = document.body;

  // The catalogue total for a selected-items list — not already-billed
  // items, since charging those again would bill them twice. Shared by
  // the auto-fill on toggle and the live mismatch warning below: both
  // need the exact same number, or the warning would fire against a
  // total that disagrees with what was actually auto-filled.
  const computeCatalogueFeeTotal = (list: string[]): number => {
    let totalFee = 0;

    list.forEach((item) => {
      if (item.startsWith("consume_pkg_")) {
        // package consumption has 0 fee
      } else {
        const matchingType = appointmentTypes.find((t) => t.name === item);

        if (matchingType) {
          const wasAlreadyBilled = (
            (appointment as any).pendingVisitItems || []
          ).some((l: any) => l.appointmentTypeId === matchingType.id);

          if (!wasAlreadyBilled) {
            totalFee += Number(matchingType.price || 0);
          }
        }
      }
    });

    return totalFee;
  };

  const handleToggleProcedure = (val: string) => {
    setProcedure((prev) => {
      const currentList = getProcedureList(prev.procedureType);
      const isSelected = currentList.includes(val);
      let newList: string[];

      if (isSelected) {
        newList = currentList.filter((x) => x !== val);
      } else {
        newList = [...currentList, val];
      }

      const newTypeStr = newList.join(", ");

      return {
        ...prev,
        procedureType: newTypeStr,
        fee: String(computeCatalogueFeeTotal(newList)),
      };
    });
  };

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-center justify-center">
      <div
        className="absolute inset-0 bg-black/40 backdrop-blur-sm"
        onClick={onClose}
      />
      <div className="bg-surface rounded border border-border-base shadow-xl max-w-5xl w-full mx-4 relative z-10 animate-in fade-in zoom-in-95 duration-200 flex flex-col max-h-[90vh]">
        <div className="px-5 py-4 border-b border-border-base bg-surface-2 flex justify-between items-center">
          <div>
            <h3 className="font-bold text-[14.5px] text-text-main flex items-center gap-1.5">
              ⚡ Record Laser & Aesthetic Procedure Log
            </h3>
            <p className="text-xs text-text-muted mt-0.5">
              Patient:{" "}
              <span className="font-semibold text-primary">{patientName}</span>
            </p>
          </div>
          <button
            className="text-text-muted hover:text-text-main p-1"
            onClick={onClose}
          >
            <IoCloseOutline className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-5 gap-0 overflow-hidden flex-1">
          {/* Left side: Log Form */}
          <form
            className="col-span-3 flex flex-col justify-between border-r border-border-base max-h-[75vh]"
            onSubmit={(e) => e.preventDefault()}
          >
            <div className="p-5 space-y-4 overflow-y-auto flex-1">
              <div className="grid grid-cols-2 gap-3">
                {/* Procedure Type */}
                <div className="col-span-2">
                  <label className="block text-[11.5px] font-semibold text-text-muted mb-1.5 flex justify-between">
                    <span>Procedure Type (Select Multiple)</span>
                    {procedure.procedureType && (
                      <span className="text-[10px] text-primary bg-primary/10 px-1.5 py-0.5 rounded">
                        {
                          getProcedureList(procedure.procedureType).length
                        }{" "}
                        selected
                      </span>
                    )}
                  </label>
                  <div className="w-full max-h-[140px] overflow-y-auto p-2 border rounded outline-none border-border-base bg-surface flex flex-col gap-2">
                    <input
                      className="w-full h-8 px-2 text-[12px] border-b border-border-base outline-none bg-transparent mb-1 focus:border-primary transition-colors"
                      placeholder="Search procedure..."
                      type="text"
                      value={procedureSearch}
                      onChange={(e) => setProcedureSearch(e.target.value)}
                    />
                    {(() => {
                      const procedureList = getProcedureList(procedure.procedureType);

                      // Build a label map for each ID
                      const bookedLabel = getBookedApptTypeOption();
                      const labelOf = (
                        id: string,
                      ): { label: string; type: string } => {
                        if (bookedLabel && id === bookedLabel)
                          return {
                            label: `${bookedLabel} (Booked)`,
                            type: "booked",
                          };
                        if (id.startsWith("consume_pkg_")) {
                          const pkg = modalActivePackages.find(
                            (p) => `consume_pkg_${p.id}` === id,
                          );

                          return {
                            label: pkg
                              ? `Consume Session: ${pkg.packageName} (${pkg.usedSessions}/${pkg.totalSessions} used)`
                              : id,
                            type: "package",
                          };
                        }
                        if (id === "Other")
                          return { label: "Other", type: "other" };

                        return { label: id, type: "type" };
                      };

                      // Use stable order; fall back to a simple list if not yet initialised
                      const orderedIds =
                        stableOptionOrder.current.length > 0
                          ? stableOptionOrder.current
                          : [
                            ...(bookedLabel ? [bookedLabel] : []),
                            ...modalActivePackages.map(
                              (p) => `consume_pkg_${p.id}`,
                            ),
                            ...appointmentTypes.map((t) => t.name),
                            "Other",
                          ];

                      const filteredIds = orderedIds.filter((id) => {
                        const { label } = labelOf(id);

                        return label
                          .toLowerCase()
                          .includes(procedureSearch.toLowerCase());
                      });

                      if (filteredIds.length === 0) {
                        return (
                          <div className="text-[12px] text-text-muted text-center py-2">
                            No matching procedures
                          </div>
                        );
                      }

                      return filteredIds.map((id) => {
                        const { label, type } = labelOf(id);

                        return (
                          <Checkbox
                            key={id}
                            isSelected={procedureList.includes(id)}
                            onValueChange={() => handleToggleProcedure(id)}
                          >
                            <span
                              className={`text-[12.5px] ${type === "booked" ? "font-semibold text-primary" : "text-text-main"}`}
                            >
                              {label}
                            </span>
                          </Checkbox>
                        );
                      });
                    })()}
                  </div>
                </div>

                {/* Treated Area */}
                <div>
                  <label className="block text-[11.5px] font-semibold text-text-muted mb-1.5">
                    Treated Area
                  </label>
                  <input
                    className="w-full h-9 px-3 text-[13px] border rounded outline-none transition-colors border-border-base focus:border-primary bg-surface text-text-main"
                    placeholder="e.g. Full Face, Cheeks"
                    type="text"
                    value={procedure.area}
                    onChange={(e) =>
                      setProcedure((p) => ({ ...p, area: e.target.value }))
                    }
                  />
                </div>

                {/* Procedure Cost/Fee */}
                <div>
                  <label className="block text-[11.5px] font-semibold text-text-muted mb-1.5 flex items-center gap-1">
                    Additional Procedure Fee (NPR){" "}
                    <span className="text-[10px] font-normal text-text-muted">
                      (Optional)
                    </span>
                  </label>
                  <input
                    className="w-full h-9 px-3 text-[13px] border rounded outline-none transition-colors border-border-base focus:border-primary bg-surface text-text-main"
                    placeholder="Leave blank if already billed"
                    type="number"
                    value={procedure.fee}
                    onChange={(e) =>
                      setProcedure((p) => ({ ...p, fee: e.target.value }))
                    }
                  />
                  {(() => {
                    // This field adds ON TOP of catalogue pricing — it was
                    // never a way to reduce it, but nothing said so. A
                    // lower typed number used to be recorded in the note
                    // and saved to recommendedProcedure.fee as if it were
                    // the agreed charge, while Finalise still billed every
                    // selected item at its full catalogue price — so a
                    // patient told "4,000" at the desk was billed 5,000.
                    const selected = getProcedureList(procedure.procedureType);
                    const catalogueTotal = computeCatalogueFeeTotal(selected);
                    const typed = Number(procedure.fee);

                    if (
                      procedure.fee.trim() &&
                      !isNaN(typed) &&
                      typed < catalogueTotal
                    ) {
                      return (
                        <p className="text-[10px] font-semibold text-danger mt-1">
                          ⚠️ The selected items price at NPR{" "}
                          {catalogueTotal.toLocaleString()} and will be billed
                          at that amount regardless — this field only adds
                          extra charge, it cannot lower it. Apply a discount
                          at checkout instead if a reduction was agreed.
                        </p>
                      );
                    }

                    return null;
                  })()}
                </div>

                {/* Energy (Fluence) */}
                <div>
                  <label className="block text-[11.5px] font-semibold text-text-muted mb-1.5">
                    Energy / Fluence (J/cm²)
                  </label>
                  <input
                    className="w-full h-9 px-3 text-[13px] border rounded outline-none transition-colors border-border-base focus:border-primary bg-surface text-text-main"
                    placeholder="e.g. 15"
                    type="text"
                    value={procedure.energy}
                    onChange={(e) =>
                      setProcedure((p) => ({ ...p, energy: e.target.value }))
                    }
                  />
                </div>

                {/* Spot Size */}
                <div>
                  <label className="block text-[11.5px] font-semibold text-text-muted mb-1.5">
                    Spot Size (mm)
                  </label>
                  <input
                    className="w-full h-9 px-3 text-[13px] border rounded outline-none transition-colors border-border-base focus:border-primary bg-surface text-text-main"
                    placeholder="e.g. 4"
                    type="text"
                    value={procedure.spotSize}
                    onChange={(e) =>
                      setProcedure((p) => ({ ...p, spotSize: e.target.value }))
                    }
                  />
                </div>

                {/* Pulse Width */}
                <div>
                  <label className="block text-[11.5px] font-semibold text-text-muted mb-1.5">
                    Pulse Width (ms)
                  </label>
                  <input
                    className="w-full h-9 px-3 text-[13px] border rounded outline-none transition-colors border-border-base focus:border-primary bg-surface text-text-main"
                    placeholder="e.g. 10"
                    type="text"
                    value={procedure.pulseWidth}
                    onChange={(e) =>
                      setProcedure((p) => ({
                        ...p,
                        pulseWidth: e.target.value,
                      }))
                    }
                  />
                </div>

                {/* Passes */}
                <div>
                  <label className="block text-[11.5px] font-semibold text-text-muted mb-1.5">
                    Passes (Count)
                  </label>
                  <input
                    className="w-full h-9 px-3 text-[13px] border rounded outline-none transition-colors border-border-base focus:border-primary bg-surface text-text-main"
                    placeholder="e.g. 2"
                    type="text"
                    value={procedure.passes}
                    onChange={(e) =>
                      setProcedure((p) => ({ ...p, passes: e.target.value }))
                    }
                  />
                </div>
              </div>

              {/* Notes */}
              <div>
                <label className="block text-[11.5px] font-semibold text-text-muted mb-1.5">
                  Clinical Procedure Notes
                </label>
                <textarea
                  className="w-full min-h-[80px] p-3 text-[13px] border rounded outline-none transition-colors border-border-base focus:border-primary bg-surface text-text-main resize-none"
                  placeholder="Enter skin reaction details, patient tolerance, or post-procedure cream recommendations..."
                  value={procedure.notes}
                  onChange={(e) =>
                    setProcedure((p) => ({ ...p, notes: e.target.value }))
                  }
                />
              </div>
            </div>

            <div className="px-5 py-4 border-t border-border-base bg-surface-2 flex flex-wrap justify-end gap-2.5">
              <button
                className="h-9 px-4 rounded text-[13px] font-semibold border border-border-base text-text-muted hover:text-text-main hover:bg-surface-2 transition-colors outline-none"
                type="button"
                onClick={onClose}
              >
                Cancel
              </button>
              <button
                className="h-9 px-4 rounded text-[13px] font-semibold bg-mountain-600 text-white hover:bg-mountain-700 transition-colors outline-none disabled:opacity-50"
                disabled={procedureSaving}
                type="button"
                onClick={(e) => onSave(e, "doctor")}
              >
                {procedureSaving
                  ? "Saving..."
                  : isDoctorCabin
                    ? "Save Procedure"
                    : "Save & Send to Doctor"}
              </button>
              {isDoctorCabin && hasExpert && (
                <button
                  className="h-9 px-4 rounded text-[13px] font-semibold bg-indigo-500 text-white hover:bg-indigo-600 transition-colors outline-none disabled:opacity-50"
                  disabled={procedureSaving}
                  type="button"
                  onClick={(e) => onSave(e, "expert")}
                >
                  {procedureSaving ? "Saving..." : "Save & Send to Expert"}
                </button>
              )}
              <button
                className="h-9 px-4 rounded text-[13px] font-semibold bg-primary text-white hover:bg-primary/95 transition-colors outline-none disabled:opacity-50"
                disabled={procedureSaving}
                type="button"
                onClick={(e) => onSave(e, "billing")}
              >
                {procedureSaving ? "Saving..." : "Save & Send to Billing"}
              </button>
            </div>
          </form>

          {/* Right side: Patient History */}
          <div className="col-span-2 bg-surface-2 p-5 flex flex-col max-h-[75vh] overflow-hidden">
            <h4 className="font-bold text-[13px] text-text-main mb-3 flex items-center gap-1.5 border-b border-border-base pb-2">
              📋 Past Treatment Records ({historicalProcedures.length})
            </h4>

            <div className="flex-1 overflow-y-auto space-y-3 pr-1">
              {loadingHistory ? (
                <div className="h-full flex items-center justify-center py-10">
                  <span className="animate-spin rounded-full h-5 w-5 border-2 border-primary border-t-transparent" />
                </div>
              ) : historicalProcedures.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center py-10 text-center text-text-muted">
                  <IoReceiptOutline className="w-8 h-8 opacity-40 mb-1.5 text-text-muted" />
                  <p className="text-[12px]">
                    No past procedures recorded for this patient.
                  </p>
                </div>
              ) : (
                historicalProcedures.map((entry) => {
                  const lines = entry.content.split("\n");
                  let procType = "";
                  let area = "";
                  let settings = "";
                  let notes = "";
                  let fee = "";
                  let writtenBy = "";

                  lines.forEach((line: string) => {
                    if (line.startsWith("Procedure:"))
                      procType = line.replace("Procedure:", "").trim();
                    else if (line.startsWith("Area:"))
                      area = line.replace("Area:", "").trim();
                    else if (line.startsWith("Laser Settings:"))
                      settings = line.replace("Laser Settings:", "").trim();
                    else if (line.startsWith("Clinical Notes:"))
                      notes = line.replace("Clinical Notes:", "").trim();
                    else if (line.startsWith("Charge:"))
                      fee = line.replace("Charge:", "").trim();
                    else if (line.startsWith("Written By:"))
                      writtenBy = line.replace("Written By:", "").trim();
                  });

                  return (
                    <div
                      key={entry.id}
                      className="p-3 bg-surface border border-border-base rounded-md text-[12px] space-y-1.5 shadow-sm hover:border-border-muted transition-colors"
                    >
                      <div className="flex justify-between items-center border-b border-border-base pb-1">
                        <span className="font-semibold text-primary">
                          {procType || "Laser Procedure"}
                        </span>
                        <div className="flex items-center gap-2">
                          {writtenBy && (
                            <span className="text-[10px] bg-surface-3 px-1.5 py-0.5 rounded text-text-muted font-medium">
                              By: {writtenBy}
                            </span>
                          )}
                          <span className="text-[10px] text-text-muted">
                            {entry.createdAt
                              ? new Date(entry.createdAt).toLocaleDateString()
                              : ""}
                          </span>
                        </div>
                      </div>
                      {area && (
                        <p className="text-text-main text-[11.5px]">
                          <span className="font-medium text-text-muted">
                            Area:
                          </span>{" "}
                          {area}
                        </p>
                      )}
                      {settings && (
                        <div className="bg-surface-2 p-1.5 rounded text-[10.5px] font-mono text-text-main border border-border-base leading-relaxed">
                          {settings}
                        </div>
                      )}
                      {notes && notes !== "None" && (
                        <p className="text-text-main italic text-[11px] bg-amber-50/20 p-1.5 rounded border border-amber-100/10 leading-snug">
                          "{notes}"
                        </p>
                      )}
                      {fee && (
                        <p className="text-[10px] text-text-muted text-right">
                          {fee}
                        </p>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>
    </div>,
    modalRoot,
  );
};
