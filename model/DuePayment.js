const mongoose = require("mongoose");

/**
 * Money a customer paid back on the Due List. One payment can cover several
 * dues; `parts` says how much of it went to which due sale or note.
 */
const duePaymentSchema = new mongoose.Schema(
  {
    amount: { type: Number, required: true, min: 0 },
    method: { type: String, enum: ["cash", "card", "mobile_wallet"], default: "cash" },
    parts: [
      {
        _id: false,
        kind: { type: String, enum: ["sale", "note"], required: true },
        entry: { type: mongoose.Schema.Types.ObjectId, required: true },
        amount: { type: Number, required: true },
      },
    ],
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model("DuePayment", duePaymentSchema);
