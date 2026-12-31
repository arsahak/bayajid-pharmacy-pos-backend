const mongoose = require("mongoose");

/**
 * What the bell at the top of the dashboard shows. One entry for all staff;
 * who may see it depends on its type (see controllers/notificationController).
 */
const notificationSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ["order", "low_stock", "out_of_stock"], required: true },
    // What it is about, e.g. "order:<id>". Only one open entry per key.
    key: { type: String, required: true },
    // Open until it is dealt with: order confirmed or cancelled, product restocked
    open: { type: Boolean, default: true },
    refId: { type: mongoose.Schema.Types.ObjectId, required: true }, // the order or product
    title: { type: String, required: true }, // customer or product name
    amount: Number, // order total, or the stock that is left
    readBy: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
  },
  { timestamps: true }
);

notificationSchema.index({ key: 1 }, { unique: true, partialFilterExpression: { open: true } });
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 }); // kept 30 days

module.exports = mongoose.model("Notification", notificationSchema);
