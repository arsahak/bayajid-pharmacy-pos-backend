const mongoose = require("mongoose");
const Note = require("../model/Note");
const Sale = require("../model/Sale");
const DuePayment = require("../model/DuePayment");
const {
  round,
  sum,
  payMethod,
  saleLeft,
  noteLeft,
  receiveSale,
  receiveNote,
  returnSale,
  returnNote,
  phoneKey,
} = require("../utils/due");

const PAID_LIMIT = 500; // customers sent for the "paid" list, last paid first

const fail = (res, error) => {
  const invalid = error.name === "ValidationError" || error.name === "CastError";
  const status = error.status || (invalid ? 400 : 500);
  if (status === 500) console.error("Note error:", error);
  res.status(status).json({ message: error.message });
};

const refuse = (status, message) => Object.assign(new Error(message), { status });

const saleRow = (sale) => ({
  type: "sale",
  id: String(sale._id),
  saleNo: sale.saleNo,
  name: sale.customerId?.name || "",
  phone: sale.customerId?.phone || "",
  amount: round(sale.total),
  paid: round(sale.total - saleLeft(sale)),
  open: sale.status === "due",
  note: sale.notes || "",
  by: sale.cashierId?.name || "",
  createdAt: sale.createdAt,
  paidAt: sale.duePaidAt || null,
});

const noteRow = (note) => ({
  type: "note",
  id: String(note._id),
  name: note.name,
  phone: note.phone,
  amount: round(note.amount),
  paid: round(note.amount - noteLeft(note)),
  open: note.status === "due",
  note: note.note,
  by: note.createdBy?.name || "",
  createdAt: note.createdAt,
  paidAt: note.paidAt || null,
  paidBy: note.paidBy?.name || "",
});

/**
 * Dues of one mobile number belong to one customer (a number is one customer
 * in the whole shop); without a number the name decides, and a due with
 * neither stands alone.
 */
const personKey = (row) => {
  const name = row.name.trim().toLowerCase().replace(/\s+/g, " ");
  return phoneKey(row.phone) || (name || row.phone ? `${name}|${row.phone}` : row.id);
};

const newest = (dates) => dates.reduce((a, b) => (b && (!a || b > a) ? b : a), null);

/**
 * GET /api/notes/people?status=due|paid - The Due List, one line per customer,
 * each with every due taken and every payment made
 */
