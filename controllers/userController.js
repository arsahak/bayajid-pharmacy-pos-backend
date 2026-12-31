const User = require("../model/User");
const RefreshToken = require("../model/RefreshToken");
const userCache = require("../utils/userCache");
const { uploadToImageBB } = require("../utils/imagebb");
const { escapeRegex } = require("../utils/search");

/**
 * Upload profile image to ImageBB
 */
const uploadProfileImage = async (file) => {
  if (!file) return null;

  try {
    const uploadResult = await uploadToImageBB(file.buffer, file.originalname, "users");
    console.log("✅ Image uploaded to ImageBB:", uploadResult.url);
    return uploadResult.url;
  } catch (uploadError) {
    console.error("ImageBB upload error:", uploadError.message);
    throw { status: 500, message: "Failed to upload profile image", error: uploadError.message };
  }
};

const PERMISSION_KEYS = Object.keys(User.schema.paths)
  .filter((path) => path.startsWith("permissions."))
  .map((path) => path.slice("permissions.".length));

/**
 * Permissions of the request (object or JSON text) as real true/false values.
 * Only `true` counts: Mongoose would also turn "true", "yes" or 1 into true, after
 * checkUserChange() let them pass.
 */
const parsePermissions = (permissions) => {
  let given = permissions || {};
  if (typeof given === "string") {
    try {
      given = JSON.parse(given) || {};
    } catch (e) {
      throw { status: 400, message: "Invalid permissions format" };
    }
  }
  return Object.fromEntries(
    PERMISSION_KEYS.filter((key) => given[key] !== undefined).map((key) => [key, given[key] === true])
  );
};

const ROLE_RANK = { cashier: 1, manager: 2, admin: 3, super_admin: 4 };

/**
 * Stop staff from raising their own or someone else's access. Except for
 * super_admin, a user may only:
 * - change users with a lower role than their own (or their own account)
 * - assign roles up to their own
 * - turn on permissions they have themselves
 * Returns an error message, or null when the change is allowed.
 */
const checkUserChange = (actor, { target, role, permissions }) => {
  if (actor.role === "super_admin") return null;

  if (target && !target._id.equals(actor._id) && ROLE_RANK[target.role] >= ROLE_RANK[actor.role]) {
    return "You can only change users with a lower role than yours";
  }
  if (role && ROLE_RANK[role] > ROLE_RANK[actor.role]) {
    return "You cannot assign a role higher than your own";
  }

  const notAllowed = PERMISSION_KEYS.filter(
    (key) =>
      permissions?.[key] === true &&
      !target?.permissions?.[key] &&
      !actor.permissions?.[key]
  );
  if (notAllowed.length > 0) {
    return `You cannot give permissions you do not have: ${notAllowed.join(", ")}`;
  }
  return null;
};

/** Close every session the user has open on any device; the caller saves the user */
const endSessions = async (user) => {
  await user.validate(); // nothing is closed when the new details are refused
  user.sessionsEndedAt = new Date();
  await RefreshToken.updateMany(
    { userId: user._id, isRevoked: false },
    { isRevoked: true, revokedAt: new Date() }
  );
};

/**
 * Get all users with pagination and search
 */
