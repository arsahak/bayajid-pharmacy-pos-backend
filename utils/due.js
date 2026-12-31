const Sale = require("../model/Sale");
const Note = require("../model/Note");

const METHODS = ["cash", "card", "mobile_wallet"];

/**
 * Turn a due sale into a paid one (the caller saves it). Without this the
 * payment stays "due, 0" and the money is missing from the payment reports.
 */
const settleDue = (sale, method) => {
  sale.status = "completed";
  sale.payments = [{ method: METHODS.includes(method) ? method : "cash", amount: sale.total }];
  sale.dueAmount = 0;
  sale.duePaidAt = new Date();
};

/**
 * What a customer still owes: due sales, and notes with the same mobile number
 */
const getCustomerDue = async (customer) => {
  const digits = String(customer.phone || "").replace(/\D/g, "").slice(-10);
  const [sales, notes] = await Promise.all([
    Sale.find({ customerId: customer._id, status: "due" }).select("dueAmount").lean(),
    digits.length === 10 ? Note.find({ status: "due", phone: { $ne: "" } }).select("phone amount").lean() : [],
  ]);
  const own = notes.filter((n) => n.phone.replace(/\D/g, "").endsWith(digits));
  const total = [...sales.map((s) => s.dueAmount || 0), ...own.map((n) => n.amount)].reduce((a, b) => a + b, 0);
  return Math.round(total * 100) / 100;
};

module.exports = { settleDue, getCustomerDue };
