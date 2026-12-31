const express = require("express");
const router = express.Router();
const { auth } = require("../midleware/auth");
const { search } = require("../controllers/searchController");

// Any signed-in user: the controller leaves out what they may not see
router.get("/", auth, search);

module.exports = router;
