/**
 * Stock changes. Stock is stored in two places that must agree:
 * - Product.stock: the total, used by the POS and the website
 * - Inventory.quantity: the same stock per store. A row exists only for
 *   products that were adjusted at least once.
 *
 * Every sale, refund, adjustment and web order goes through changeStock() so
 * the two cannot drift apart.
 */
const Inventory = require("../model/Inventory");
const Product = require("../model/Product");

/**
 * Bring the inventory row in line after Product.stock changed by `change`.
 * If the product is kept in one store only, the row is set to Product.stock,
 * which also repairs rows that drifted apart before. If several stores have a
 * row, only the given store's row moves; without a storeId none does.
 * Returns the row that was updated, or null.
 */
const syncInventory = async (product, { storeId, change = 0, allowShort = false, session = null } = {}) => {
  const rows = await Inventory.find({ productId: product._id }).session(session);
  const onlyRow = rows.length === 1 ? rows[0] : null;
  const row = storeId ? rows.find((r) => String(r.storeId) === String(storeId)) : onlyRow;
  if (!row) return null;

  if (row === onlyRow) {
    row.quantity = product.stock;
  } else {
    const quantity = row.quantity + change;
    if (quantity < 0 && !allowShort) {
      throw Object.assign(
        new Error(`Insufficient stock for ${product.name} in this store. Available: ${row.quantity}, Required: ${-change}`),
        { status: 400 }
      );
    }
    row.quantity = Math.max(0, quantity);
  }

  await row.save({ session });
  return row;
};

/**
 * Change a product's stock by `change` (negative = stock going out) and save it.
 * Throws when there is not enough stock, unless allowShort is set: then stock
 * stops at 0 (manual corrections).
 */
const changeStock = async (product, { storeId, change, allowShort = false, session = null }) => {
  const available = product.stock || 0;
  // Also for stock going out: a scanned barcode there would empty the stock
  if (Math.abs(change) > Product.MAX_STOCK || (change > 0 && available + change > Product.MAX_STOCK)) {
    throw Object.assign(new Error(Product.STOCK_TOO_HIGH), { status: 400 });
  }
  if (available + change < 0 && !allowShort) {
    throw Object.assign(
      new Error(`Insufficient stock for ${product.name}. Available: ${available}, Required: ${-change}`),
      { status: 400 }
    );
  }

  product.stock = Math.max(0, available + change);
  await product.save({ session });
  return syncInventory(product, { storeId, change, allowShort, session });
};

/**
 * Filter for inventory lists and totals: leaves out deleted products, whose
 * inventory rows stay in the database.
 */
const notDeleted = async () => ({
  productId: { $nin: await Product.distinct("_id", { isActive: false }) },
});

module.exports = { changeStock, syncInventory, notDeleted };
