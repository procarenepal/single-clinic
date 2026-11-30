import React, { useState, useEffect } from "react";
import {
  IoAddOutline,
  IoSearchOutline,
  IoCreateOutline,
  IoArchiveOutline,
  IoWarningOutline,
  IoTrendingUpOutline,
  IoTrendingDownOutline,
  IoAlertCircleOutline,
  IoCheckmarkCircleOutline,
  IoTimeOutline,
  IoReceiptOutline,
} from "react-icons/io5";

import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
} from "@/components/ui/modal";
import { Card, CardBody } from "@/components/ui/card";
import { Tabs, Tab } from "@/components/ui/tabs";
import { addToast } from "@/components/ui/toast";
import { useAuthContext } from "@/context/AuthContext";
import { medicineService } from "@/services/medicineService";
import { pharmacyService } from "@/services/pharmacyService";
import { canDoPharmacyAction } from "@/services/core/pharmacyPermissionCore";
import { signedStockMovement } from "@/services/core/stockMovementCore";
import {
  Medicine,
  MedicineStock,
  StockTransaction,
  ClinicSettings,
  PharmacySettings,
} from "@/types/models";
import { formatLocalDate, parseLocalDate } from "@/utils/localDate";

interface StockTabProps {
  clinicSettings: ClinicSettings | null;
  onStatsChange: () => void;
}

