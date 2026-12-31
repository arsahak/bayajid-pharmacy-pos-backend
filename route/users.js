const express = require("express");
const router = express.Router();
const { auth, requirePermission } = require("../midleware/auth");
const upload = require("../midleware/upload");
const userController = require("../controllers/userController");

// GET /api/users - Get all users with pagination and search
router.get("/", auth, requirePermission("canViewUsers"), userController.getAllUsers);

// GET /api/users/me - Get current user
router.get("/me", auth, userController.getCurrentUser);

// GET /api/users/:id - Get user by ID
router.get("/:id", auth, requirePermission("canViewUsers", "canEditUsers"), userController.getUserById);

// POST /api/users - Create user
router.post("/", auth, requirePermission("canAddUsers"), upload.single("profileImage"), userController.createUser);

// PUT /api/users/:id - Update user
router.put("/:id", auth, requirePermission("canEditUsers"), upload.single("profileImage"), userController.updateUser);

// DELETE /api/users/:id - Delete user (soft delete)
router.delete("/:id", auth, requirePermission("canDeleteUsers"), userController.deleteUser);

module.exports = router;
