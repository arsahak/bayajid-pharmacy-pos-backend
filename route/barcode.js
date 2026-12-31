const express = require("express");
const router = express.Router();
const { auth, requirePermission } = require("../midleware/auth");
const barcodeController = require("../controllers/barcodeController");

// POST /api/barcodes/generate - Generate new unique barcode
router.post("/generate", auth, requirePermission("canGenerateBarcodes", "canManageBarcodes"), barcodeController.generateBarcode);

// POST /api/barcodes/check - Check if barcode is duplicate
router.post("/check", auth, requirePermission("canViewBarcodes", "canGenerateBarcodes", "canManageBarcodes"), barcodeController.checkDuplicate);

// POST /api/barcodes - Create new barcode
router.post("/", auth, requirePermission("canGenerateBarcodes", "canManageBarcodes"), barcodeController.createBarcode);

// GET /api/barcodes - Get all barcodes
router.get("/", auth, requirePermission("canViewBarcodes", "canManageBarcodes"), barcodeController.getAllBarcodes);

// GET /api/barcodes/:id - Get barcode by ID
router.get("/:id", auth, requirePermission("canViewBarcodes", "canManageBarcodes"), barcodeController.getBarcodeById);

// PATCH /api/barcodes/:id - Update barcode (activate/deactivate)
router.patch("/:id", auth, requirePermission("canManageBarcodes"), barcodeController.updateBarcode);

// DELETE /api/barcodes/:id - Delete barcode
router.delete("/:id", auth, requirePermission("canDeleteBarcodes", "canManageBarcodes"), barcodeController.deleteBarcode);

module.exports = router;
