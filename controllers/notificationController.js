const Inventory = require("../model/Inventory");
const Notification = require("../model/Notification");
const WebOrder = require("../model/WebOrder");
const { notDeleted } = require("../utils/stock");

const LIST = 30; // the newest ones, read or not (the bell uses the same number)
const UNREAD_LIST = 100; // unread ones shown, also when they are older
const NEEDS = {
  order: "canViewOrders",
  low_stock: "canViewInventory",
  out_of_stock: "canViewInventory",
};

const can = (user, permission) =>
  user.role === "super_admin" || user.permissions?.[permission] === true;

const typesFor = (user) => Object.keys(NEEDS).filter((type) => can(user, NEEDS[type]));

// Same rule as the Low Stock page. Every open dashboard asks for this number,
// so it is counted at most once in 30 seconds.
let lowStock = { at: 0, count: null };
const countLowStock = () => {
  if (Date.now() - lowStock.at > 30 * 1000) {
    const count = notDeleted()
      .then((filter) => Inventory.countDocuments({ ...filter, $expr: { $lte: ["$quantity", "$minStock"] } }))
      .catch((error) => {
        lowStock.at = 0; // ask again next time
        throw error;
      });
    lowStock = { at: Date.now(), count };
  }
  return lowStock.count;
};

/**
 * GET /api/notifications - The bell: newest entries, how many are unread, and
 * how many orders wait / products are low right now (null = may not see it)
 */
const getNotifications = async (req, res) => {
  try {
    const types = typesFor(req.user);
    const isUnread = { type: { $in: types }, open: true, readBy: { $ne: req.user._id } };
    const [newest, unreadItems, unread, pendingOrders, lowStockCount] = await Promise.all([
      Notification.find({ type: { $in: types } }).sort({ createdAt: -1 }).limit(LIST).lean(),
      Notification.find(isUnread).sort({ createdAt: -1 }).limit(UNREAD_LIST).lean(),
      Notification.countDocuments(isUnread),
      types.includes("order") ? WebOrder.countDocuments({ status: "pending" }) : null,
      types.includes("low_stock") ? countLowStock() : null,
    ]);

    const listed = new Set(newest.map((n) => String(n._id)));
    const items = [...newest, ...unreadItems.filter((n) => !listed.has(String(n._id)))].sort(
      (a, b) => b.createdAt - a.createdAt
    );

    res.set("Cache-Control", "no-store");
    res.json({
      items: items.map((n) => ({
        id: n._id,
        type: n.type,
        refId: n.refId,
        title: n.title,
        amount: n.amount || 0,
        open: n.open,
        read: !n.open || (n.readBy || []).some((id) => String(id) === String(req.user._id)),
        createdAt: n.createdAt,
      })),
      unread,
      pendingOrders,
      lowStock: lowStockCount,
    });
  } catch (error) {
    console.error("Error loading notifications:", error);
    res.status(500).json({ message: "Could not load notifications" });
  }
};

/**
 * PUT /api/notifications/read - Mark one ({ id }) or all as read, for this user
 * only; { id, read: false } makes that one unread again
 */
const markRead = async (req, res) => {
  try {
    if (req.body.read === false) {
      if (!req.body.id) return res.status(400).json({ message: "Which notification?" });
      await Notification.updateOne(
        { _id: String(req.body.id), type: { $in: typesFor(req.user) } },
        { $pull: { readBy: req.user._id } }
      );
      return res.json({ message: "Marked as unread" });
    }

    const filter = { type: { $in: typesFor(req.user) }, readBy: { $ne: req.user._id } };
    if (req.body.id !== undefined) filter._id = String(req.body.id);
    await Notification.updateMany(filter, { $addToSet: { readBy: req.user._id } });
    res.json({ message: "Marked as read" });
  } catch (error) {
    res.status(error.name === "CastError" ? 400 : 500).json({ message: error.message });
  }
};

module.exports = { getNotifications, markRead };
