const express = require("express");
const router = express.Router();
const { auth, requirePermission } = require("../midleware/auth");
const supplierController = require("../controllers/supplierController");

// GET /api/suppliers - Get all suppliers with search and filter
router.get("/", auth, requirePermission("canViewSuppliers", "canManageSuppliers"), supplierController.getAllSuppliers);

// GET /api/suppliers/stats - Get supplier statistics
router.get("/stats", auth, requirePermission("canViewSuppliers", "canManageSuppliers"), supplierController.getSupplierStats);

// GET /api/suppliers/:id - Get supplier by ID
router.get("/:id", auth, requirePermission("canViewSuppliers", "canManageSuppliers"), supplierController.getSupplierById);

// POST /api/suppliers - Create new supplier
router.post("/", auth, requirePermission("canAddSuppliers", "canManageSuppliers"), supplierController.createSupplier);

// PUT /api/suppliers/:id - Update supplier
router.put("/:id", auth, requirePermission("canEditSuppliers", "canManageSuppliers"), supplierController.updateSupplier);

// DELETE /api/suppliers/:id - Soft delete supplier
router.delete("/:id", auth, requirePermission("canDeleteSuppliers", "canManageSuppliers"), supplierController.deleteSupplier);

// DELETE /api/suppliers/:id/permanent - Permanently delete supplier
router.delete("/:id/permanent", auth, requirePermission("canManageSuppliers"), supplierController.permanentDeleteSupplier);

// PUT /api/suppliers/:id/restore - Restore deleted supplier
router.put("/:id/restore", auth, requirePermission("canEditSuppliers", "canManageSuppliers"), supplierController.restoreSupplier);

module.exports = router;
