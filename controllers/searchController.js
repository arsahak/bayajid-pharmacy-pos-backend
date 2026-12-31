const Customer = require("../model/Customer");
const Sale = require("../model/Sale");
const WebOrder = require("../model/WebOrder");
const { getCatalog } = require("../utils/posCatalog");
const { escapeRegex } = require("../utils/search");

const PRODUCTS = 6;
const OTHERS = 4;

const can = (user, permission) =>
  user.role === "super_admin" || user.permissions?.[permission] === true;

const lower = (value) => String(value || "").toLowerCase();

/** Lower is better, null = no match. Every typed word must be found somewhere. */
const productRank = (product, text, words) => {
  const name = lower(product.name);
  const codes = [lower(product.barcode), lower(product.sku)];
  if (codes.includes(text)) return 0;

  const all = [name, lower(product.genericName), lower(product.strength), lower(product.manufacturer), ...codes].join(" ");
  if (!words.every((word) => all.includes(word))) return null;

  if (name.startsWith(text)) return 1;
  if (name.includes(" " + text)) return 2;
  if (name.includes(text)) return 3;
  return 4;
};

const searchProducts = async (text) => {
  const words = text.split(/\s+/);
  const { products } = await getCatalog(); // the POS list in memory, no database query
  return products
    .map((product) => ({ product, rank: productRank(product, text, words) }))
    .filter(({ rank }) => rank !== null)
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        Number(b.product.stock > 0) - Number(a.product.stock > 0) ||
        lower(a.product.name).localeCompare(lower(b.product.name))
    )
    .slice(0, PRODUCTS)
    .map(({ product: p }) => ({
      id: p._id,
      name: p.name,
      genericName: p.genericName || "",
      strength: p.strength || "",
      price: p.price,
      stock: p.stock || 0,
    }));
};

/**
 * GET /api/search?q= - The search box at the top of the dashboard.
 * Each group is searched only when the user may open what it finds.
 */
const search = async (req, res) => {
  try {
    const text = lower(req.query.q)
      .replace(/[০-৯]/g, (digit) => digit.charCodeAt(0) - 0x09e6) // Bangla digits
      .trim()
      .slice(0, 100);
    if (text.length < 2) {
      return res.json({ products: [], customers: [], sales: [], orders: [] });
    }

    const has = { $regex: escapeRegex(text), $options: "i" };
    // "+880 1711-..." and "01711..." are the same number
    const digits = /^[\d\s+()-]+$/.test(text) ? text.replace(/\D/g, "").slice(-10) : "";
    const byPhone = (field) => (digits.length >= 3 ? [{ [field]: { $regex: digits } }] : []);
    const none = Promise.resolve([]);

    const [products, customers, sales, orders] = await Promise.all([
      can(req.user, "canViewProducts") ? searchProducts(text) : none,
      can(req.user, "canViewCustomers")
        ? Customer.find({ isActive: true, $or: [{ name: has }, ...byPhone("phone")] })
            .select("name phone")
            .sort({ createdAt: -1 })
            .limit(OTHERS)
            .lean()
        : none,
      can(req.user, "canViewSales") && text.length >= 3
        ? Sale.find({ saleNo: has })
            .select("saleNo total status createdAt")
            .sort({ createdAt: -1 })
            .limit(OTHERS)
            .lean()
        : none,
      can(req.user, "canViewOrders") && text.length >= 3
        ? WebOrder.find({ $or: [{ orderNo: has }, { customerName: has }, ...byPhone("customerPhone")] })
            .select("orderNo customerName total status")
            .sort({ createdAt: -1 })
            .limit(OTHERS)
            .lean()
        : none,
    ]);

    res.json({
      products,
      customers: customers.map((c) => ({ id: c._id, name: c.name, phone: c.phone || "" })),
      sales: sales.map((s) => ({ id: s._id, saleNo: s.saleNo, total: s.total, status: s.status, createdAt: s.createdAt })),
      orders: orders.map((o) => ({ id: o._id, orderNo: o.orderNo, name: o.customerName, total: o.total, status: o.status })),
    });
  } catch (error) {
    console.error("Search error:", error);
    res.status(500).json({ message: "Search failed" });
  }
};

module.exports = { search };
