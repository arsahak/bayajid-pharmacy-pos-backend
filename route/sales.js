const express = require("express");
const router = express.Router();
const { auth, requirePermission } = require("../midleware/auth");
const saleController = require("../controllers/saleController");

// GET /api/sales/stats/summary - Get sales statistics
router.get("/stats/summary", auth, requirePermission("canViewSales"), saleController.getSalesStats);

// POST /api/sales - Create sale
router.post("/", auth, requirePermission("canCreateSales"), saleController.createSale);

// GET /api/sales - Get all sales
router.get("/", auth, requirePermission("canViewSales"), saleController.getAllSales);

// GET /api/sales/:id - Get sale by ID
router.get("/:id", auth, requirePermission("canViewSales"), saleController.getSaleById);

// PUT /api/sales/:id - Update sale
router.put("/:id", auth, requirePermission("canEditSales"), saleController.updateSale);

// DELETE /api/sales/:id - Delete sale (soft delete)
router.delete("/:id", auth, requirePermission("canDeleteSales"), saleController.deleteSale);

module.exports = router;