export default function StockTab({
  clinicSettings,
  onStatsChange,
}: StockTabProps) {
  const { userData, clinicId } = useAuthContext();
  const [pharmacySettings, setPharmacySettings] =
    useState<PharmacySettings | null>(null);

  useEffect(() => {
    if (!clinicId) return;
    pharmacyService
      .getPharmacySettings(clinicId)
      .then(setPharmacySettings)
      .catch((err) => console.error("Error loading pharmacy settings:", err));
  }, [clinicId]);

  const canWriteOffStock = canDoPharmacyAction(
    userData?.role,
    "writeOffStock",
    pharmacySettings,
  );

  const [stockItems, setStockItems] = useState<
    (MedicineStock & { medicine: Medicine })[]
  >([]);
  const [medicines, setMedicines] = useState<Medicine[]>([]);
  const [stockTransactions, setStockTransactions] = useState<
    StockTransaction[]
  >([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isStockModalOpen, setIsStockModalOpen] = useState(false);
  const [isTransactionModalOpen, setIsTransactionModalOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTab, setSelectedTab] = useState("overview");
  const [currentStockItem, setCurrentStockItem] = useState<
    (MedicineStock & { medicine: Medicine }) | null
  >(null);

  const [stockFormData, setStockFormData] = useState({
    medicineId: "",
    currentStock: "",
    minimumStock: "",
    maximumStock: "",
    reorderLevel: "",
    location: "",
    batchNumber: "",
    expiryDate: "",
    costPrice: "",
    salePrice: "",
  });

  const [transactionFormData, setTransactionFormData] = useState({
    medicineId: "",
    type: "purchase" as StockTransaction["type"],
    quantity: "",
    unitPrice: "",
    /** Cost (purchase) and sale (MRP) price for a "purchase" transaction —
     * each batch keeps its own, so restocking at a new rate doesn't
     * silently overwrite an older batch's price (the multi-price bug). */
    costPrice: "",
    salePrice: "",
    batchNumber: "",
    expiryDate: "",
    reason: "",
    invoiceNumber: "",
    /** Set only when opened from a specific batch row (e.g. Write Off) —
     * targets that exact medicineStock doc instead of the ambiguous
     * "first batch for this medicine" lookup used for ad-hoc entries. */
    stockItemId: "",
  });

  const branchScopeId = clinicId ?? null;

  useEffect(() => {
    if (clinicId) {
      fetchStockData();
      fetchMedicines();
    }
  }, [clinicId, branchScopeId]);

  const fetchStockData = async () => {
    if (!clinicId) return;

    setIsLoading(true);
    try {
      const data = await medicineService.getStockByClinic(clinicId);

      setStockItems(data);
    } catch (error) {
      console.error("Error fetching stock data:", error);
      addToast({
        title: "Error",
        description: "Failed to load stock data",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const fetchMedicines = async () => {
    if (!clinicId) return;

    try {
      const data = await medicineService.getMedicinesByClinic(clinicId, true);

      setMedicines(data);
    } catch (error) {
      console.error("Error fetching medicines:", error);
    }
  };

  const fetchTransactions = async (medicineId: string) => {
    try {
      const data = await medicineService.getStockTransactions(medicineId);

      setStockTransactions(data);
    } catch (error) {
      console.error("Error fetching transactions:", error);
    }
  };

  const handleStockChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;

    setStockFormData((prev) => ({
      ...prev,
      [name]: value,
    }));
  };

  const handleTransactionChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>,
  ) => {
    const { name, value } = e.target;

    setTransactionFormData((prev) => ({
      ...prev,
      [name]: value,
    }));
  };

  const openStockModal = (
    stockItem?: MedicineStock & { medicine: Medicine },
  ) => {
    if (stockItem) {
      setCurrentStockItem(stockItem);

      let expStr = "";

      if (stockItem.expiryDate) {
        const dateVal = stockItem.expiryDate as any;
        const d =
          dateVal && typeof dateVal.toDate === "function"
            ? dateVal.toDate()
            : dateVal instanceof Date
              ? dateVal
              : parseLocalDate(dateVal);

        if (!isNaN(d.getTime())) {
          expStr = formatLocalDate(d);
        }
      }

      setStockFormData({
        medicineId: stockItem.medicineId,
        currentStock: stockItem.currentStock.toString(),
        minimumStock: stockItem.minimumStock.toString(),
        maximumStock: stockItem.maximumStock?.toString() || "",
        reorderLevel: stockItem.reorderLevel.toString(),
        location: stockItem.location || "",
        batchNumber: stockItem.batchNumber || "",
        expiryDate: expStr,
        costPrice: stockItem.costPrice?.toString() || "",
        salePrice: stockItem.salePrice?.toString() || "",
      });
    } else {
      setCurrentStockItem(null);
      setStockFormData({
        medicineId: "",
        currentStock: "",
        minimumStock: "",
        maximumStock: "",
        reorderLevel: "",
        location: "",
        batchNumber: "",
        expiryDate: "",
        costPrice: "",
        salePrice: "",
      });
    }
    setIsStockModalOpen(true);
  };

  const openTransactionModal = () => {
    setTransactionFormData({
      medicineId: "",
      type: "purchase",
      quantity: "",
      unitPrice: "",
      costPrice: "",
      salePrice: "",
      batchNumber: "",
      expiryDate: "",
      reason: "",
      invoiceNumber: "",
      stockItemId: "",
    });
    setIsTransactionModalOpen(true);
  };

  /** Pre-fills the same modal for ONE exact batch — the per-row Write Off
   * action — so it can never silently deduct from a different batch of
   * the same medicine than the one actually expired/damaged. */
  const openWriteOffModal = (item: MedicineStock & { medicine: Medicine }) => {
    if (!canWriteOffStock) {
      addToast({
        title: "Not permitted",
        description: "Your role may not write off stock.",
      });

      return;
    }
    let expStr = "";

    if (item.expiryDate) {
      const dateVal = item.expiryDate as any;
      const d =
        dateVal && typeof dateVal.toDate === "function"
          ? dateVal.toDate()
          : dateVal instanceof Date
            ? dateVal
            : parseLocalDate(dateVal);

      if (!isNaN(d.getTime())) expStr = formatLocalDate(d);
    }

    // recordStockTransaction only ever adjusts currentStock, never
    // schemeStock — pre-filling with the combined total would silently
    // leave scheme stock on an expired batch fully untouched and sellable.
    setTransactionFormData({
      medicineId: item.medicineId,
      type: "expired",
      quantity: String(item.currentStock),
      unitPrice: "",
      costPrice: "",
      salePrice: "",
      batchNumber: item.batchNumber || "",
      expiryDate: expStr,
      reason: "",
      invoiceNumber: "",
      stockItemId: item.id,
    });
    if (item.schemeStock > 0) {
      addToast({
        title: "Scheme stock not included",
        description: `This batch also has ${item.schemeStock} scheme-stock units — only regular stock (${item.currentStock}) is pre-filled. Adjust scheme stock separately via Edit Stock if it's also expired.`,
      });
    }
    setIsTransactionModalOpen(true);
  };

  /**
   * Confirm before an entry silently repriced the lot already on the shelf.
   *
   * Re-using a batch number — including leaving it blank, which becomes
   * "DEFAULT" for every medicine — does not add a second lot. It merges the
   * quantities into the existing batch and overwrites its price and expiry,
   * so the earlier lot's figures are simply gone. The clinic entered stock
   * at 2016 expiring 2029, then at 2017 expiring 2030, and ended with one
   * batch priced 2017: the counter then charged 2017, which looked like the
   * newest stock being dispensed first.
   *
   * A changed expiry is treated as strongly as a changed price — the same
   * batch number with a different expiry is a different lot by definition.
   */
  const confirmBatchOverwrite = async (
    medicineId: string,
    batchNumber: string,
    next: { salePrice?: number; costPrice?: number },
    nextExpiry?: string,
  ): Promise<boolean> => {
    const existing = stockItems.find(
      (item) =>
        item.medicineId === medicineId &&
        (item.batchNumber || "DEFAULT") === batchNumber,
    );

    if (!existing) return true;

    const priceChanged =
      typeof next.salePrice === "number" &&
      typeof existing.salePrice === "number" &&
      next.salePrice !== existing.salePrice;

    // expiryDate arrives as a Firestore Timestamp, a Date or a string
    // depending on the read path — the same three shapes openStockModal
    // already normalises above. Handing a Timestamp straight to
    // formatLocalDate throws (date.getFullYear is not a function).
    const prevExpiry = (() => {
      const raw = existing.expiryDate as any;

      if (!raw) return "";

      const d =
        typeof raw.toDate === "function"
          ? raw.toDate()
          : raw instanceof Date
            ? raw
            : parseLocalDate(raw);

      return isNaN(d.getTime()) ? "" : formatLocalDate(d);
    })();
    const expiryChanged = Boolean(
      nextExpiry && prevExpiry && nextExpiry !== prevExpiry,
    );

    if (!priceChanged && !expiryChanged) return true;

    const changes = [
      priceChanged
        ? `price NPR ${existing.salePrice} → NPR ${next.salePrice}`
        : null,
      expiryChanged ? `expiry ${prevExpiry} → ${nextExpiry}` : null,
    ]
      .filter(Boolean)
      .join("\n  ");

    return window.confirm(
      `Batch "${batchNumber}" already holds ${existing.currentStock} unit(s).\n\n` +
        `Continuing changes that existing batch:\n  ${changes}\n\n` +
        `This does NOT create a second batch — the old figures are replaced ` +
        `and the quantities merge.\n\n` +
        `To keep both lots separate, with their own price and expiry, cancel ` +
        `and enter a different batch number.`,
    );
  };

  const handleSaveStock = async () => {
    // reorderLevel is marked required (*) in the form below but was never
    // actually checked here — leaving it blank let `parseInt("")` (NaN)
    // through to Firestore, which then silently broke every downstream
    // low-stock comparison (`totalStock <= reorderLevel` is always false
    // against NaN), permanently hiding that item from low-stock alerts.
    const isEdit = Boolean(currentStockItem);

    if (
      !stockFormData.medicineId ||
      (!isEdit && !stockFormData.currentStock) ||
      !stockFormData.minimumStock ||
      !stockFormData.reorderLevel ||
      (!isEdit && isNaN(parseInt(stockFormData.currentStock))) ||
      isNaN(parseInt(stockFormData.minimumStock)) ||
      isNaN(parseInt(stockFormData.reorderLevel))
    ) {
      addToast({
        title: "Validation Error",
        description: "Please fill in all required fields with valid numbers",
      });

      return;
    }

    if (
      (!isEdit && parseInt(stockFormData.currentStock) < 0) ||
      parseInt(stockFormData.minimumStock) < 0 ||
      parseInt(stockFormData.reorderLevel) < 0
    ) {
      addToast({
        title: "Validation Error",
        description: "Stock quantities cannot be negative.",
      });

      return;
    }

    if (!clinicId || !userData?.id) return;

    setIsLoading(true);
    try {
      const settings = {
        minimumStock: parseInt(stockFormData.minimumStock),
        maximumStock: stockFormData.maximumStock
          ? parseInt(stockFormData.maximumStock)
          : undefined,
        reorderLevel: parseInt(stockFormData.reorderLevel),
        location: stockFormData.location || undefined,
        costPrice: stockFormData.costPrice
          ? parseFloat(stockFormData.costPrice)
          : undefined,
        salePrice: stockFormData.salePrice
          ? parseFloat(stockFormData.salePrice)
          : undefined,
      };
      const batchNumber = stockFormData.batchNumber || "DEFAULT";

      if (currentStockItem) {
        // Quantities are deliberately not written here. The form's
        // currentStock was read when the modal opened, so saving it back
        // overwrote any sale that landed meanwhile — with no ledger row
        // to show for the change. Quantities move through Record
        // Transaction, which re-reads and logs inside a transaction.
        await medicineService.updateMedicineStock(currentStockItem.id, {
          ...settings,
          batchNumber,
          expiryDate: stockFormData.expiryDate
            ? parseLocalDate(stockFormData.expiryDate)
            : null,
          updatedBy: userData.id,
        } as Partial<MedicineStock>);
        addToast({
          title: "Success",
          description: "Stock settings updated",
        });
      } else {
        // Leaving the batch number blank sends every entry to the same
        // "DEFAULT" batch, so a second lot does not become a second batch —
        // it overwrites the first lot's price and expiry and merges the
        // quantities. The clinic hit exactly this: stock entered at 2016
        // expiring 2029, then at 2017 expiring 2030, left one batch priced
        // 2017, which read as the system dispensing newest-first.
        if (
          !(await confirmBatchOverwrite(
            stockFormData.medicineId,
            batchNumber,
            settings,
            stockFormData.expiryDate,
          ))
        ) {
          setIsLoading(false);

          return;
        }

        // One transaction creates (or tops up) the batch and logs the
        // opening quantity, instead of a bare document with no ledger row.
        await medicineService.refillBatchStock({
          medicineId: stockFormData.medicineId,
          batchNumber,
          clinicId,
          branchId: branchScopeId || "",
          isAdd: true,
          regularQty: parseInt(stockFormData.currentStock),
          schemeQty: 0,
          updatedBy: userData.id,
          expiryDate: stockFormData.expiryDate
            ? parseLocalDate(stockFormData.expiryDate)
            : undefined,
          ...settings,
        });
        addToast({
          title: "Success",
          description: "Stock record created successfully",
        });
      }

      setIsStockModalOpen(false);
      fetchStockData();
      onStatsChange();
    } catch (error) {
      console.error("Error saving stock:", error);
      addToast({
        title: "Error",
        description: "Failed to save stock",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleSaveTransaction = async () => {
    if (!transactionFormData.medicineId || !transactionFormData.quantity) {
      addToast({
        title: "Validation Error",
        description: "Please fill in all required fields",
      });

      return;
    }

    // The input's min={0} is cosmetic only — browsers don't block a typed
    // minus sign — so a negative quantity here would otherwise flip a
    // sale/write-off into a silent stock increase (or an adjustment into
    // a negative stock count).
    if (parseInt(transactionFormData.quantity) < 0) {
      addToast({
        title: "Validation Error",
        description: "Quantity cannot be negative.",
      });

      return;
    }

    const isWriteOff =
      transactionFormData.type === "expired" ||
      transactionFormData.type === "damaged";

    if (isWriteOff) {
      if (!canWriteOffStock) {
        addToast({
          title: "Not permitted",
          description: "Your role may not write off stock.",
        });

        return;
      }
      if (!transactionFormData.reason.trim()) {
        addToast({
          title: "Reason required",
          description:
            "Writing off expired or damaged stock needs a reason, for the audit trail.",
        });

        return;
      }
    }

    if (!clinicId || !userData?.id) return;

    setIsLoading(true);
    try {
      const quantity = parseInt(transactionFormData.quantity);

      if (transactionFormData.type === "purchase") {
        // Route purchases through the batch-keyed refill path instead of
        // recordStockTransaction: that function only ever bumped
        // currentStock on whichever batch happened to be found first,
        // never touching costPrice/salePrice — so restocking at a new
        // rate silently kept the old batch's stale price (the client's
        // "multi price management" report). Matching on batchNumber here
        // means a genuinely new batch number creates its own priced
        // batch, and re-using the same batch number intentionally
        // updates that one batch's price.
        const batchNumber = transactionFormData.batchNumber || "DEFAULT";

        // Same guard as the Add Stock Item path — one implementation, so
        // the two entry points cannot drift apart on what counts as
        // overwriting an existing lot.
        if (
          !(await confirmBatchOverwrite(
            transactionFormData.medicineId,
            batchNumber,
            {
              salePrice: transactionFormData.salePrice
                ? parseFloat(transactionFormData.salePrice)
                : undefined,
            },
            transactionFormData.expiryDate,
          ))
        ) {
          setIsLoading(false);

          return;
        }

        await medicineService.refillBatchStock({
          medicineId: transactionFormData.medicineId,
          batchNumber,
          clinicId,
          branchId: branchScopeId || "",
          isAdd: true,
          regularQty: quantity,
          schemeQty: 0,
          updatedBy: userData.id,
          expiryDate: transactionFormData.expiryDate
            ? parseLocalDate(transactionFormData.expiryDate)
            : undefined,
          costPrice: transactionFormData.costPrice
            ? parseFloat(transactionFormData.costPrice)
            : undefined,
          salePrice: transactionFormData.salePrice
            ? parseFloat(transactionFormData.salePrice)
            : undefined,
          unitPrice: transactionFormData.costPrice
            ? parseFloat(transactionFormData.costPrice)
            : undefined,
          invoiceNumber: transactionFormData.invoiceNumber || undefined,
        });
      } else {
        // Prefer the exact batch the action was opened for (Write Off
        // always sets this); next, match on the batch number the form
        // carries (so an ad-hoc entry naming a specific batch hits that
        // batch even when the medicine has several); only fall back to
        // the ambiguous "first batch for this medicine" lookup when
        // neither is available.
        const stockItem = transactionFormData.stockItemId
          ? stockItems.find(
              (item) => item.id === transactionFormData.stockItemId,
            )
          : transactionFormData.batchNumber
            ? stockItems.find(
                (item) =>
                  item.medicineId === transactionFormData.medicineId &&
                  item.batchNumber === transactionFormData.batchNumber,
              )
            : stockItems.find(
                (item) => item.medicineId === transactionFormData.medicineId,
              );

        const transactionData = {
          medicineId: transactionFormData.medicineId,
          branchId: branchScopeId || "",
          type: transactionFormData.type,
          quantity: quantity,
          unitPrice: transactionFormData.unitPrice
            ? parseFloat(transactionFormData.unitPrice)
            : undefined,
          totalAmount: transactionFormData.unitPrice
            ? parseFloat(transactionFormData.unitPrice) * quantity
            : undefined,
          batchNumber: transactionFormData.batchNumber || undefined,
          expiryDate: transactionFormData.expiryDate
            ? parseLocalDate(transactionFormData.expiryDate)
            : undefined,
          reason: transactionFormData.reason || undefined,
          invoiceNumber: transactionFormData.invoiceNumber || undefined,
          clinicId,
          createdBy: userData.id,
        };

        // Atomic: re-reads the stock doc inside a transaction instead of
        // computing newStock from already-loaded, potentially stale state.
        await medicineService.recordStockTransaction(
          stockItem?.id || null,
          transactionData,
          true,
        );
      }

      addToast({
        title: "Success",
        description: "Stock transaction recorded successfully",
      });

      setIsTransactionModalOpen(false);
      fetchStockData();
      onStatsChange();
    } catch (error) {
      console.error("Error recording transaction:", error);
      addToast({
        title: "Error",
        description: "Failed to record transaction",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const filteredStockItems = stockItems.filter(
    (item) =>
      item.medicine.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      item.medicine.genericName
        ?.toLowerCase()
        .includes(searchQuery.toLowerCase()),
  );

  const lowStockItems = stockItems.filter((item) => {
    const totalStock = item.currentStock + (item.schemeStock || 0);

    return totalStock <= item.reorderLevel;
  });
  const outOfStockItems = stockItems.filter((item) => {
    const totalStock = item.currentStock + (item.schemeStock || 0);

    return totalStock === 0;
  });

  const isBatchExpired = (item: MedicineStock & { medicine: Medicine }) => {
    if (!item.expiryDate) return false;
    const dateVal = item.expiryDate as any;
    const d =
      dateVal && typeof dateVal.toDate === "function"
        ? dateVal.toDate()
        : dateVal instanceof Date
          ? dateVal
          : parseLocalDate(dateVal);

    return !isNaN(d.getTime()) && d.getTime() < Date.now();
  };

  const getStockStatus = (item: MedicineStock & { medicine: Medicine }) => {
    const totalStock = item.currentStock + (item.schemeStock || 0);

    // Expiry takes priority over quantity — stock that's merely plentiful
    // but expired is not "In Stock" in any sense that matters; it must not
    // read as fine at a glance.
    if (totalStock > 0 && isBatchExpired(item))
      return { label: "Expired", color: "danger" as const };
    if (totalStock === 0)
      return { label: "Out of Stock", color: "danger" as const };
    if (totalStock <= item.reorderLevel)
      return { label: "Low Stock", color: "warning" as const };

    return { label: "In Stock", color: "success" as const };
  };

  const getStockPercentage = (item: MedicineStock & { medicine: Medicine }) => {
    if (!item.maximumStock) return 0;
    const totalStock = item.currentStock + (item.schemeStock || 0);

    return Math.min((totalStock / item.maximumStock) * 100, 100);
  };

  return (
    <div className="space-y-6">
      {/* Stock overview stats */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="clarity-card p-4 text-center">
          <div className="flex items-center justify-center mb-2">
            <div className="p-1.5 bg-primary/10 rounded-lg">
              <IoArchiveOutline className="text-primary text-xl" />
            </div>
          </div>
          <p className="text-2xl font-bold text-[rgb(var(--color-text))]">
            {stockItems.length}
          </p>
          <p className="text-[12px] text-text-muted">Total Items</p>
        </div>

        <div className="clarity-card p-4 text-center">
          <div className="flex items-center justify-center mb-2">
            <div className="p-1.5 bg-warning/10 rounded-lg">
              <IoWarningOutline className="text-warning text-xl" />
            </div>
          </div>
          <p className="text-2xl font-bold text-[rgb(var(--color-text))]">
            {lowStockItems.length}
          </p>
          <p className="text-[12px] text-text-muted">Low Stock</p>
        </div>

        <div className="clarity-card p-4 text-center">
          <div className="flex items-center justify-center mb-2">
            <div className="p-1.5 bg-danger/10 rounded-lg">
              <IoAlertCircleOutline className="text-danger text-xl" />
            </div>
          </div>
          <p className="text-2xl font-bold text-[rgb(var(--color-text))]">
            {outOfStockItems.length}
          </p>
          <p className="text-[12px] text-text-muted">Out of Stock</p>
        </div>

        <div className="clarity-card p-4 text-center">
          <div className="flex items-center justify-center mb-2">
            <div className="p-1.5 bg-health-500/10 rounded-lg">
              <IoCheckmarkCircleOutline className="text-health-500 text-xl" />
            </div>
          </div>
          <p className="text-2xl font-bold text-[rgb(var(--color-text))]">
            {stockItems.length - lowStockItems.length}
          </p>
          <p className="text-[12px] text-text-muted">Adequate Stock</p>
        </div>
      </div>

      {/* Header actions */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div className="w-full sm:max-w-md">
          <Input
            placeholder="Search stock items..."
            startContent={<IoSearchOutline className="text-default-400" />}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
        <div className="flex gap-2">
          <Button
            color="secondary"
            startContent={<IoReceiptOutline />}
            onClick={openTransactionModal}
          >
            Add Transaction
          </Button>
          <Button
            color="primary"
            startContent={<IoAddOutline />}
            onClick={() => openStockModal()}
          >
            Add Stock Item
          </Button>
        </div>
      </div>

      {/* Stock management tabs */}
      <Card className="border border-default-200">
        <CardBody className="p-0">
          <Tabs
            className="w-full"
            selectedKey={selectedTab}
            onSelectionChange={(key) => setSelectedTab(key as string)}
          >
            <Tab key="overview" title="Stock Overview">
              <div className="p-0">
                <div className="overflow-x-auto">
                  <table className="clarity-table w-full text-left border-collapse min-w-[900px]">
                    <thead>
                      <tr className="bg-[rgb(var(--color-surface-2))] border-b border-[rgb(var(--color-border))]">
                        <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase">
                          MEDICINE
                        </th>
                        <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase">
                          CURRENT STOCK
                        </th>
                        <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase">
                          RATE (COST / SALE)
                        </th>
                        <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase">
                          VALUE
                        </th>
                        <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase">
                          STOCK LEVEL
                        </th>
                        <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase">
                          REORDER LEVEL
                        </th>
                        <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase">
                          LOCATION
                        </th>
                        <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase">
                          STATUS
                        </th>
                        <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase w-24">
                          ACTIONS
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))]">
                      {isLoading ? (
                        <tr>
                          <td className="px-5 py-10 text-center" colSpan={9}>
                            <div className="flex flex-col items-center gap-2 text-[rgb(var(--color-text-muted)/0.7)] text-[12.5px]">
                              <div className="h-5 w-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                              <span>Loading stock...</span>
                            </div>
                          </td>
                        </tr>
                      ) : filteredStockItems.length === 0 ? (
                        <tr>
                          <td
                            className="px-5 py-10 text-center text-[rgb(var(--color-text-muted))]"
                            colSpan={9}
                          >
                            No stock items found
                          </td>
                        </tr>
                      ) : (
                        filteredStockItems.map((item) => {
                          const status = getStockStatus(item);
                          const percentage = getStockPercentage(item);
                          const totalUnits =
                            item.currentStock + (item.schemeStock || 0);
                          const batchValue =
                            totalUnits * (item.costPrice || 0);

                          return (
                            <tr
                              key={item.id}
                              className="hover:bg-[rgb(var(--color-surface-2))/0.5] transition-colors"
                            >
                              <td className="px-5 py-3">
                                <div>
                                  <p className="font-semibold text-[13.5px] text-[rgb(var(--color-text))]">
                                    {item.medicine.name}
                                  </p>
                                  {item.medicine.genericName && (
                                    <p className="text-[11.5px] text-[rgb(var(--color-text-muted)/0.7)]">
                                      {item.medicine.genericName}
                                    </p>
                                  )}
                                  <p className="text-[11px] text-[rgb(var(--color-text-muted)/0.8)] mt-0.5">
                                    <span className="font-semibold text-primary/80">
                                      Batch:
                                    </span>{" "}
                                    {item.batchNumber || "DEFAULT"}
                                    <span className="mx-1 text-[rgb(var(--color-text-muted)/0.4)]">
                                      |
                                    </span>
                                    <span className="font-semibold text-rose-500/80">
                                      Expires:
                                    </span>{" "}
                                    {(() => {
                                      const dateVal = item.expiryDate as any;

                                      if (!dateVal) return "N/A";
                                      const d =
                                        dateVal &&
                                        typeof dateVal.toDate === "function"
                                          ? dateVal.toDate()
                                          : dateVal instanceof Date
                                            ? dateVal
                                            : parseLocalDate(dateVal);

                                      return isNaN(d.getTime())
                                        ? "N/A"
                                        : d.toLocaleDateString("en-US", {
                                            year: "numeric",
                                            month: "short",
                                            day: "numeric",
                                          });
                                    })()}
                                  </p>
                                </div>
                              </td>
                              <td className="px-5 py-3">
                                <div className="space-y-1">
                                  <p className="text-[13px] text-[rgb(var(--color-text))]">
                                    <span className="font-medium text-[rgb(var(--color-text-muted))]">
                                      Regular:
                                    </span>{" "}
                                    {item.currentStock} {item.medicine.unit}
                                    {item.schemeStock > 0 && (
                                      <span className="text-[rgb(var(--color-text-muted)/0.6)]">
                                        {" "}
                                        |{" "}
                                        <span className="font-medium">
                                          Scheme:
                                        </span>{" "}
                                        {item.schemeStock}
                                      </span>
                                    )}
                                  </p>
                                  {item.maximumStock && (
                                    <div className="w-24 h-1 bg-[rgb(var(--color-surface-3))] rounded-full overflow-hidden">
                                      <div
                                        className={`h-full ${status.color === "danger" ? "bg-rose-500" : status.color === "warning" ? "bg-saffron-500" : "bg-health-500"}`}
                                        style={{ width: `${percentage}%` }}
                                      />
                                    </div>
                                  )}
                                </div>
                              </td>
                              <td className="px-5 py-3">
                                {item.costPrice != null ||
                                item.salePrice != null ? (
                                  <p className="text-[12.5px] text-[rgb(var(--color-text-muted))]">
                                    <span className="font-medium">C:</span>{" "}
                                    {item.costPrice != null
                                      ? `NPR ${item.costPrice}`
                                      : "—"}
                                    <br />
                                    <span className="font-medium">S:</span>{" "}
                                    {item.salePrice != null
                                      ? `NPR ${item.salePrice}`
                                      : "—"}
                                  </p>
                                ) : (
                                  <span className="text-[12px] text-[rgb(var(--color-text-muted)/0.4)] italic">
                                    Not set
                                  </span>
                                )}
                              </td>
                              <td className="px-5 py-3">
                                <span className="text-[13px] font-semibold text-[rgb(var(--color-text))] font-[tabular-nums]">
                                  NPR {batchValue.toLocaleString()}
                                </span>
                              </td>
                              <td className="px-5 py-3">
                                {item.maximumStock ? (
                                  <span className="text-[12.5px] text-[rgb(var(--color-text-muted))]">
                                    {item.currentStock +
                                      (item.schemeStock || 0)}{" "}
                                    / {item.maximumStock}
                                  </span>
                                ) : (
                                  <span className="text-[12px] text-[rgb(var(--color-text-muted)/0.4)] italic">
                                    No max set
                                  </span>
                                )}
                              </td>
                              <td className="px-5 py-3">
                                <span className="text-[12.5px] text-[rgb(var(--color-text-muted))]">
                                  {item.reorderLevel} {item.medicine.unit}
                                </span>
                              </td>
                              <td className="px-5 py-3">
                                {item.location ? (
                                  <span className="text-[12.5px] text-[rgb(var(--color-text-muted))]">
                                    {item.location}
                                  </span>
                                ) : (
                                  <span className="text-[12px] text-[rgb(var(--color-text-muted)/0.4)] italic">
                                    No location
                                  </span>
                                )}
                              </td>
                              <td className="px-5 py-3">
                                <span
                                  className={`inline-flex px-2 py-0.5 rounded text-[10.5px] font-bold border ${
                                    status.color === "danger"
                                      ? "bg-rose-500/10 text-rose-500 border-rose-500/20"
                                      : status.color === "warning"
                                        ? "bg-saffron-500/10 text-saffron-500 border-saffron-500/20"
                                        : "bg-health-500/10 text-health-500 border-health-500/20"
                                  }`}
                                >
                                  {status.label}
                                </span>
                              </td>
                              <td className="px-5 py-3">
                                <div className="flex gap-1.5">
                                  <button
                                    className="p-1.5 rounded border border-[rgb(var(--color-border))] text-[rgb(var(--color-text-muted))] hover:text-primary hover:border-primary/30 hover:bg-primary/5 transition-colors"
                                    title="Edit Stock"
                                    onClick={() => openStockModal(item)}
                                  >
                                    <IoCreateOutline className="w-4 h-4" />
                                  </button>
                                  <button
                                    className="p-1.5 rounded border border-[rgb(var(--color-border))] text-[rgb(var(--color-text-muted))] hover:text-health-500 hover:border-health-500/30 hover:bg-health-500/5 transition-colors"
                                    title="History"
                                    onClick={() => {
                                      fetchTransactions(item.medicineId);
                                      setSelectedTab("transactions");
                                    }}
                                  >
                                    <IoTimeOutline className="w-4 h-4" />
                                  </button>
                                  {isBatchExpired(item) &&
                                    item.currentStock + (item.schemeStock || 0) >
                                      0 && (
                                      <button
                                        className="p-1.5 rounded border border-rose-500/30 text-rose-500 hover:bg-rose-500/10 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                                        disabled={!canWriteOffStock}
                                        title={
                                          canWriteOffStock
                                            ? "Write off this expired batch"
                                            : "Your role may not write off stock"
                                        }
                                        onClick={() => openWriteOffModal(item)}
                                      >
                                        <IoWarningOutline className="w-4 h-4" />
                                      </button>
                                    )}
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                    {filteredStockItems.length > 0 && (
                      <tfoot>
                        <tr className="bg-[rgb(var(--color-surface-2))] border-t-2 border-[rgb(var(--color-border))]">
                          <td
                            className="px-5 py-3 text-[12px] font-semibold text-[rgb(var(--color-text))] uppercase tracking-[0.04em]"
                            colSpan={2}
                          >
                            Total ({filteredStockItems.length} batches)
                          </td>
                          <td className="px-5 py-3" />
                          <td className="px-5 py-3 text-[13px] font-bold text-[rgb(var(--color-text))] font-[tabular-nums]">
                            NPR{" "}
                            {filteredStockItems
                              .reduce(
                                (sum, item) =>
                                  sum +
                                  (item.currentStock +
                                    (item.schemeStock || 0)) *
                                    (item.costPrice || 0),
                                0,
                              )
                              .toLocaleString()}
                          </td>
                          <td className="px-5 py-3" colSpan={4} />
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              </div>
            </Tab>

            <Tab key="low-stock" title="Low Stock Alerts">
              <div className="p-0">
                {lowStockItems.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
                    <div className="w-16 h-16 rounded-full bg-health-500/10 flex items-center justify-center border border-health-500/20 mb-4">
                      <IoCheckmarkCircleOutline className="text-3xl text-health-500" />
                    </div>
                    <h3 className="text-lg font-semibold text-health-500">
                      All Good!
                    </h3>
                    <p className="text-[13px] text-[rgb(var(--color-text-muted))] mt-1 max-w-xs">
                      No items are currently running low on stock. Your
                      inventory levels are adequate.
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="clarity-table w-full text-left border-collapse min-w-[700px]">
                      <thead>
                        <tr className="bg-[rgb(var(--color-surface-2))] border-b border-[rgb(var(--color-border))]">
                          <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase">
                            MEDICINE
                          </th>
                          <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase">
                            CURRENT STOCK
                          </th>
                          <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase">
                            REORDER LEVEL
                          </th>
                          <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase">
                            SHORTAGE
                          </th>
                          <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase">
                            SUGGESTED REORDER
                          </th>
                          <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase w-24">
                            ACTIONS
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))]">
                        {lowStockItems.map((item) => {
                          const totalStock =
                            item.currentStock + (item.schemeStock || 0);
                          // Top up to the max shelf level when one's set;
                          // otherwise a sane default of twice the reorder
                          // level, so there's always a concrete number to
                          // act on rather than just "this is low."
                          const suggestedQty = item.maximumStock
                            ? Math.max(0, item.maximumStock - totalStock)
                            : Math.max(0, item.reorderLevel * 2 - totalStock);
                          const unitCost = item.costPrice ?? item.medicine.costPrice ?? 0;
                          const estCost = suggestedQty * unitCost;

                          return (
                          <tr
                            key={item.id}
                            className="hover:bg-[rgb(var(--color-surface-2))/0.5] transition-colors"
                          >
                            <td className="px-5 py-3">
                              <div className="flex items-center gap-2">
                                <IoWarningOutline className="text-saffron-500 w-4 h-4" />
                                <div>
                                  <p className="font-semibold text-[13.5px] text-[rgb(var(--color-text))]">
                                    {item.medicine.name}
                                  </p>
                                  {item.medicine.genericName && (
                                    <p className="text-[11px] text-[rgb(var(--color-text-muted)/0.7)]">
                                      {item.medicine.genericName}
                                    </p>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className="px-5 py-3">
                              <span className="text-[13px] font-medium text-saffron-500">
                                Regular: {item.currentStock}{" "}
                                {item.medicine.unit}
                                {item.schemeStock > 0 && (
                                  <span className="text-[rgb(var(--color-text-muted)/0.6)]">
                                    {" "}
                                    | Scheme: {item.schemeStock}
                                  </span>
                                )}
                              </span>
                            </td>
                            <td className="px-5 py-3">
                              <span className="text-[12.5px] text-[rgb(var(--color-text-muted))]">
                                {item.reorderLevel} {item.medicine.unit}
                              </span>
                            </td>
                            <td className="px-5 py-3">
                              <span className="text-rose-500 font-bold text-[13px]">
                                {Math.max(
                                  0,
                                  item.reorderLevel -
                                    (item.currentStock +
                                      (item.schemeStock || 0)),
                                )}{" "}
                                {item.medicine.unit}
                              </span>
                            </td>
                            <td className="px-5 py-3">
                              <div>
                                <p className="text-[13px] font-semibold text-primary">
                                  {suggestedQty} {item.medicine.unit}
                                </p>
                                {suggestedQty > 0 && (
                                  <p className="text-[11px] text-[rgb(var(--color-text-muted))]">
                                    {unitCost > 0
                                      ? `~NPR ${estCost.toLocaleString()}`
                                      : "no cost on record"}
                                  </p>
                                )}
                              </div>
                            </td>
                            <td className="px-5 py-3">
                              <button
                                className="clarity-btn clarity-btn-primary px-3 py-1 text-[11.5px]"
                                onClick={() => openStockModal(item)}
                              >
                                Restock
                              </button>
                            </td>
                          </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </Tab>

            <Tab key="transactions" title="Recent Transactions">
              <div className="p-0">
                {stockTransactions.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
                    <div className="w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center border border-primary/20 mb-4">
                      <IoReceiptOutline className="text-3xl text-primary" />
                    </div>
                    <h3 className="text-lg font-semibold text-[rgb(var(--color-text))]">
                      No Transactions Found
                    </h3>
                    <p className="text-[13px] text-[rgb(var(--color-text-muted))] mt-1 max-w-xs">
                      No recent stock transactions recorded for this medicine.
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="clarity-table w-full text-left border-collapse min-w-[800px]">
                      <thead>
                        <tr className="bg-[rgb(var(--color-surface-2))] border-b border-[rgb(var(--color-border))]">
                          <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase">
                            DATE
                          </th>
                          <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase">
                            TYPE
                          </th>
                          <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase">
                            QUANTITY
                          </th>
                          <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase">
                            STOCK CHANGE
                          </th>
                          <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase">
                            AMOUNT
                          </th>
                          <th className="px-5 py-3 text-[11px] font-semibold text-[rgb(var(--color-text-muted))] tracking-[0.06em] uppercase">
                            REFERENCE
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))]">
                        {stockTransactions.map((transaction) => (
                          <tr
                            key={transaction.id}
                            className="hover:bg-[rgb(var(--color-surface-2))/0.5] transition-colors"
                          >
                            <td className="px-5 py-3">
                              <span className="text-[12.5px] text-[rgb(var(--color-text-muted))]">
                                {transaction.createdAt
                                  ? transaction.createdAt.toLocaleDateString()
                                  : "N/A"}
                              </span>
                            </td>
                            <td className="px-5 py-3">
                              <span
                                className={`inline-flex px-2 py-0.5 rounded text-[10px] font-bold border uppercase ${
                                  transaction.type === "purchase" ||
                                  transaction.type === "returned"
                                    ? "bg-health-500/10 text-health-500 border-health-500/20"
                                    : transaction.type === "sale"
                                      ? "bg-primary/10 text-primary border-primary/20"
                                      : transaction.type === "adjustment"
                                        ? "bg-saffron-500/10 text-saffron-500 border-saffron-500/20"
                                        : "bg-rose-500/10 text-rose-500 border-rose-500/20"
                                }`}
                              >
                                {transaction.type === "returned"
                                  ? "Sales Return"
                                  : transaction.type === "purchaseReturn"
                                    ? "Purchase Return"
                                    : transaction.type}
                              </span>
                            </td>
                            <td className="px-5 py-3">
                              <span className="text-[13px] font-semibold text-[rgb(var(--color-text))]">
                                {transaction.quantity}
                              </span>
                            </td>
                            <td className="px-5 py-3">
                              <div className="flex items-center gap-1.5">
                                {signedStockMovement(transaction) >= 0 ? (
                                  <IoTrendingUpOutline className="text-health-500 w-3.5 h-3.5" />
                                ) : (
                                  <IoTrendingDownOutline className="text-rose-500 w-3.5 h-3.5" />
                                )}
                                <span className="text-[12.5px] text-[rgb(var(--color-text-muted))]">
                                  {transaction.previousStock} →{" "}
                                  <span className="font-medium text-[rgb(var(--color-text))]">
                                    {transaction.newStock}
                                  </span>
                                </span>
                              </div>
                            </td>
                            <td className="px-5 py-3">
                              {transaction.totalAmount ? (
                                <span className="text-[13px] font-semibold text-[rgb(var(--color-text))]">
                                  NPR {transaction.totalAmount}
                                </span>
                              ) : (
                                <span className="text-[12px] text-[rgb(var(--color-text-muted)/0.4)]">
                                  N/A
                                </span>
                              )}
                            </td>
                            <td className="px-5 py-3">
                              <span
                                className="text-[12.5px] text-[rgb(var(--color-text-muted))] line-clamp-1 max-w-[150px]"
                                title={
                                  transaction.invoiceNumber ||
                                  transaction.reason
                                }
                              >
                                {transaction.invoiceNumber ||
                                  transaction.reason ||
                                  "—"}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </Tab>
          </Tabs>
        </CardBody>
      </Card>

      {/* Stock Modal */}
      <Modal
        isOpen={isStockModalOpen}
        size="2xl"
        onClose={() => setIsStockModalOpen(false)}
      >
        <ModalContent>
          <ModalHeader>
            <div className="flex items-center gap-2">
              <IoArchiveOutline className="text-primary" />
              <span>{currentStockItem ? "Edit Stock" : "Add Stock Item"}</span>
            </div>
          </ModalHeader>
          <ModalBody>
            <div className="space-y-4">
              <div>
                <label className="text-sm font-medium text-default-700 mb-1.5 block">
                  Medicine <span className="text-danger">*</span>
                </label>
                <select
                  required
                  className="w-full p-3 border border-default-300 rounded-lg"
                  disabled={!!currentStockItem}
                  name="medicineId"
                  value={stockFormData.medicineId}
                  onChange={(e) => handleStockChange(e as any)}
                >
                  <option value="">Select a medicine</option>
                  {medicines.map((medicine) => (
                    <option key={medicine.id} value={medicine.id}>
                      {medicine.name}{" "}
                      {medicine.genericName ? `(${medicine.genericName})` : ""}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-sm font-medium text-default-700 mb-1.5 block">
                    Current Stock <span className="text-danger">*</span>
                  </label>
                  <Input
                    required
                    description={
                      currentStockItem
                        ? "Change quantities with Record Transaction so the movement is logged."
                        : undefined
                    }
                    isReadOnly={!!currentStockItem}
                    name="currentStock"
                    placeholder="Enter current stock"
                    type="number"
                    value={stockFormData.currentStock}
                    variant="bordered"
                    onChange={handleStockChange}
                  />
                </div>

                <div>
                  <label className="text-sm font-medium text-default-700 mb-1.5 block">
                    Minimum Stock <span className="text-danger">*</span>
                  </label>
                  <Input
                    required
                    name="minimumStock"
                    placeholder="Enter minimum stock"
                    type="number"
                    value={stockFormData.minimumStock}
                    variant="bordered"
                    onChange={handleStockChange}
                  />
                </div>

                <div>
                  <label className="text-sm font-medium text-default-700 mb-1.5 block">
                    Maximum Stock
                  </label>
                  <Input
                    name="maximumStock"
                    placeholder="Enter maximum stock"
                    type="number"
                    value={stockFormData.maximumStock}
                    variant="bordered"
                    onChange={handleStockChange}
                  />
                </div>

                <div>
                  <label className="text-sm font-medium text-default-700 mb-1.5 block">
                    Reorder Level <span className="text-danger">*</span>
                  </label>
                  <Input
                    required
                    name="reorderLevel"
                    placeholder="Enter reorder level"
                    type="number"
                    value={stockFormData.reorderLevel}
                    variant="bordered"
                    onChange={handleStockChange}
                  />
                </div>

                <div>
                  <label className="text-sm font-medium text-default-700 mb-1.5 block">
                    Batch Number
                  </label>
                  <Input
                    name="batchNumber"
                    placeholder="Enter batch number"
                    value={stockFormData.batchNumber}
                    variant="bordered"
                    onChange={handleStockChange}
                  />
                </div>

                <div>
                  <label className="text-sm font-medium text-default-700 mb-1.5 block">
                    Expiry Date
                  </label>
                  <Input
                    name="expiryDate"
                    type="date"
                    value={stockFormData.expiryDate}
                    variant="bordered"
                    onChange={handleStockChange}
                  />
                </div>

                <div>
                  <label className="text-sm font-medium text-default-700 mb-1.5 block">
                    Cost Price (NPR)
                  </label>
                  <Input
                    description="Purchase price for this specific batch."
                    name="costPrice"
                    placeholder="Enter cost price"
                    startContent={
                      <div className="pointer-events-none flex items-center">
                        <span className="text-default-400 text-small">
                          NPR
                        </span>
                      </div>
                    }
                    type="number"
                    value={stockFormData.costPrice}
                    variant="bordered"
                    onChange={handleStockChange}
                  />
                </div>

                <div>
                  <label className="text-sm font-medium text-default-700 mb-1.5 block">
                    Sale Price / MRP (NPR)
                  </label>
                  <Input
                    description="Selling price for this specific batch."
                    name="salePrice"
                    placeholder="Enter sale price"
                    startContent={
                      <div className="pointer-events-none flex items-center">
                        <span className="text-default-400 text-small">
                          NPR
                        </span>
                      </div>
                    }
                    type="number"
                    value={stockFormData.salePrice}
                    variant="bordered"
                    onChange={handleStockChange}
                  />
                </div>
              </div>

              <div>
                <label className="text-sm font-medium text-default-700 mb-1.5 block">
                  Storage Location
                </label>
                <Input
                  name="location"
                  placeholder="Enter storage location"
                  value={stockFormData.location}
                  variant="bordered"
                  onChange={handleStockChange}
                />
              </div>
            </div>
          </ModalBody>
          <ModalFooter>
            <Button
              color="default"
              variant="bordered"
              onClick={() => setIsStockModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              color="primary"
              isLoading={isLoading}
              onClick={handleSaveStock}
            >
              Save Stock
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* Transaction Modal */}
      <Modal
        isOpen={isTransactionModalOpen}
        size="2xl"
        onClose={() => setIsTransactionModalOpen(false)}
      >
        <ModalContent>
          <ModalHeader>
            <div className="flex items-center gap-2">
              <IoReceiptOutline className="text-primary" />
              <span>Add Stock Transaction</span>
            </div>
          </ModalHeader>
          <ModalBody>
            <div className="space-y-4">
              <div>
                <label className="text-sm font-medium text-default-700 mb-1.5 block">
                  Medicine <span className="text-danger">*</span>
                </label>
                <select
                  required
                  className="w-full p-3 border border-default-300 rounded-lg"
                  name="medicineId"
                  value={transactionFormData.medicineId}
                  onChange={handleTransactionChange}
                >
                  <option value="">Select a medicine</option>
                  {medicines.map((medicine) => (
                    <option key={medicine.id} value={medicine.id}>
                      {medicine.name}{" "}
                      {medicine.genericName ? `(${medicine.genericName})` : ""}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-sm font-medium text-default-700 mb-1.5 block">
                    Transaction Type <span className="text-danger">*</span>
                  </label>
                  <select
                    required
                    className="w-full p-3 border border-default-300 rounded-lg"
                    name="type"
                    value={transactionFormData.type}
                    onChange={handleTransactionChange}
                  >
                    <option value="purchase">Purchase</option>
                    <option value="sale">Sale</option>
                    <option value="adjustment">Adjustment</option>
                    <option value="expired">Expired</option>
                    <option value="damaged">Damaged</option>
                    <option value="returned">Sales Return (from patient)</option>
                    <option value="purchaseReturn">
                      Purchase Return (to supplier)
                    </option>
                  </select>
                </div>

                <div>
                  <label className="text-sm font-medium text-default-700 mb-1.5 block">
                    {transactionFormData.type === "adjustment"
                      ? "New Total Stock Count"
                      : "Quantity"}{" "}
                    <span className="text-danger">*</span>
                  </label>
                  <Input
                    required
                    description={
                      transactionFormData.type === "adjustment"
                        ? "This REPLACES the batch's stock count — it is not added to what's currently there. Enter the actual counted total, not how many you're adding or removing."
                        : undefined
                    }
                    min={0}
                    name="quantity"
                    placeholder={
                      transactionFormData.type === "adjustment"
                        ? "Enter the actual counted stock total"
                        : "Enter quantity"
                    }
                    type="number"
                    value={transactionFormData.quantity}
                    variant="bordered"
                    onChange={(e) => handleTransactionChange(e as any)}
                  />
                </div>

                {clinicSettings?.sellsMedicines &&
                  (transactionFormData.type === "purchase" ? (
                    <>
                      <div>
                        <label className="text-sm font-medium text-default-700 mb-1.5 block">
                          Cost Price (NPR)
                        </label>
                        <Input
                          description="Purchase price for this batch — separate from older batches of the same medicine."
                          name="costPrice"
                          placeholder="Enter cost price"
                          startContent={
                            <div className="pointer-events-none flex items-center">
                              <span className="text-default-400 text-small">
                                NPR
                              </span>
                            </div>
                          }
                          type="number"
                          value={transactionFormData.costPrice}
                          variant="bordered"
                          onChange={(e) => handleTransactionChange(e as any)}
                        />
                      </div>

                      <div>
                        <label className="text-sm font-medium text-default-700 mb-1.5 block">
                          Sale Price / MRP (NPR)
                        </label>
                        <Input
                          description="Selling price for this batch."
                          name="salePrice"
                          placeholder="Enter sale price"
                          startContent={
                            <div className="pointer-events-none flex items-center">
                              <span className="text-default-400 text-small">
                                NPR
                              </span>
                            </div>
                          }
                          type="number"
                          value={transactionFormData.salePrice}
                          variant="bordered"
                          onChange={(e) => handleTransactionChange(e as any)}
                        />
                      </div>
                    </>
                  ) : (
                    <div>
                      <label className="text-sm font-medium text-default-700 mb-1.5 block">
                        Unit Price (NPR)
                      </label>
                      <Input
                        name="unitPrice"
                        placeholder="Enter unit price"
                        startContent={
                          <div className="pointer-events-none flex items-center">
                            <span className="text-default-400 text-small">
                              NPR
                            </span>
                          </div>
                        }
                        type="number"
                        value={transactionFormData.unitPrice}
                        variant="bordered"
                        onChange={(e) => handleTransactionChange(e as any)}
                      />
                    </div>
                  ))}

                <div>
                  <label className="text-sm font-medium text-default-700 mb-1.5 block">
                    Batch Number
                  </label>
                  <Input
                    description={
                      transactionFormData.type === "purchase"
                        ? "Buying at a different price? Use a new batch number so this lot keeps its own price instead of overwriting an older batch's."
                        : undefined
                    }
                    name="batchNumber"
                    placeholder="Enter batch number"
                    value={transactionFormData.batchNumber}
                    variant="bordered"
                    onChange={(e) => handleTransactionChange(e as any)}
                  />
                </div>

                <div>
                  <label className="text-sm font-medium text-default-700 mb-1.5 block">
                    Expiry Date
                  </label>
                  <Input
                    name="expiryDate"
                    type="date"
                    value={transactionFormData.expiryDate}
                    variant="bordered"
                    onChange={(e) => handleTransactionChange(e as any)}
                  />
                </div>

                <div>
                  <label className="text-sm font-medium text-default-700 mb-1.5 block">
                    Invoice Number
                  </label>
                  <Input
                    name="invoiceNumber"
                    placeholder="Enter invoice number"
                    value={transactionFormData.invoiceNumber}
                    variant="bordered"
                    onChange={(e) => handleTransactionChange(e as any)}
                  />
                </div>
              </div>

              <div>
                <label className="text-sm font-medium text-default-700 mb-1.5 block">
                  Reason/Notes
                  {(transactionFormData.type === "expired" ||
                    transactionFormData.type === "damaged") && (
                    <span className="text-danger"> * required for write-offs</span>
                  )}
                </label>
                <Input
                  isRequired={
                    transactionFormData.type === "expired" ||
                    transactionFormData.type === "damaged"
                  }
                  name="reason"
                  placeholder={
                    transactionFormData.type === "expired" ||
                    transactionFormData.type === "damaged"
                      ? "Why this stock is being written off (required)"
                      : "Enter reason or notes"
                  }
                  value={transactionFormData.reason}
                  variant="bordered"
                  onChange={(e) => handleTransactionChange(e as any)}
                />
              </div>
            </div>
          </ModalBody>
          <ModalFooter>
            <Button
              color="default"
              variant="bordered"
              onClick={() => setIsTransactionModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              color="primary"
              isLoading={isLoading}
              onClick={handleSaveTransaction}
            >
              Record Transaction
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </div>
  );
}
