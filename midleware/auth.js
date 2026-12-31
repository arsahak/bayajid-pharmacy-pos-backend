const jwt = require('jsonwebtoken');
const User = require('../model/User');
const Role = require('../model/Role');
const userCache = require('../utils/userCache');

const auth = async (req, res, next) => {
  try {
    const token = req.header('Authorization')?.replace('Bearer ', '') || 
                  req.cookies?.accessToken;
    
    if (!token) {
      return res.status(401).json({ message: 'Authentication required' });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    
    let user = userCache.get(decoded.userId);
    if (!user) {
      user = await User.findById(decoded.userId)
        .select('-password')
        .populate('roleId', 'permissions');
      if (user) userCache.set(decoded.userId, user);
    }
    
    if (!user || !user.isActive) {
      return res.status(401).json({ message: 'User not found or inactive' });
    }

    req.user = user;
    req.userId = user._id;
    next();
  } catch (error) {
    res.status(401).json({ message: 'Invalid token' });
  }
};

const requireRole = (...roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ message: 'Authentication required' });
    }

    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ message: 'Insufficient permissions' });
    }

    next();
  };
};

/**
 * Allow the request when the user has at least one of the given permissions.
 * These are the same user.permissions.canXxx flags the dashboard shows and
 * edits on the user form. super_admin always passes.
 */
const requirePermission = (...permissions) => {
  // Catch typos at startup instead of silently blocking everyone
  for (const permission of permissions) {
    if (!User.schema.path(`permissions.${permission}`)) {
      throw new Error(`Unknown permission: ${permission}`);
    }
  }

  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ message: 'Authentication required' });
    }

    if (
      req.user.role === 'super_admin' ||
      permissions.some((permission) => req.user.permissions?.[permission] === true)
    ) {
      return next();
    }

    return res.status(403).json({
      message: 'You do not have permission to perform this action'
    });
  };
};

const generateTokens = (userId) => {
  const accessToken = jwt.sign(
    { userId },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRE || '30d' } // Changed from 15m to 30d
  );

  const refreshToken = jwt.sign(
    { userId },
    process.env.JWT_REFRESH_SECRET,
    { expiresIn: process.env.JWT_REFRESH_EXPIRE || '30d' } // Changed from 7d to 30d
  );

  return { accessToken, refreshToken };
};

module.exports = { auth, requireRole, requirePermission, generateTokens };
