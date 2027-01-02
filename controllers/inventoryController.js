const mongoose = require("mongoose");
const Inventory = require("../model/Inventory");
const Product = require("../model/Product");
const { changeStock, notDeleted } = require("../utils/stock");
const { lowStockFilter, lowStockByCompany, lowStockOfCompany } = require("../utils/company");

/**
 * Get all inventory for a store with filters
 */
const getAllInventory = async (req, res) => {
  try {
    const { storeId, lowStock, search, page = 1, limit = 50 } = req.query;

    const query = await notDeleted();
    if (storeId) query.storeId = storeId;

    // Low stock filter
    if (lowStock === "true") {
      query.$expr = { $lte: ["$quantity", "$minStock"] };
    }

    const inventories = await Inventory.find(query)
      .populate("productId", "name sku barcode category price image")
      .populate("storeId", "name")
      .limit(limit * 1)
      .skip((page - 1) * limit)
      .sort({ updatedAt: -1 });

    // Filter by search after populating
    let filteredInventories = inventories;
    if (search) {
      filteredInventories = inventories.filter(
        (inv) =>
          inv.productId?.name?.toLowerCase().includes(search.toLowerCase()) ||
          inv.productId?.sku?.toLowerCase().includes(search.toLowerCase()) ||
          inv.productId?.barcode?.includes(search) ||
          inv.location?.toLowerCase().includes(search.toLowerCase())
      );
    }

    const total = await Inventory.countDocuments(query);

    res.json({
      inventories: filteredInventories,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * Get inventory by store (legacy support)
 */
const getInventoryByStore = async (req, res) => {
  try {
    const inventories = await Inventory.find({ ...(await notDeleted()), storeId: req.params.storeId })
      .populate("productId", "name sku barcode category price")
      .populate("storeId", "name")
      .sort({ "productId.name": 1 });

    res.json(inventories);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * Get low stock items; of one company, best selling first, when `company` is
 * given ("" = products without a company name)
 */
const getLowStockItems = async (req, res) => {
  try {
    const { storeId, company } = req.query;
    if (company !== undefined) return res.json(await lowStockOfCompany(company, storeId));

    const lowStockItems = await Inventory.find(await lowStockFilter(storeId))
      .populate("productId", "name sku barcode category price")
      .populate("storeId", "name")
      .sort({ quantity: 1 });

    res.json(lowStockItems);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * Get the companies with low stock items, best selling company first
 */
const getLowStockCompanies = async (req, res) => {
  try {
    res.json(await lowStockByCompany(req.query.storeId));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * Get inventory statistics (optimized with aggregation)
 */
const getInventoryStats = async (req, res) => {
  try {
    const { storeId } = req.query;

    const matchStage = await notDeleted();
    // aggregate() does not turn the text id into an ObjectId by itself
    if (storeId) matchStage.storeId = new mongoose.Types.ObjectId(storeId);

    const pipeline = [
      { $match: matchStage },
      {
        $group: {
          _id: null,
          totalItems: { $sum: 1 },
          totalQuantity: { $sum: "$quantity" },
          lowStockItems: {
            $sum: {
              $cond: [{ $lte: ["$quantity", "$minStock"] }, 1, 0],
            },
          },
          outOfStockItems: {
            $sum: {
              $cond: [{ $eq: ["$quantity", 0] }, 1, 0],
            },
          },
        },
      },
    ];

    const result = await Inventory.aggregate(pipeline);

    const stats = result[0] || {
      totalItems: 0,
      totalQuantity: 0,
      lowStockItems: 0,
      outOfStockItems: 0,
    };

    // Remove the _id field from aggregation
    delete stats._id;

    res.json(stats);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * Adjust inventory (add/remove stock)
 */
const adjustInventory = async (req, res) => {
  try {
    const { productId, storeId, reason, location, minStock, maxStock, expiryDate } = req.body;
    const adjustment = Number(req.body.adjustment);

    // Validation
    if (!productId || !storeId || !Number.isFinite(adjustment)) {
      return res.status(400).json({
        message: "Product ID, Store ID, and adjustment quantity are required",
      });
    }

    // Expiry date (optional) is only taken when stock is added: it becomes the
    // product's expiry date (the new batch's expiry).
    let newExpiryDate = null;
    if (expiryDate) {
      if (!(adjustment > 0)) {
        return res.status(400).json({ message: "Expiry date can only be set when adding stock" });
      }
      newExpiryDate = new Date(expiryDate);
      if (Number.isNaN(newExpiryDate.getTime())) {
        return res.status(400).json({ message: "Invalid expiry date" });
      }
      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);
      if (newExpiryDate < todayStart) {
        return res.status(400).json({ message: "Expiry date cannot be in the past" });
      }
    }

    const product = await Product.findById(productId);
    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }
    if (newExpiryDate) {
      product.expiryDate = newExpiryDate;
      product.hasExpiry = true;
    }

    // A manual correction may remove more than we think we have: stock stops at 0
    await changeStock(product, { storeId, change: adjustment, allowShort: true });

    // Find or create this store's inventory entry
    let inventory = await Inventory.findOne({ productId, storeId });

    if (!inventory) {
      // First entry of this product: it holds all of the product's stock, not
      // only this adjustment. If other stores have entries, it holds this store's.
      const inOtherStores = await Inventory.exists({ productId });
      inventory = new Inventory({
        productId,
        storeId,
        quantity: inOtherStores ? Math.max(0, adjustment) : product.stock,
        minStock: minStock || 10,
        maxStock: maxStock || 1000,
        location: location || "Main Store",
        lastRestocked: new Date(),
      });
    } else {
      if (location) inventory.location = location;
      if (minStock !== undefined) inventory.minStock = minStock;
      if (maxStock !== undefined) inventory.maxStock = maxStock;
      if (adjustment > 0) inventory.lastRestocked = new Date();
    }

    await inventory.save();

    const populatedInventory = await Inventory.findById(inventory._id)
      .populate("productId", "name sku barcode")
      .populate("storeId", "name");

    res.json({
      message: `Inventory adjusted successfully (${adjustment > 0 ? "+" : ""}${adjustment})`,
      inventory: populatedInventory,
      reason,
      expiryDate: newExpiryDate,
    });
  } catch (error) {
    res.status(error.status || 500).json({ message: error.message });
  }
};

/**
 * Batch adjust multiple items
 */
const batchAdjustInventory = async (req, res) => {
  try {
    const { adjustments, reason } = req.body;

    if (!adjustments || !Array.isArray(adjustments)) {
      return res.status(400).json({ message: "Adjustments array is required" });
    }

    const results = [];
    const errors = [];

    for (const adj of adjustments) {
      try {
        const { productId, storeId } = adj;
        const adjustment = Number(adj.adjustment);
        if (!Number.isFinite(adjustment)) throw new Error("Invalid adjustment quantity");

        const inventory = await Inventory.findOne({ productId, storeId });
        const product = inventory && (await Product.findById(productId));

        if (product) {
          await changeStock(product, { storeId, change: adjustment, allowShort: true });
          results.push({ productId, success: true });
        } else {
          errors.push({ productId, error: "Inventory not found" });
        }
      } catch (error) {
        errors.push({ productId: adj.productId, error: error.message });
      }
    }

    res.json({
      message: `Batch adjustment completed: ${results.length} success, ${errors.length} errors`,
      results,
      errors,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * Transfer inventory between stores
 */
const transferInventory = async (req, res) => {
  try {
    const { productId, fromStoreId, toStoreId, quantity, reason } = req.body;

    // Validation
    if (!productId || !fromStoreId || !toStoreId || !quantity || quantity <= 0) {
      return res.status(400).json({
        message: "Product ID, from/to store IDs, and valid quantity are required",
      });
    }

    // Check from inventory
    const fromInventory = await Inventory.findOne({ productId, storeId: fromStoreId });
    if (!fromInventory) {
      return res.status(404).json({ message: "Source inventory not found" });
    }

    if (fromInventory.quantity < quantity) {
      return res.status(400).json({
        message: `Insufficient quantity. Available: ${fromInventory.quantity}, Required: ${quantity}`,
      });
    }

    // Deduct from source
    fromInventory.quantity -= quantity;
    await fromInventory.save();

    // Add to destination
    let toInventory = await Inventory.findOne({ productId, storeId: toStoreId });
    if (!toInventory) {
      toInventory = new Inventory({
        productId,
        storeId: toStoreId,
        quantity: quantity,
        minStock: fromInventory.minStock,
        maxStock: fromInventory.maxStock,
        lastRestocked: new Date(),
      });
    } else {
      toInventory.quantity += quantity;
      toInventory.lastRestocked = new Date();
    }
    await toInventory.save();

    res.json({
      message: `Successfully transferred ${quantity} units`,
      from: await Inventory.findById(fromInventory._id).populate("storeId", "name"),
      to: await Inventory.findById(toInventory._id).populate("storeId", "name"),
      reason,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * Update inventory settings (min/max stock, location)
 */
const updateInventory = async (req, res) => {
  try {
    const { minStock, maxStock, location } = req.body;

    const inventory = await Inventory.findById(req.params.id);
    if (!inventory) {
      return res.status(404).json({ message: "Inventory not found" });
    }

    if (minStock !== undefined) inventory.minStock = minStock;
    if (maxStock !== undefined) inventory.maxStock = maxStock;
    if (location !== undefined) inventory.location = location;

    await inventory.save();

    const updated = await Inventory.findById(inventory._id)
      .populate("productId", "name sku")
      .populate("storeId", "name");

    res.json(updated);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * Delete inventory entry
 */
const deleteInventory = async (req, res) => {
  try {
    const inventory = await Inventory.findByIdAndDelete(req.params.id);
    if (!inventory) {
      return res.status(404).json({ message: "Inventory not found" });
    }
    res.json({ message: "Inventory deleted successfully" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

module.exports = {
  getAllInventory,
  getInventoryByStore,
  getLowStockItems,
  getLowStockCompanies,
  getInventoryStats,
  adjustInventory,
  batchAdjustInventory,
  transferInventory,
  updateInventory,
  deleteInventory,
};

