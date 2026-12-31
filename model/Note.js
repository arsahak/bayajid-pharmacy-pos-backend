const mongoose = require("mongoose");

/**
 * A due written down by hand on the Note page, next to the due sales of the POS.
 * The amount is optional: a note can also be only a text.
 */
const noteSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, maxlength: 100, default: "" },
    phone: { type: String, trim: true, maxlength: 30, default: "" },
    amount: { type: Number, min: 0, max: 10000000, default: 0 },
    paid: { type: Number, min: 0, default: 0 }, // how much of the amount came in so far
    note: { type: String, trim: true, maxlength: 1000, default: "" },
    status: { type: String, enum: ["due", "paid"], default: "due", index: true },
    paidAt: Date,
    paidBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model("Note", noteSchema);
