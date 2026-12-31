const express = require("express");
const router = express.Router();
const { auth, requirePermission } = require("../midleware/auth");
const noteController = require("../controllers/noteController");

// Everyone at the till sees the list and writes notes; taking money off the
// list (payments, delete) needs the right to change sales.
const canSee = requirePermission("canCreateSales", "canViewSales", "canEditSales");
const canWrite = requirePermission("canCreateSales", "canEditSales");
const canSettle = requirePermission("canEditSales");

router.get("/people", auth, canSee, noteController.getPeople);
router.post("/", auth, canWrite, noteController.createNote);

router.post("/payments", auth, canSettle, noteController.payDue);
router.delete("/payments/:id", auth, canSettle, noteController.deletePayment);

router.put("/sale/:id", auth, canWrite, noteController.updateSaleNote);

router.put("/:id", auth, canWrite, noteController.updateNote);
router.delete("/:id", auth, canSettle, noteController.deleteNote);

module.exports = router;
