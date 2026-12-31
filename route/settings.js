const express = require("express");
const router = express.Router();
const { auth, requirePermission } = require("../midleware/auth");
const settingController = require("../controllers/settingController");

// GET /api/settings - Get application settings
router.get("/", auth, requirePermission("canManageSettings", "canManageTaxSettings", "canManagePaymentMethods", "canManageReceiptSettings"), settingController.getSettings);

// GET /api/settings/invoice - Shop details for the invoice (any signed-in user)
router.get("/invoice", auth, settingController.getInvoiceDetails);

// PUT /api/settings - Update application settings
router.put("/", auth, requirePermission("canManageSettings"), settingController.updateSettings);

// PUT /api/settings/general - Update general settings
router.put("/general", auth, requirePermission("canManageSettings"), settingController.updateGeneralSettings);

// PUT /api/settings/tax - Update tax settings
router.put("/tax", auth, requirePermission("canManageSettings", "canManageTaxSettings"), settingController.updateTaxSettings);

// PUT /api/settings/payment - Update payment settings
router.put("/payment", auth, requirePermission("canManageSettings", "canManagePaymentMethods"), settingController.updatePaymentSettings);

// PUT /api/settings/receipt - Update receipt settings
router.put("/receipt", auth, requirePermission("canManageSettings", "canManageReceiptSettings"), settingController.updateReceiptSettings);

// PUT /api/settings/notifications - Update notification settings
router.put("/notifications", auth, requirePermission("canManageSettings"), settingController.updateNotificationSettings);

// PUT /api/settings/inventory - Update inventory settings
router.put("/inventory", auth, requirePermission("canManageSettings"), settingController.updateInventorySettings);

// PUT /api/settings/customer - Update customer settings
router.put("/customer", auth, requirePermission("canManageSettings"), settingController.updateCustomerSettings);

// PUT /api/settings/security - Update security settings
router.put("/security", auth, requirePermission("canManageSettings"), settingController.updateSecuritySettings);

// PUT /api/settings/pos - Update POS settings
router.put("/pos", auth, requirePermission("canManageSettings"), settingController.updatePOSSettings);

// POST /api/settings/reset - Reset to default settings
router.post("/reset", auth, requirePermission("canManageSettings"), settingController.resetSettings);

module.exports = router;

