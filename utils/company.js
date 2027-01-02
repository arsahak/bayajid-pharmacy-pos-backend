/**
 * The company that makes a product. The shop types it in the product's brand
 * field, so the same company can be written in more than one way.
 */
const mongoose = require("mongoose");
const Inventory = require("../model/Inventory");
const Product = require("../model/Product");
const Sale = require("../model/Sale");
const { notDeleted } = require("./stock");

// Other ways the shop writes a company: shown as one company, the products keep their text
const SAME_COMPANY = {
  "S K F": "SK+F",
  SUN: "SUN PHARMA",
  NUVISTA: "NUVISTA PHARMA",
  "BIO PHARMA": "BIOPHARMA",
};

// Companies and products are ranked by what they sold in these days
const SALES_DAYS = 90;
const TOP_SELLERS = 3;

/** "Square " and "SQUARE" are both SQUARE; "" when the product has no company */
const companyName = (product) => {
  const name = (product?.brand?.trim() || product?.manufacturer?.trim() || "").replace(/\s+/g, " ").toUpperCase();
  return SAME_COMPANY[name] || name;
};

/** Filter for the inventory rows at or below their low stock level */
const lowStockFilter = async (storeId) => ({
  ...(await notDeleted()),
  ...(storeId && { storeId }),
  $expr: { $lte: ["$quantity", "$minStock"] },
});

/** Money taken per product id, in the last `days` or ever; refunded sales do not count */
const salesByProduct = async ({ storeId, days, productIds }) => {
  const rows = await Sale.aggregate([
    {
      $match: {
        status: { $ne: "refunded" },
        ...(days && { createdAt: { $gte: new Date(Date.now() - days * 24 * 60 * 60 * 1000) } }),
        ...(productIds && { "items.productId": { $in: productIds } }),
        // aggregate() does not turn the text id into an ObjectId by itself
        ...(storeId && { storeId: new mongoose.Types.ObjectId(String(storeId)) }),
      },
    },
    { $unwind: "$items" },
    { $group: { _id: "$items.productId", total: { $sum: "$items.total" } } },
  ]);
  return new Map(rows.map((row) => [String(row._id), row.total]));
};

/**
 * How many products of each company are low on stock. The company that sold most
 * comes first; without sales the one with most low products; products without a
 * company name are last.
 */
const lowStockByCompany = async (storeId) => {
  const [lowRows, sold] = await Promise.all([
    Inventory.find(await lowStockFilter(storeId)).select("productId quantity").lean(),
    salesByProduct({ storeId, days: SALES_DAYS }),
  ]);

  const products = await Product.find({ _id: { $in: [...lowRows.map((row) => row.productId), ...sold.keys()] } })
    .select("brand manufacturer")
    .lean();
  const companyOf = new Map(products.map((product) => [String(product._id), companyName(product)]));

  // A row whose product is gone from the database is nothing to order
  const rows = lowRows.filter((row) => companyOf.has(String(row.productId)));

  const sales = new Map();
  for (const [id, total] of sold) {
    const company = companyOf.get(id);
    if (company) sales.set(company, (sales.get(company) || 0) + total);
  }

  const companies = new Map();
  for (const row of rows) {
    const company = companyOf.get(String(row.productId));
    const entry = companies.get(company) || { company, low: 0, out: 0 };
    entry.low += 1;
    if (row.quantity <= 0) entry.out += 1;
    companies.set(company, entry);
  }

  const sale = (entry) => sales.get(entry.company) || 0;
  const list = [...companies.values()].sort(
    (a, b) =>
      Number(!a.company) - Number(!b.company) ||
      sale(b) - sale(a) ||
      b.low - a.low ||
      a.company.localeCompare(b.company)
  );

  return {
    items: rows.length,
    out: list.reduce((sum, entry) => sum + entry.out, 0),
    companyCount: list.filter((entry) => entry.company).length,
    // The amounts stay here: not everybody who sees the stock may see the sales
    companies: list.map((entry, i) => ({ ...entry, topSeller: i < TOP_SELLERS && sale(entry) > 0 })),
  };
};

/**
 * The low stock products of one company ("" = products without a company name).
 * What sells most comes first, then what sold longer ago, then the lowest stock.
 */
const lowStockOfCompany = async (company, storeId) => {
  const wanted = companyName({ brand: String(company) });
  const rows = await Inventory.find(await lowStockFilter(storeId))
    .populate("productId", "name sku barcode category price brand manufacturer")
    .populate("storeId", "name");
  const items = rows.filter((row) => row.productId && companyName(row.productId) === wanted);

  const productIds = items.map((item) => item.productId._id);
  const [recent, ever] = await Promise.all([
    salesByProduct({ storeId, productIds, days: SALES_DAYS }),
    salesByProduct({ storeId, productIds }),
  ]);
  const sale = (sales, item) => sales.get(String(item.productId._id)) || 0;

  return items
    .sort((a, b) => sale(recent, b) - sale(recent, a) || sale(ever, b) - sale(ever, a) || a.quantity - b.quantity)
    .map((item, i) => ({ ...item.toJSON(), topSeller: i < TOP_SELLERS && sale(recent, item) > 0 }));
};

module.exports = { lowStockFilter, lowStockByCompany, lowStockOfCompany };
