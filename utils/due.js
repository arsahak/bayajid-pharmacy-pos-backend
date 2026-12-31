const Sale = require("../model/Sale");
const Note = require("../model/Note");

const METHODS = ["cash", "card", "mobile_wallet"];

const round = (amount) => Math.round((Number(amount) || 0) * 100) / 100;
const sum = (amounts) => round(amounts.reduce((a, b) => a + b, 0));
const payMethod = (method) => (METHODS.includes(method) ? method : "cash");

/** The real payments of a sale, without the "due, 0" line it starts with */
const realPayments = (sale) =>
  sale.payments.filter((p) => p.method !== "due").map(({ method, amount, reference }) => ({ method, amount, reference }));

/** What is still to be paid of a due sale or a hand-written note */
const saleLeft = (sale) => (sale.status === "due" ? round(sale.dueAmount) : 0);
const noteLeft = (note) => (note.status === "due" ? round(note.amount - (note.paid || 0)) : 0);

/**
 * Turn a due sale into a paid one (the caller saves it). Without this the
 * payment stays "due, 0" and the money is missing from the payment reports.
 */
const settleDue = (sale, method) => {
  const payments = realPayments(sale);
  const rest = round(sale.total - sum(payments.map((p) => p.amount || 0)));
  if (rest > 0) payments.push({ method: payMethod(method), amount: rest });
  sale.status = "completed";
  sale.payments = payments;
  sale.dueAmount = 0;
  sale.duePaidAt = new Date();
};

/** A part of the money of a due sale came in (the caller saves it) */
const receiveSale = (sale, amount, method) => {
  const left = round(saleLeft(sale) - amount);
  if (left <= 0) return settleDue(sale, method);
  sale.payments = [...realPayments(sale), { method: payMethod(method), amount }];
  sale.dueAmount = left;
};

/** The same for a hand-written note */
const receiveNote = (note, amount, userId) => {
  note.paid = round((note.paid || 0) + amount);
  if (noteLeft(note) > 0) return;
  note.status = "paid";
  note.paidAt = new Date();
  note.paidBy = userId;
};

/** Take a payment back that was entered by mistake (the caller saves the sale) */
const returnSale = (sale, amount, method) => {
  const payments = realPayments(sale);
  const at = payments.findIndex((p) => p.method === method && round(p.amount) === round(amount));
  if (at >= 0) payments.splice(at, 1);
  sale.dueAmount = round(saleLeft(sale) + amount);
  sale.payments = payments.length ? payments : [{ method: "due", amount: 0 }];
  sale.status = "due";
  sale.duePaidAt = undefined;
};

const returnNote = (note, amount) => {
  note.paid = Math.max(0, round((note.paid || 0) - amount));
  note.status = "due";
  note.paidAt = undefined;
  note.paidBy = undefined;
};

/** The last 10 digits, so +8801… and 01… are one number; "" for a short one */
const phoneKey = (phone) => {
  const digits = String(phone || "").replace(/\D/g, "").slice(-10);
  return digits.length === 10 ? digits : "";
};

/**
 * What a customer still owes: due sales, and notes with the same mobile number
 */
const getCustomerDue = async (customer) => {
  const key = phoneKey(customer.phone);
  const [sales, notes] = await Promise.all([
    Sale.find({ customerId: customer._id, status: "due" }).select("status dueAmount").lean(),
    key ? Note.find({ status: "due", phone: { $ne: "" } }).select("status phone amount paid").lean() : [],
  ]);
  const own = notes.filter((n) => phoneKey(n.phone) === key);
  return sum([...sales.map(saleLeft), ...own.map(noteLeft)]);
};

module.exports = {
  round,
  sum,
  payMethod,
  saleLeft,
  noteLeft,
  settleDue,
  receiveSale,
  receiveNote,
  returnSale,
  returnNote,
  phoneKey,
  getCustomerDue,
};
