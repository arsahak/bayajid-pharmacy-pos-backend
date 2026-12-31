const express = require("express");
const router = express.Router();
const { auth, requirePermission } = require("../midleware/auth");
const reportController = require("../controllers/reportController");

// ==================== SALES REPORTS ====================

// GET /api/reports/sales - Sales Overview Report
router.get("/sales", auth, requirePermission("canViewReports", "canViewSalesReports"), reportController.getSalesReport);

// GET /api/reports/sales/by-product - Sales by Product Report
router.get("/sales/by-product", auth, requirePermission("canViewReports", "canViewSalesReports"), reportController.getSalesByProduct);

// ==================== FINANCIAL REPORTS ====================

// GET /api/reports/financial - Financial Overview Report
router.get("/financial", auth, requirePermission("canViewReports"), reportController.getFinancialReport);

// GET /api/reports/financial/profit-loss - Profit & Loss Report
router.get("/financial/profit-loss", auth, requirePermission("canViewReports"), reportController.getProfitLossReport);

// ==================== CUSTOMER REPORTS ====================

// GET /api/reports/customers - Customer Overview Report
router.get("/customers", auth, requirePermission("canViewReports"), reportController.getCustomerReport);

// GET /api/reports/customers/retention - Customer Retention Report
router.get("/customers/retention", auth, requirePermission("canViewReports"), reportController.getCustomerRetentionReport);

// ==================== INVENTORY REPORTS ====================

// GET /api/reports/inventory - Inventory Overview Report
router.get("/inventory", auth, requirePermission("canViewReports"), reportController.getInventoryReport);

// GET /api/reports/inventory/movement - Stock Movement Report
router.get("/inventory/movement", auth, requirePermission("canViewReports"), reportController.getStockMovementReport);

module.exports = router;
