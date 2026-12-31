const express = require("express");
const router = express.Router();
const { auth } = require("../midleware/auth");
const { getNotifications, markRead } = require("../controllers/notificationController");

// Any signed-in user: the controller returns only the types they may see
router.get("/", auth, getNotifications);
router.put("/read", auth, markRead);

module.exports = router;
