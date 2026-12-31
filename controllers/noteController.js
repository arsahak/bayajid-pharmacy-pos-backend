const Note = require("../model/Note");
const Sale = require("../model/Sale");
const { settleDue } = require("../utils/due");

const PAID_LIMIT = 2000; // newest paid entries sent; the page shows them 10 at a time

const fail = (res, error) => {
  const invalid = error.name === "ValidationError" || error.name === "CastError";
  if (!invalid) console.error("Note error:", error);
  res.status(invalid ? 400 : 500).json({ message: error.message });
};

const saleRow = (sale) => ({
  type: "sale",
  id: sale._id,
  saleNo: sale.saleNo,
  name: sale.customerId?.name || "",
  phone: sale.customerId?.phone || "",
  amount: sale.duePaidAt ? sale.total : sale.dueAmount || 0,
  note: sale.notes || "",
  by: sale.cashierId?.name || "",
  createdAt: sale.createdAt,
  paidAt: sale.duePaidAt || null,
});

const noteRow = (note) => ({
  type: "note",
  id: note._id,
  name: note.name,
  phone: note.phone,
  amount: note.amount,
  note: note.note,
  by: note.createdBy?.name || "",
  createdAt: note.createdAt,
  paidAt: note.paidAt || null,
});

/**
 * GET /api/notes?status=due|paid - Due sales and hand-written notes in one list
 */
const getNotes = async (req, res) => {
  try {
    const paid = req.query.status === "paid";

    let sales = Sale.find(paid ? { status: "completed", duePaidAt: { $ne: null } } : { status: "due" })
      .select("saleNo customerId cashierId total dueAmount notes createdAt duePaidAt")
      .populate("customerId", "name phone")
      .populate("cashierId", "name")
      .lean();
    let notes = Note.find({ status: paid ? "paid" : "due" })
      .populate("createdBy", "name")
      .lean();
    if (paid) {
      sales = sales.sort({ duePaidAt: -1 }).limit(PAID_LIMIT);
      notes = notes.sort({ paidAt: -1 }).limit(PAID_LIMIT);
    }

    const [saleDocs, noteDocs] = await Promise.all([sales, notes]);
    const key = paid ? "paidAt" : "createdAt";
    const items = [...saleDocs.map(saleRow), ...noteDocs.map(noteRow)].sort(
      (a, b) => new Date(b[key]) - new Date(a[key])
    );

    res.json({
      items,
      total: Math.round(items.reduce((sum, item) => sum + item.amount, 0) * 100) / 100,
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
 * PUT /api/notes/:id/paid - The money of a hand-written note came in
 */
const payNote = async (req, res) => {
  try {
    const note = await Note.findOneAndUpdate(
      { _id: req.params.id, status: "due" },
      { status: "paid", paidAt: new Date(), paidBy: req.userId },
      { returnDocument: "after" }
    );
    if (!note) return res.status(404).json({ message: "Note not found or already paid" });
    res.json(noteRow(note));
  } catch (error) {
    fail(res, error);
  }
};

/**
 * PUT /api/notes/sale/:id/paid - The money of a due sale came in
 */
const paySale = async (req, res) => {
  try {
    const sale = await Sale.findOne({ _id: req.params.id, status: "due" });
    if (!sale) return res.status(404).json({ message: "Sale not found or already paid" });

    settleDue(sale, req.body.method);
    await sale.save();
    res.json({ message: "Due paid", saleNo: sale.saleNo });
  } catch (error) {
    fail(res, error);
  }
};

/**
 * DELETE /api/notes/:id - Delete a hand-written note (due sales are not deleted here)
 */
const deleteNote = async (req, res) => {
  try {
    const note = await Note.findByIdAndDelete(req.params.id);
    if (!note) return res.status(404).json({ message: "Note not found" });
    res.json({ message: "Note deleted" });
  } catch (error) {
    fail(res, error);
  }
};

module.exports = { getNotes, createNote, updateNote, updateSaleNote, payNote, paySale, deleteNote };
