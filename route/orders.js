const express = require("express");
const router = express.Router();
const { auth, requirePermission } = require("../midleware/auth");
const orderController = require("../controllers/orderController");

// POST /api/orders - Create new order
router.post("/", auth, requirePermission("canCreateOrders"), orderController.createOrder);

// GET /api/orders - Get all orders
router.get("/", auth, requirePermission("canViewOrders"), orderController.getAllOrders);

// PUT /api/orders/:id - Update order
router.put("/:id", auth, requirePermission("canEditOrders"), orderController.updateOrder);

module.exports = router;
