const jwt = require('jsonwebtoken');
const User = require('../model/User');
const Role = require('../model/Role');
const userCache = require('../utils/userCache');

// The dashboard signs the user out when it sees this code, so it is only sent when
// the session really is over, never for a database or network problem
const sessionEnded = (res, message) =>
  res.status(401).json({ message, code: 'SESSION_ENDED' });

const auth = async (req, res, next) => {
  try {
    const token = req.header('Authorization')?.replace('Bearer ', '') || 
                  req.cookies?.accessToken;
    
    if (!token) {
      return res.status(401).json({ message: 'Authentication required' });
    }

    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch {
      return sessionEnded(res, 'Invalid token');
    }

    let user = userCache.get(decoded.userId);
    if (!user) {
      user = await User.findById(decoded.userId)
        .select('-password')
        .populate('roleId', 'permissions');
      if (user) userCache.set(decoded.userId, user);
    }
    
    if (!user || !user.isActive) {
      return sessionEnded(res, 'User not found or inactive');
    }

    // Signed in before the password was reset (iat has whole seconds)
    if (user.sessionsEndedAt && decoded.iat <= Math.floor(user.sessionsEndedAt / 1000)) {
      return sessionEnded(res, 'Please sign in again');
    }

    req.user = user;
    req.userId = user._id;
    next();
  } catch (error) {
    console.error('Auth check failed:', error.message);
    res.status(503).json({ message: 'Could not check your account, please try again' });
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
