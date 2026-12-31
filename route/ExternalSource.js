const express = require('express');
const router = express.Router();
const externalSourceController = require('../controllers/ExternalSourceController');
const { auth, requirePermission } = require('../midleware/auth'); 

console.log("ExternalSource Route File Loaded");

// All routes protected by auth
router.use(auth);

router.get('/', requirePermission("canViewInventory", "canManageInventory"), externalSourceController.getAllSourcedItems);
router.delete('/:id', requirePermission("canManageInventory"), externalSourceController.deleteSourcedItem);

module.exports = router;