const getPeople = async (req, res) => {
  try {
    const paid = req.query.status === "paid";

    const [sales, notes, payments] = await Promise.all([
      Sale.find({ $or: [{ status: "due" }, { status: "completed", duePaidAt: { $gt: new Date(0) } }] })
        .select("saleNo customerId cashierId total dueAmount status notes createdAt duePaidAt")
        .populate("customerId", "name phone")
        .populate("cashierId", "name")
        .lean(),
      Note.find().populate("createdBy", "name").populate("paidBy", "name").lean(),
      DuePayment.find().populate("createdBy", "name").lean(),
    ]);

    const people = new Map();
    const personOf = new Map(); // due id -> its customer
    for (const row of [...sales.map(saleRow), ...notes.map(noteRow)].sort((a, b) => a.createdAt - b.createdAt)) {
      const key = personKey(row);
      if (!people.has(key)) people.set(key, { key, name: "", phone: "", entries: [], payments: [] });
      const person = people.get(key);
      person.name = row.name || person.name; // the latest spelling
      person.phone = row.phone || person.phone;
      person.entries.push(row);
      personOf.set(row.id, person);
    }

    // A payment shows what it paid of dues still on the list; a refunded sale is not
    const recorded = new Map(); // due id -> money with a payment record
    for (const payment of payments) {
      const share = new Map();
      for (const part of payment.parts) {
        const id = String(part.entry);
        const person = personOf.get(id);
        if (!person || !part.amount) continue;
        share.set(person, (share.get(person) || 0) + part.amount);
        recorded.set(id, (recorded.get(id) || 0) + part.amount);
      }
      for (const [person, amount] of share) {
        person.payments.push({
          id: String(payment._id),
          amount: round(amount),
          method: payment.method,
          by: payment.createdBy?.name || "",
          at: payment.createdAt,
        });
      }
    }

    const list = [];
    for (const person of people.values()) {
      // Paid without a payment record: on the Sales page, or before records existed
      for (const row of person.entries) {
        const amount = round(row.paid - (recorded.get(row.id) || 0));
        if (amount <= 0) continue;
        person.payments.push({ id: null, amount, method: "", by: row.paidBy || "", at: row.paidAt || row.createdAt });
      }
      person.payments.sort((a, b) => a.at - b.at);
      person.taken = sum(person.entries.map((row) => row.amount));
      person.paid = sum(person.entries.map((row) => row.paid));
      person.due = round(person.taken - person.paid);
      person.lastDueAt = newest(person.entries.map((row) => row.createdAt));
      person.lastPaidAt = newest([...person.payments.map((p) => p.at), ...person.entries.map((row) => row.paidAt)]);
      if (person.entries.some((row) => row.open) !== paid) list.push(person);
    }
    list.sort((a, b) => (paid ? b.lastPaidAt - a.lastPaidAt : b.lastDueAt - a.lastDueAt));

    const amountOf = (type) =>
      sum(
        list
          .flatMap((person) => person.entries)
          .filter((row) => row.type === type)
          .map((row) => (paid ? row.paid : row.amount - row.paid))
      );
    const fromSales = amountOf("sale");
    const byHand = amountOf("note");

    res.json({
      people: paid ? list.slice(0, PAID_LIMIT) : list,
      count: list.length,
      fromSales,
      byHand,
      total: round(fromSales + byHand),
    });
  } catch (error) {
    fail(res, error);
  }
};

/** The fields a user may write; anything else in the request is ignored */
const readFields = (body) => {
  const fields = {};
  for (const key of ["name", "phone", "note"]) {
    if (body[key] !== undefined) fields[key] = String(body[key] ?? "").trim();
  }
  if (body.amount !== undefined) {
    const amount = body.amount === "" || body.amount === null ? 0 : Number(body.amount);
    fields.amount = Number.isFinite(amount) ? Math.round(amount * 100) / 100 : body.amount;
  }
  return fields;
};

const EMPTY = "Write a name or a note";

/**
 * POST /api/notes - Add one note
 */
const createNote = async (req, res) => {
  try {
    const fields = readFields(req.body);
    if (!fields.name && !fields.note) return res.status(400).json({ message: EMPTY });

    const note = await Note.create({ ...fields, createdBy: req.userId });
    res.status(201).json(noteRow(note));
  } catch (error) {
    fail(res, error);
  }
};

/**
 * PUT /api/notes/:id - Edit a note that is still due
 */
const updateNote = async (req, res) => {
  try {
    const note = await Note.findOne({ _id: req.params.id, status: "due" });
    if (!note) return res.status(404).json({ message: "Note not found or already paid" });

    note.set(readFields(req.body));
    if (!note.name && !note.note) return res.status(400).json({ message: EMPTY });
    if (note.paid && note.amount < note.paid) {
      return res.status(400).json({ message: `৳${note.paid} of this due is already paid, the amount cannot be less` });
    }
    if (note.paid) receiveNote(note, 0, req.userId); // the new amount can be just what was paid

    await note.save();
    res.json(noteRow(note));
  } catch (error) {
    fail(res, error);
  }
};

/**
 * PUT /api/notes/sale/:id - Write a note on a due sale, e.g. who took it
 */
const updateSaleNote = async (req, res) => {
  try {
    const sale = await Sale.findOneAndUpdate(
      { _id: req.params.id, status: "due" },
      { notes: String(req.body.note ?? "").trim().slice(0, 1000) },
      { returnDocument: "after" }
    );
    if (!sale) return res.status(404).json({ message: "Sale not found or already paid" });
    res.json({ message: "Note saved" });
  } catch (error) {
    fail(res, error);
  }
};

