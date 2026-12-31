const express = require("express");
const router = express.Router();
const { auth, requirePermission } = require("../midleware/auth");
const dashboardController = require("../controllers/dashboardController");

// GET /api/dashboard/overview - Get dashboard overview data
// Requires authentication + canViewDashboard
router.get("/overview", auth, requirePermission("canViewDashboard"), dashboardController.getDashboardOverview);

// GET /api/dashboard/stats - Get detailed statistics
// Requires authentication + canViewDashboard
router.get("/stats", auth, requirePermission("canViewDashboard"), dashboardController.getDashboardStats);

module.exports = router;
