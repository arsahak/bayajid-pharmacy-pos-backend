const express = require("express");
const router = express.Router();
const { auth, requirePermission } = require("../midleware/auth");
const inventoryController = require("../controllers/inventoryController");

// GET /api/inventory/stats/summary - Get inventory statistics
router.get("/stats/summary", auth, requirePermission("canViewInventory", "canManageInventory", "canAdjustStock"), inventoryController.getInventoryStats);

// GET /api/inventory/alerts/low-stock - Get low stock items
router.get("/alerts/low-stock", auth, requirePermission("canViewInventory", "canManageInventory", "canAdjustStock"), inventoryController.getLowStockItems);

// GET /api/inventory/alerts/low-stock/companies - Low stock items counted per company
router.get("/alerts/low-stock/companies", auth, requirePermission("canViewInventory", "canManageInventory", "canAdjustStock"), inventoryController.getLowStockCompanies);

// GET /api/inventory - Get all inventory
router.get("/", auth, requirePermission("canViewInventory", "canManageInventory", "canAdjustStock"), inventoryController.getAllInventory);

// POST /api/inventory/adjust - Adjust inventory
router.post("/adjust", auth, requirePermission("canAdjustStock", "canManageInventory"), inventoryController.adjustInventory);

// POST /api/inventory/adjust/batch - Batch adjust inventory
router.post("/adjust/batch", auth, requirePermission("canAdjustStock", "canManageInventory"), inventoryController.batchAdjustInventory);

// POST /api/inventory/transfer - Transfer inventory between stores
router.post("/transfer", auth, requirePermission("canAdjustStock", "canManageInventory"), inventoryController.transferInventory);

// GET /api/inventory/:storeId - Get inventory by store (legacy support)
router.get("/:storeId", auth, requirePermission("canViewInventory", "canManageInventory", "canAdjustStock"), inventoryController.getInventoryByStore);

// PUT /api/inventory/:id - Update inventory
router.put("/:id", auth, requirePermission("canManageInventory"), inventoryController.updateInventory);

// DELETE /api/inventory/:id - Delete inventory entry
router.delete("/:id", auth, requirePermission("canManageInventory"), inventoryController.deleteInventory);

module.exports = router;
