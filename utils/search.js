/**
 * Makes typed text safe to use in a $regex search, so that names such as
 * "Acteria Sachets (For Kids)" are searched as they are written.
 */
const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

module.exports = { escapeRegex };