const getAllUsers = async (req, res) => {
  try {
    const {
      page = 1,
      limit = 10,
      search = "",
      role = "",
      sortBy = "createdAt",
      sortOrder = "desc",
    } = req.query;

    // Build search query
    const query = { isActive: true };

    // Non-super-admin users cannot see super admin users
    if (req.user.role !== "super_admin") {
      query.role = { $ne: "super_admin" };
    }

    // Search by name or email
    if (search) {
      query.$or = [
        { name: { $regex: escapeRegex(search), $options: "i" } },
        { email: { $regex: escapeRegex(search), $options: "i" } },
        { phone: { $regex: escapeRegex(search), $options: "i" } },
      ];
    }

    // Filter by role
    if (role) {
      // If query.role is already an object (from super_admin filter), merge it
      if (typeof query.role === "object") {
        query.role = { ...query.role, $eq: role };
      } else {
        query.role = role;
      }
    }

    // Calculate pagination
    const pageNum = parseInt(page);
    const limitNum = parseInt(limit);
    const skip = (pageNum - 1) * limitNum;

    // Build sort object
    const sort = {};
    sort[sortBy] = sortOrder === "asc" ? 1 : -1;

    // Execute query with pagination
    const users = await User.find(query)
      .select("-password")
      .populate("roleId", "name permissions")
      .populate("createdBy", "name email")
      .sort(sort)
      .skip(skip)
      .limit(limitNum);

    // Get total count for pagination
    const total = await User.countDocuments(query);

    res.json({
      users,
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum),
        hasMore: pageNum * limitNum < total,
      },
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * Get current user
 */
const getCurrentUser = async (req, res) => {
  try {
    const user = await User.findById(req.userId)
      .select("-password")
      .populate("roleId", "name permissions");
    res.json(user);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * Get user by ID
 */
const getUserById = async (req, res) => {
  try {
    const user = await User.findById(req.params.id)
      .select("-password")
      .populate("roleId", "name permissions")
      .populate("createdBy", "name email");

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    // Non-super-admin users cannot view super admin users
    if (req.user.role !== "super_admin" && user.role === "super_admin") {
      return res.status(403).json({ message: "Access denied" });
    }

    res.json(user);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * Create user
 */
const createUser = async (req, res) => {
  try {
    // Parse permissions
    let permissions;
    try {
      permissions = parsePermissions(req.body.permissions);
    } catch (permError) {
      return res.status(permError.status || 400).json({ message: permError.message });
    }

    const notAllowed = checkUserChange(req.user, { role: req.body.role, permissions });
    if (notAllowed) {
      return res.status(403).json({ message: notAllowed });
    }

    // Upload image to ImageBB if provided
    let profileImageUrl = null;
    if (req.file) {
      try {
        profileImageUrl = await uploadProfileImage(req.file);
      } catch (imageError) {
        return res.status(imageError.status || 500).json({
          message: imageError.message,
          error: imageError.error,
        });
      }
    }

    const userData = {
      name: req.body.name,
      email: req.body.email,
      password: req.body.password,
      phone: req.body.phone,
      address: req.body.address,
      role: req.body.role,
      permissions,
      profileImage: profileImageUrl,
      createdBy: req.userId,
    };

    // Someone who was deleted before is added again: open the old account with the
    // new details, so their earlier sales stay with them
    let user = new User(userData);
    const removed = user.email && (await User.findOne({ email: user.email, isActive: false }));
    if (removed && !checkUserChange(req.user, { target: removed })) {
      const { name, phone, address, role, permissions: rights } = user.toObject();
      removed.set({ name, phone, address, role, permissions: rights });
      removed.set({
        password: req.body.password,
        profileImage: profileImageUrl,
        createdBy: req.userId,
        isActive: true,
        loginAttempts: 0,
        lockUntil: undefined,
      });
      await endSessions(removed);
      user = removed;
    }
    await user.save();
    userCache.clear();

    const newUser = await User.findById(user._id)
      .select("-password")
      .populate("roleId", "name permissions")
      .populate("createdBy", "name email");

    res.status(201).json(newUser);
  } catch (error) {
    if (error.code === 11000) {
      return res.status(400).json({ message: "Email already exists" });
    }
    res.status(400).json({ message: error.message });
  }
};

/**
 * Update user
 */
const updateUser = async (req, res) => {
  try {
    // Parse permissions
    let permissions;
    if (req.body.permissions) {
      try {
        permissions = parsePermissions(req.body.permissions);
      } catch (permError) {
        return res.status(permError.status || 400).json({ message: permError.message });
      }
    }

    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const notAllowed = checkUserChange(req.user, {
      target: user,
      role: req.body.role,
      permissions,
    });
    if (notAllowed) {
      return res.status(403).json({ message: notAllowed });
    }

    // A super admin could otherwise lock everybody out of the settings and users
    if (req.body.role && req.body.role !== user.role && user._id.equals(req.userId)) {
      return res.status(400).json({ message: "You cannot change your own role" });
    }

    for (const field of ["name", "email", "phone", "address", "role"]) {
      if (req.body[field] !== undefined) user[field] = req.body[field];
    }

    if (permissions) {
      for (const key of PERMISSION_KEYS) {
        if (permissions[key] !== undefined) {
          user.permissions[key] = permissions[key] === true;
        }
      }
    }

    // Only update password if provided. The new password also clears a lock
    // caused by failed logins with the old one.
    if (req.body.password && req.body.password.trim() !== "") {
      user.password = req.body.password;
      user.passwordChangedAt = new Date();
      user.loginAttempts = 0;
      user.lockUntil = undefined;
      await endSessions(user);
    }

    // Upload new profile image to ImageBB if provided
    if (req.file) {
      try {
        user.profileImage = await uploadProfileImage(req.file);
      } catch (imageError) {
        return res.status(imageError.status || 500).json({
          message: imageError.message,
          error: imageError.error,
        });
      }
    }

    // save() (not findByIdAndUpdate) so the model's pre-save hook hashes the password
    await user.save();
    userCache.clear();

    const updatedUser = await User.findById(user._id)
      .select("-password")
      .populate("roleId", "name permissions")
      .populate("createdBy", "name email");

    res.json(updatedUser);
  } catch (error) {
    if (error.code === 11000) {
      return res.status(400).json({ message: "Email already exists" });
    }
    res.status(400).json({ message: error.message });
  }
};

/**
 * Delete user (soft delete)
 */
const deleteUser = async (req, res) => {
  try {
    const target = await User.findById(req.params.id);
    if (!target) {
      return res.status(404).json({ message: "User not found" });
    }

    if (target._id.equals(req.userId)) {
      return res.status(400).json({ message: "You cannot delete your own account" });
    }

    const notAllowed = checkUserChange(req.user, { target });
    if (notAllowed) {
      return res.status(403).json({ message: notAllowed });
    }

    const user = await User.findByIdAndUpdate(
      req.params.id,
      { isActive: false },
      { returnDocument: "after" }
    );
    userCache.clear();

    res.json({ message: "User deleted successfully", user: { id: user._id, name: user.name } });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

module.exports = {
  getAllUsers,
  getCurrentUser,
  getUserById,
  createUser,
  updateUser,
  deleteUser,
};

