/**
 * Stock changes. Stock is stored in two places that must agree:
 * - Product.stock: the total, used by the POS and the website
 * - Inventory.quantity: the same stock per store. New products get their row
 *   when they are added; older ones when they are adjusted for the first time.
 *
 * Every sale, refund, adjustment and web order goes through changeStock() so
 * the two cannot drift apart.
 */
const Inventory = require("../model/Inventory");
const Product = require("../model/Product");
const Store = require("../model/Store");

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
 * Give a new product its inventory row, so that the inventory pages and the
 * low stock alerts know it. The product itself is saved already: a problem here
 * must not make the user add it again.
 */
const openInventory = async (product) => {
  try {
    const storeId = product.storeId || (await Store.findOne({ isActive: true }).select("_id").lean())?._id;
    if (!storeId || (await Inventory.exists({ productId: product._id }))) return null;
    return await Inventory.create({
      productId: product._id,
      storeId,
      quantity: product.stock,
      minStock: product.minStock,
      maxStock: 1000,
      location: "Main Store",
      lastRestocked: product.stock > 0 ? new Date() : undefined,
    });
  } catch (error) {
    console.error(`No inventory entry for ${product.name}:`, error.message);
    return null;
  }
};

/** The low stock level was changed on the product form: the alerts read it from the inventory row */
const syncMinStock = async (product) => {
  const rows = await Inventory.find({ productId: product._id }).select("_id").lean();
  if (rows.length === 1) await Inventory.updateOne({ _id: rows[0]._id }, { minStock: product.minStock });
};

/**
 * Filter for inventory lists and totals: leaves out deleted products, whose
 * inventory rows stay in the database.
 */
const notDeleted = async () => ({
  productId: { $nin: await Product.distinct("_id", { isActive: false }) },
});

module.exports = { changeStock, syncInventory, openInventory, syncMinStock, notDeleted };
