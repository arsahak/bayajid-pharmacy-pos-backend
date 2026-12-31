const express = require("express");
const router = express.Router();
const { auth, requirePermission } = require("../midleware/auth");
const storeController = require("../controllers/storeController");

// GET /api/stores - Get all active stores
// (open to all signed-in staff: POS, sales, stock and report screens need the store)
router.get("/", auth, storeController.getAllStores);

// GET /api/stores/:id - Get store by ID
router.get("/:id", auth, storeController.getStoreById);

// POST /api/stores - Create new store
router.post("/", auth, requirePermission("canAddStores"), storeController.createStore);

// PUT /api/stores/:id - Update store
router.put("/:id", auth, requirePermission("canEditStores", "canManageStoreSettings"), storeController.updateStore);

// DELETE /api/stores/:id - Soft delete store
router.delete("/:id", auth, requirePermission("canDeleteStores"), storeController.deleteStore);

module.exports = router;