/**
 * POST /api/notes/payments - A customer pays all or a part of what they owe.
 * `entries` are the open dues of that customer; the oldest are paid first.
 * `due` is the total the user saw: if it changed meanwhile (paid at another
 * till, a second click), nothing is taken.
 */
const payDue = async (req, res) => {
  const session = await mongoose.startSession();
  try {
    const amount = round(req.body.amount);
    const method = payMethod(req.body.method);
    const entries = Array.isArray(req.body.entries) ? req.body.entries : [];
    const idsOf = (type) => entries.filter((e) => e?.type === type).map((e) => String(e.id));

    let left = 0;
    await session.withTransaction(async () => {
      const sales = await Sale.find({ _id: { $in: idsOf("sale") }, status: "due" }).session(session);
      const notes = await Note.find({ _id: { $in: idsOf("note") }, status: "due" }).session(session);
      const open = [
        ...sales.map((doc) => ({ kind: "sale", doc, left: saleLeft(doc) })),
        ...notes.map((doc) => ({ kind: "note", doc, left: noteLeft(doc) })),
      ].sort((a, b) => a.doc.createdAt - b.doc.createdAt);

      const due = sum(open.map((entry) => entry.left));
      if (!open.length || due !== round(req.body.due)) {
        throw refuse(409, "This due has changed meanwhile. Check the list and try again.");
      }
      // 0 is only for notes without an amount
      if (amount > due || amount < 0 || (amount === 0 && due > 0)) {
        throw refuse(400, `Write an amount from ৳0.01 to ৳${due}`);
      }

      const parts = [];
      let rest = amount;
      for (const { kind, doc, left: owed } of open) {
        const take = Math.min(rest, owed);
        if (take === 0 && amount < due) continue;
        if (kind === "sale") receiveSale(doc, take, method);
        else receiveNote(doc, take, req.userId);
        await doc.save({ session });
        parts.push({ kind, entry: doc._id, amount: take });
        rest = round(rest - take);
      }
      if (amount > 0) await DuePayment.create([{ amount, method, parts, createdBy: req.userId }], { session });
      left = round(due - amount);
    });

    res.status(201).json({ message: "Payment saved", left });
  } catch (error) {
    fail(res, error);
  } finally {
    session.endSession();
  }
};

/**
 * DELETE /api/notes/payments/:id - A payment entered by mistake: the money is due again
 */
const deletePayment = async (req, res) => {
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const payment = await DuePayment.findById(req.params.id).session(session);
      if (!payment) throw refuse(404, "Payment not found");

      for (const { kind, entry, amount } of payment.parts) {
        const doc = await (kind === "sale" ? Sale : Note).findById(entry).session(session);
        if (!doc) continue;
        if (kind === "note") returnNote(doc, amount);
        else if (["due", "completed"].includes(doc.status)) returnSale(doc, amount, payment.method);
        else continue; // a refunded sale stays refunded
        await doc.save({ session });
      }
      await payment.deleteOne({ session });
    });
    res.json({ message: "Payment deleted" });
  } catch (error) {
    fail(res, error);
  } finally {
    session.endSession();
  }
};

/**
 * DELETE /api/notes/:id - Delete a hand-written note (due sales are not deleted here)
 */
const deleteNote = async (req, res) => {
  try {
    // Money that came in stays on the list until its payment is deleted
    const note = await Note.findOneAndDelete({ _id: req.params.id, paid: { $not: { $gt: 0 } } });
    if (!note) return res.status(404).json({ message: "Note not found, or a payment was already taken for it" });
    res.json({ message: "Note deleted" });
  } catch (error) {
    fail(res, error);
  }
};

module.exports = { getPeople, createNote, updateNote, updateSaleNote, payDue, deletePayment, deleteNote };
