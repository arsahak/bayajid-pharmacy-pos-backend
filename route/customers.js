const express = require("express");
const router = express.Router();
const { auth, requirePermission } = require("../midleware/auth");
const customerController = require("../controllers/customerController");
const { uploadPrescriptionFiles } = require("../midleware/prescriptionUpload");

// GET /api/customers - Get all customers with search and filter
// (canCreateSales too: the POS screen searches and adds customers while selling)
router.get("/", auth, requirePermission("canViewCustomers", "canCreateSales"), customerController.getAllCustomers);

// GET /api/customers/phone/:phone - Find customer by phone number
router.get("/phone/:phone", auth, requirePermission("canViewCustomers", "canCreateSales"), customerController.getCustomerByPhone);

// GET /api/customers/:id - Get customer by ID
router.get("/:id", auth, requirePermission("canViewCustomers"), customerController.getCustomerById);

// POST /api/customers/prescriptions - Upload prescription images to ImgBB
// (multipart field "files"); returns the hosted file info to save on a customer
router.post("/prescriptions", auth, requirePermission("canAddCustomers", "canEditCustomers"), uploadPrescriptionFiles, customerController.uploadPrescriptions);

// POST /api/customers - Create new customer
router.post("/", auth, requirePermission("canAddCustomers", "canCreateSales"), customerController.createCustomer);

// PUT /api/customers/:id - Update customer
router.put("/:id", auth, requirePermission("canEditCustomers"), customerController.updateCustomer);

// DELETE /api/customers/:id - Soft delete customer
router.delete("/:id", auth, requirePermission("canDeleteCustomers"), customerController.deleteCustomer);

module.exports = router;
