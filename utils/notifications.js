/**
 * Creates the notifications of the dashboard bell and tells open dashboards
 * about them right away.
 *
 * The Socket.IO signal "notifications:changed" carries no data (sockets are not
 * authenticated); dashboards then load the list through the API, which returns
 * only what the user may see.
 *
 * Nothing here may break a sale or an order: errors are only logged.
 */
const Inventory = require("../model/Inventory");
const Notification = require("../model/Notification");
const posCatalog = require("./posCatalog");
const productEvents = require("./productEvents");

const DEFAULT_LEVEL = 10; // the same default as on the product form

let io = null;
const setIo = (socketServer) => {
  io = socketServer;
};

const signal = () => io?.emit("notifications:changed", { at: Date.now() });

const add = async (entries) => {
  if (!entries.length) return;
  try {
    // Adding what is already open changes nothing, so a product that is low is
    // announced once, also when two servers share the database.
    await Notification.bulkWrite(
      entries.map(({ key, ...entry }) => ({
        updateOne: { filter: { key, open: true }, update: { $setOnInsert: entry }, upsert: true },
      })),
      { ordered: false }
    );
  } catch (error) {
    if (error.code !== 11000) throw error; // the other server was first
  }
  signal();
};

const close = async (keys) => {
  if (!keys.length) return;
  const { modifiedCount } = await Notification.updateMany(
    { key: { $in: keys }, open: true },
    { $set: { open: false } }
  );
  if (modifiedCount) signal();
};

const safely = (name, work) => (...args) =>
  work(...args).catch((error) => console.error(`Notification (${name}) failed:`, error.message));

const orderPlaced = safely("order", (order) =>
  add([{ type: "order", key: `order:${order._id}`, refId: order._id, title: order.customerName, amount: order.total }])
);

const orderHandled = safely("order", (orderId) => close([`order:${orderId}`]));

/** Below this stock a product is low: set per store in Inventory, else on the product */
const getLevels = async (products) => {
  const rows = await Inventory.find({ productId: { $in: products.map((p) => p._id) } })
    .select("productId minStock")
    .lean();
  const levels = new Map();
  for (const product of products) {
    const own = rows.filter((row) => String(row.productId) === String(product._id));
    const level = own.length === 1 ? own[0].minStock : undefined;
    levels.set(product, level ?? product.reorderLevel ?? DEFAULT_LEVEL);
  }
  return levels;
};

/** changes: [{ before, after }] - saved products; after is null when deleted */
const stockChanged = safely("stock", async (changes) => {
  const levels = await getLevels(changes.map(({ after }) => after).filter(Boolean));
  const opened = [];
  const closed = [];

  for (const { before, after } of changes) {
    const low = `low:${before._id}`;
    const out = `out:${before._id}`;
    if (!after) {
      closed.push(low, out);
      continue;
    }
    const was = before.stock || 0;
    const now = after.stock || 0;
    const level = levels.get(after);
    const entry = { refId: after._id, title: after.name, amount: now };

    if (now > 0) closed.push(out);
    if (now > level || now === 0) closed.push(low);
    // Only the moment it crosses the line, not every sale below it
    if (was > 0 && now === 0) opened.push({ ...entry, type: "out_of_stock", key: out });
    else if (was > level && now <= level) opened.push({ ...entry, type: "low_stock", key: low });
  }

  await close(closed);
  await add(opened);
});

// Products are compared after they are saved, whoever changed them: a sale, a
// website order, an adjustment, an edit or an import. The second look finds
// changes of a transaction that was not finished yet at the first one.
let soon = null;
let later = null;
const recheck = () =>
  posCatalog.recheck().catch((error) => console.error("Notification stock check failed:", error.message));

const start = (socketServer) => {
  setIo(socketServer);
  posCatalog.onStockChange(stockChanged);
  productEvents.onChange(() => {
    soon ??= setTimeout(() => {
      soon = null;
      recheck();
    }, 700);
    clearTimeout(later);
    later = setTimeout(recheck, 5000);
  });
  // Also what another server on the same database changed
  setInterval(recheck, 60 * 1000).unref();
};

module.exports = { start, orderPlaced, orderHandled };
