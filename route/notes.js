const express = require("express");
const router = express.Router();
const { auth, requirePermission } = require("../midleware/auth");
const noteController = require("../controllers/noteController");

// Everyone at the till sees the list and writes notes; taking money off the
// list (paid, delete) needs the right to change sales.
const canSee = requirePermission("canCreateSales", "canViewSales", "canEditSales");
const canWrite = requirePermission("canCreateSales", "canEditSales");
const canSettle = requirePermission("canEditSales");

router.get("/", auth, canSee, noteController.getNotes);
router.post("/", auth, canWrite, noteController.createNote);

router.put("/sale/:id", auth, canWrite, noteController.updateSaleNote);
router.put("/sale/:id/paid", auth, canSettle, noteController.paySale);

router.put("/:id", auth, canWrite, noteController.updateNote);
router.put("/:id/paid", auth, canSettle, noteController.payNote);
router.delete("/:id", auth, canSettle, noteController.deleteNote);

module.exports = router;
