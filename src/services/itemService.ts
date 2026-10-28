import {
  collection,
  doc,
  getDoc,
  getDocs,
  addDoc,
  updateDoc,
  query,
  where,
  orderBy,
  Timestamp,
  runTransaction,
} from "firebase/firestore";

import { db } from "../config/firebase";
import { Item, ItemPurchase } from "../types/models";

const ITEMS_COLLECTION = "items";
const ITEM_PURCHASES_COLLECTION = "itemPurchases";

/**
 * Service for managing inventory items (non-medicines)
 */
export const itemService = {
  /**
   * Get all items for a specific clinic
   */
  async getItemsByClinic(clinicId: string): Promise<Item[]> {
    try {
      const itemsRef = collection(db, ITEMS_COLLECTION);
      const constraints: any[] = [
        where("isActive", "==", true),
        where("clinicId", "==", clinicId),
      ];

      const q = query(itemsRef, ...constraints);
      const querySnapshot = await getDocs(q);
      const items: Item[] = [];

      querySnapshot.forEach((doc) => {
        const data = doc.data();

        items.push({
          ...data,
          id: doc.id,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
          purchaseDate: data.purchaseDate?.toDate(),
        } as Item);
      });

      // Sort in memory by name
      return items.sort((a, b) => a.name.localeCompare(b.name));
    } catch (error) {
      console.error("Error getting items by clinic:", error);
      throw error;
    }
  },

  /**
   * Create a new item
   */
  async createItem(
    itemData: Omit<Item, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    try {
      const itemsRef = collection(db, ITEMS_COLLECTION);

      const now = Timestamp.now();

      // Sanitize undefined fields
      const sanitize = (obj: any) => {
        const cleaned: any = {};

        Object.keys(obj).forEach((key) => {
          if (obj[key] !== undefined) cleaned[key] = obj[key];
        });

        return cleaned;
      };

      const data = sanitize({
        ...itemData,
        purchaseDate: itemData.purchaseDate
          ? itemData.purchaseDate instanceof Timestamp
            ? itemData.purchaseDate
            : Timestamp.fromDate(new Date(itemData.purchaseDate))
          : null,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });

      const docRef = await addDoc(itemsRef, data);

      console.log("Item created with ID:", docRef.id);

      return docRef.id;
    } catch (error) {
      console.error("Error creating item:", error);
      throw error;
    }
  },

  /**
   * Get an item by ID
   */
  async getItemById(id: string): Promise<Item | null> {
    try {
      const docRef = doc(db, ITEMS_COLLECTION, id);
      const docSnap = await getDoc(docRef);

      if (docSnap.exists()) {
        const data = docSnap.data();

        return {
          ...data,
          id: docSnap.id,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
          purchaseDate: data.purchaseDate?.toDate(),
        } as Item;
      }

      return null;
    } catch (error) {
      console.error("Error getting item by ID:", error);
      throw error;
    }
  },

  /**
   * Update an item
   */
  async updateItem(
    id: string,
    updates: Partial<Omit<Item, "id" | "createdAt" | "updatedAt">>,
  ): Promise<void> {
    try {
      const docRef = doc(db, ITEMS_COLLECTION, id);
      const now = Timestamp.now();

      // Sanitize undefined fields
      const sanitize = (obj: any) => {
        const cleaned: any = {};

        Object.keys(obj).forEach((key) => {
          if (obj[key] !== undefined) cleaned[key] = obj[key];
        });

        return cleaned;
      };

      await updateDoc(
        docRef,
        sanitize({
          ...updates,
          purchaseDate: updates.purchaseDate
            ? updates.purchaseDate instanceof Timestamp
              ? updates.purchaseDate
              : Timestamp.fromDate(new Date(updates.purchaseDate as any))
            : undefined,
          updatedAt: now,
        }),
      );

      console.log("Item updated successfully");
    } catch (error) {
      console.error("Error updating item:", error);
      throw error;
    }
  },

  /**
   * Issue stock out of a general-inventory item. Re-reads the item's
   * quantity fresh inside a transaction and re-validates availability
   * there — not against whatever quantity the caller's own (possibly
   * stale, one-shot-fetched) component state last saw — so two issues
   * racing on the same item can't both pass an availability check against
   * the same stale number and together issue more than was ever in stock.
   */
  async issueStock(id: string, issuedQty: number): Promise<{ newQuantity: number }> {
    return runTransaction(db, async (transaction) => {
      const ref = doc(db, ITEMS_COLLECTION, id);
      const snap = await transaction.get(ref);

      if (!snap.exists()) {
        throw new Error("Item not found");
      }

      const current = snap.data().quantity || 0;

      if (current < issuedQty) {
        throw new Error(
          `Insufficient quantity. Available: ${current}, Requested: ${issuedQty}`,
        );
      }

      const newQuantity = current - issuedQty;

      transaction.update(ref, { quantity: newQuantity, updatedAt: Timestamp.now() });

      return { newQuantity };
    });
  },

  /**
   * Add stock to a general-inventory item (a refill/purchase), blending
   * the new unit price into a weighted-average purchasePrice. Re-reads
   * quantity AND purchasePrice fresh inside the transaction — the
   * weighted-average math itself depends on the pre-refill quantity, so a
   * stale read would silently compute the wrong blended price as well as
   * the wrong new total, not just lose a concurrent change.
   */
  async refillStock(
    id: string,
    addedQty: number,
    addedUnitPrice: number,
    purchaseDate: Date,
  ): Promise<{ newQuantity: number; blendedPrice: number }> {
    return runTransaction(db, async (transaction) => {
      const ref = doc(db, ITEMS_COLLECTION, id);
      const snap = await transaction.get(ref);

      if (!snap.exists()) {
        throw new Error("Item not found");
      }

      const data = snap.data();
      const oldQty = data.quantity || 0;
      const oldPrice = data.purchasePrice || 0;
      const newQuantity = oldQty + addedQty;
      const blendedPrice = Math.round(
        (oldQty * oldPrice + addedQty * addedUnitPrice) / (newQuantity || 1),
      );

      transaction.update(ref, {
        quantity: newQuantity,
        purchasePrice: blendedPrice,
        purchaseDate: Timestamp.fromDate(purchaseDate),
        updatedAt: Timestamp.now(),
      });

      return { newQuantity, blendedPrice };
    });
  },

  /**
   * Return previously-issued stock back onto a general-inventory item.
   * Re-reads quantity fresh — see issueStock for why. `markDamaged` only
   * ever moves condition toward "damaged"; it never writes condition back
   * to its prior value, since that value wasn't re-read here and may have
   * changed independently.
   */
  async returnStock(
    id: string,
    returnedQty: number,
    markDamaged: boolean,
  ): Promise<{ newQuantity: number }> {
    return runTransaction(db, async (transaction) => {
      const ref = doc(db, ITEMS_COLLECTION, id);
      const snap = await transaction.get(ref);

      if (!snap.exists()) {
        throw new Error("Item not found");
      }

      const current = snap.data().quantity || 0;
      const newQuantity = current + returnedQty;
      const updates: Record<string, any> = {
        quantity: newQuantity,
        updatedAt: Timestamp.now(),
      };

      if (markDamaged) {
        updates.condition = "damaged";
      }

      transaction.update(ref, updates);

      return { newQuantity };
    });
  },

  /**
   * Delete an item (soft delete by setting isActive to false)
   */
  async deleteItem(id: string): Promise<void> {
    try {
      const docRef = doc(db, ITEMS_COLLECTION, id);
      const now = Timestamp.now();

      await updateDoc(docRef, {
        isActive: false,
        updatedAt: now,
      });

      console.log("Item deleted successfully");
    } catch (error) {
      console.error("Error deleting item:", error);
      throw error;
    }
  },

  /**
   * Get items by category
   */
  async getItemsByCategory(
    clinicId: string,
    category: string,
  ): Promise<Item[]> {
    try {
      const itemsRef = collection(db, ITEMS_COLLECTION);
      const constraints: any[] = [
        where("category", "==", category),
        where("isActive", "==", true),
      ];

      const q = query(itemsRef, ...constraints);
      const querySnapshot = await getDocs(q);
      const items: Item[] = [];

      querySnapshot.forEach((doc) => {
        const data = doc.data();

        items.push({
          ...data,
          id: doc.id,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
          purchaseDate: data.purchaseDate?.toDate(),
        } as Item);
      });

      // Sort in memory by name
      return items.sort((a, b) => a.name.localeCompare(b.name));
    } catch (error) {
      console.error("Error getting items by category:", error);
      throw error;
    }
  },

  /**
   * Search items by name
   */
  async searchItems(
    clinicId: string,
    searchTerm: string,
  ): Promise<Item[]> {
    try {
      const itemsRef = collection(db, ITEMS_COLLECTION);
      const q = query(
        itemsRef,
        where("clinicId", "==", clinicId),
        where("isActive", "==", true),
        orderBy("name"),
      );

      const querySnapshot = await getDocs(q);
      const items: Item[] = [];

      querySnapshot.forEach((doc) => {
        const data = doc.data();
        const item = {
          ...data,
          id: doc.id,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
          purchaseDate: data.purchaseDate?.toDate(),
        } as Item;

        // Client-side filtering by name (case-insensitive)
        if (item.name.toLowerCase().includes(searchTerm.toLowerCase())) {
          items.push(item);
        }
      });

      return items;
    } catch (error) {
      console.error("Error searching items:", error);
      throw error;
    }
  },

  /**
   * Get item categories for a clinic
   */
  async getItemCategories(
    clinicId: string,
  ): Promise<string[]> {
    try {
      const items = await this.getItemsByClinic(clinicId);
      const categories = new Set<string>();

      items.forEach((item) => {
        if (item.category) {
          categories.add(item.category);
        }
      });

      return Array.from(categories).sort();
    } catch (error) {
      console.error("Error getting item categories:", error);
      throw error;
    }
  },

  /**
   * Log an item purchase / refill bill
   */
  async createItemPurchase(
    purchaseData: Omit<ItemPurchase, "id" | "createdAt">,
  ): Promise<string> {
    try {
      const purchasesRef = collection(db, ITEM_PURCHASES_COLLECTION);
      const now = Timestamp.now();

      const data = {
        ...purchaseData,
        purchaseDate: purchaseData.purchaseDate
          ? purchaseData.purchaseDate instanceof Timestamp
            ? purchaseData.purchaseDate
            : Timestamp.fromDate(new Date(purchaseData.purchaseDate))
          : now,
        createdAt: now,
      };

      const docRef = await addDoc(purchasesRef, data);

      return docRef.id;
    } catch (error) {
      console.error("Error creating item purchase log:", error);
      throw error;
    }
  },

  /**
   * Get purchase logs (refill history) by clinic
   */
  async getItemPurchasesByClinic(
    clinicId: string,
  ): Promise<ItemPurchase[]> {
    try {
      const purchasesRef = collection(db, ITEM_PURCHASES_COLLECTION);
      const constraints: any[] = [where("clinicId", "==", clinicId)];

      const q = query(purchasesRef, ...constraints);
      const querySnapshot = await getDocs(q);
      const purchases: ItemPurchase[] = [];

      querySnapshot.forEach((doc) => {
        const data = doc.data();

        purchases.push({
          ...data,
          id: doc.id,
          createdAt: data.createdAt?.toDate(),
          purchaseDate: data.purchaseDate?.toDate(),
        } as ItemPurchase);
      });

      // Sort in memory by createdAt desc to avoid requiring a composite index in Firestore
      return purchases.sort((a, b) => {
        const dateA = a.createdAt ? a.createdAt.getTime() : 0;
        const dateB = b.createdAt ? b.createdAt.getTime() : 0;

        return dateB - dateA;
      });
    } catch (error) {
      console.error("Error getting item purchases:", error);
      throw error;
    }
  },
};
