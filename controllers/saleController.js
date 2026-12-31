const Sale = require("../model/Sale");
const Product = require("../model/Product");
const SourcedItem = require("../model/SourcedItem");
const { changeStock } = require("../utils/stock");
const { escapeRegex } = require("../utils/search");
const { settleDue } = require("../utils/due");

/**
 * Check the items, take them out of stock and save the sale, all in the given
 * transaction. May run more than once for one request (see createSale).
 */
const recordSale = async (req, session) => {
  const { storeId, items, payments, customerId, isDue } = req.body;

  // Extra cash kept from the change: only for paid (non-due) sales
  const rawExtra = Number(req.body.extraCharge);
  const extraCharge =
    !isDue && Number.isFinite(rawExtra) && rawExtra > 0
      ? Math.round(rawExtra * 100) / 100
      : 0;

  // Validate required fields
  if (!storeId) {
    throw new Error("Store ID is required");
  }

  if (!items || items.length === 0) {
    throw new Error("At least one item is required");
  }

  // Without a customer nobody knows later who has to pay
  if (isDue && !customerId) {
    throw new Error("A due sale needs a customer: enter the mobile number");
  }

  // Calculate totals
  let subtotal = 0;
  let totalDiscount = 0;
  let tax = 0;

  const saleItems = [];
  const sourcedItemsToCreate = [];

  for (const item of items) {
    const product = await Product.findById(item.productId).session(session);
    if (!product) throw new Error(`Product ${item.productId} not found`);

    if (!product.isActive) {
      throw new Error(`Product ${product.name} is not active`);
    }

    // Check if item is externally sourced
    const isSourced = item.isSourced || false;
    const sourcingCost = item.sourcingCost || 0;

    // Get unit price description
    let unitPrice = 0;
    // If sourced, use the custom price from cart if provided (though frontend sends it as unitPrice in payload logic usually, let's stick to standard flow or override)
    // Actually standard flow uses product price. If sourced, we sent 'price' in item.price? 
    // Req.body.items usually has productId, quantity... let's assume item has price override if allowed
    
    // But typically we fetch price from DB for security. 
    // For sourced items, we MUST use the price sent from frontend because it's a dynamic deal.
    if (isSourced && item.price) {
        unitPrice = item.price; 
    } else if (item.variantId !== undefined && product.variants && product.variants.length > 0) {
      const variant = product.variants[item.variantId];
      unitPrice = variant?.price || 0;
    } else {
      unitPrice = product.price || 0;
    }

    if (unitPrice === 0) {
      throw new Error(`Price not found for product ${product.name}`);
    }

    // The shop does not charge tax: any taxRate left on a product is ignored
    const itemSubtotal = unitPrice * item.quantity;
    const itemDiscount = item.discount || 0;
    const itemTax = 0;
    const itemTotal = itemSubtotal - itemDiscount;

    saleItems.push({
      productId: item.productId,
      variantId: item.variantId,
      productName: product.name,
      quantity: item.quantity,
      unitPrice,
      discount: itemDiscount,
      tax: itemTax,
      total: itemTotal,
      isSourced,
      sourcingCost
    });

    if (isSourced) {
       sourcedItemsToCreate.push({
          storeId,
          productId: item.productId,
          productName: product.name,
          quantity: item.quantity,
          sourcingCost: sourcingCost,
          salePrice: unitPrice,
          profit: (unitPrice - sourcingCost) * item.quantity,
          sourcedBy: req.userId
       });
    }

    subtotal += itemSubtotal;
    totalDiscount += itemDiscount;
    tax += itemTax;

    // Take the item out of stock (sourced items never were in our stock)
    if (!isSourced) {
      await changeStock(product, { storeId, change: -item.quantity, session });
    }
  }

  // Generate sale number
  const saleCount = await Sale.countDocuments();
  const saleNo = `SALE-${Date.now()}-${saleCount}`;

  // Order-level discount (membership + cart discount) from the POS,
  // applied on top of item discounts; never more than what is left to pay
  const rawOrderDiscount = Number(req.body.orderDiscount);
  const orderDiscount =
    Number.isFinite(rawOrderDiscount) && rawOrderDiscount > 0
      ? Math.min(
          Math.round(rawOrderDiscount * 100) / 100,
          Math.max(0, subtotal - totalDiscount)
        )
      : 0;
  totalDiscount += orderDiscount;

  // Calculate final total
  const finalTotal = subtotal - totalDiscount + tax;

  const sale = new Sale({
    storeId,
    saleNo,
    items: saleItems,
    subtotal,
    discount: totalDiscount,
    tax,
    total: finalTotal,
    payments: isDue ? [{ method: "due", amount: 0 }] : (payments || []),
    customerId: customerId || undefined,
    cashierId: req.userId,
    status: isDue ? "due" : "completed",
    dueAmount: isDue ? finalTotal : 0,
    extraCharge,
  });

  await sale.save({ session });
  
  // Save sourced items history
  if (sourcedItemsToCreate.length > 0) {
    // Add saleId to each
    const sourcedDocs = sourcedItemsToCreate.map(si => ({...si, saleId: sale._id}));
    await SourcedItem.insertMany(sourcedDocs, { session });
  }

  return sale;
};

/**
 * Create sale
 */
const createSale = async (req, res) => {
  const session = await Sale.startSession();

  try {
    // Two tills selling the same product at the same moment conflict in MongoDB;
    // withTransaction then runs the second sale again instead of failing it.
    let sale;
    await session.withTransaction(async () => {
      sale = await recordSale(req, session);
    });

    // Populate before sending response
    const populatedSale = await Sale.findById(sale._id)
      .populate("customerId", "name phone email membershipType")
      .populate("cashierId", "name email")
      .populate("storeId", "name address");

    res.status(201).json(populatedSale || sale);
  } catch (error) {
    console.error("Sale creation error:", error);
    res.status(400).json({ message: error.message });
  } finally {
    session.endSession();
  }
};

/**
 * Get sales
 */
const getAllSales = async (req, res) => {
  try {
    const { storeId, from, to, page = 1, limit = 50, status, search } = req.query;

    const query = {};
    if (storeId) query.storeId = storeId;
    if (status) query.status = status;

    // Date range filter
    if (from || to) {
      query.createdAt = {};
      if (from) query.createdAt.$gte = new Date(from);
      if (to) query.createdAt.$lte = new Date(to);
    }

    // Search by sale number
    if (search) {
      query.saleNo = { $regex: escapeRegex(search), $options: "i" };
    }

    const sales = await Sale.find(query)
      .populate("cashierId", "name email")
      .populate("customerId", "name phone membershipType")
      .populate("storeId", "name")
      .limit(limit * 1)
      .skip((page - 1) * limit)
      .sort({ createdAt: -1 });

    const total = await Sale.countDocuments(query);

    res.json({
      sales,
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
 * Get sale by ID
 */
const getSaleById = async (req, res) => {
  try {
    const sale = await Sale.findById(req.params.id)
      .populate("cashierId", "name email")
      .populate("customerId", "name phone email membershipType")
      .populate("storeId", "name address phone")
      .populate("items.productId", "name sku category");

    if (!sale) {
      return res.status(404).json({ message: "Sale not found" });
    }

    res.json(sale);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * Mark a sale as refunded and put its items back in stock, both or neither.
 * A sale can be refunded once, so stock is never returned twice.
 * `applyChanges` can set other fields on the sale in the same save.
 */
const refundSale = async (saleId, applyChanges = () => {}) => {
  const session = await Sale.startSession();
  try {
    let refunded;
    await session.withTransaction(async () => {
      const sale = await Sale.findById(saleId).session(session);
      if (!sale) throw Object.assign(new Error("Sale not found"), { status: 404 });
      if (sale.status === "refunded") {
        throw Object.assign(new Error("This sale is already refunded"), { status: 400 });
      }

      for (const item of sale.items) {
        if (item.isSourced) continue; // bought for this sale, not taken from stock
        const product = await Product.findById(item.productId).session(session);
        if (product) {
          await changeStock(product, { storeId: sale.storeId, change: item.quantity, session });
        }
      }

      applyChanges(sale);
      sale.status = "refunded";
      await sale.save({ session });
      refunded = sale;
    });
    return refunded;
  } finally {
    session.endSession();
  }
};

/**
 * Update sale (limited to notes and status only)
 * "refunded" returns the items to stock. "partially_refunded" does not: the
 * sale does not record which items came back, so adjust that stock by hand.
 */
const updateSale = async (req, res) => {
  try {
    const { notes, status, dueAmount } = req.body;

    const sale = await Sale.findById(req.params.id);
    if (!sale) {
      return res.status(404).json({ message: "Sale not found" });
    }

    // Marking a sale as refunded needs its own permission, on top of canEditSales
    if (
      ["refunded", "partially_refunded"].includes(status) &&
      status !== sale.status &&
      req.user.role !== "super_admin" &&
      !req.user.permissions?.canProcessRefunds
    ) {
      return res.status(403).json({ message: "You do not have permission to process refunds" });
    }

    if (sale.status === "refunded" && status && status !== "refunded") {
      return res.status(400).json({
        message: "A refunded sale cannot be reopened: its items are back in stock. Create a new sale instead.",
      });
    }

    // Only allow updating notes, status, and dueAmount (not items or amounts)
    const applyChanges = (doc) => {
      if (notes !== undefined) doc.notes = notes;
      if (dueAmount !== undefined) doc.dueAmount = dueAmount;
      if (doc.status === "due" && status === "completed") {
        settleDue(doc);
      } else if (status && ["completed", "refunded", "partially_refunded", "due"].includes(status)) {
        doc.status = status;
      }
    };

    if (status === "refunded" && sale.status !== "refunded") {
      await refundSale(sale._id, applyChanges);
    } else {
      applyChanges(sale);
      await sale.save();
    }

    const updatedSale = await Sale.findById(sale._id)
      .populate("cashierId", "name email")
      .populate("customerId", "name phone")
      .populate("storeId", "name");

    res.json(updatedSale);
  } catch (error) {
    res.status(error.status || 500).json({ message: error.message });
  }
};

/**
 * Delete sale (soft delete: marked refunded, items go back to stock)
 */
const deleteSale = async (req, res) => {
  try {
    const sale = await refundSale(req.params.id, (doc) => {
      doc.notes = (doc.notes || "") + " [CANCELLED]";
    });

    res.json({ message: "Sale cancelled successfully", sale });
  } catch (error) {
    res.status(error.status || 500).json({ message: error.message });
  }
};

/**
 * Get sales statistics
 */
const getSalesStats = async (req, res) => {
  try {
    const { storeId, from, to } = req.query;

    const query = {};
    if (storeId) query.storeId = storeId;
    if (from || to) {
      query.createdAt = {};
      if (from) query.createdAt.$gte = new Date(from);
      if (to) query.createdAt.$lte = new Date(to);
    }

    const sales = await Sale.find(query);

    // Refunded sales are counted, but their money was given back
    const kept = sales.filter((s) => s.status !== "refunded");

    const stats = {
      totalSales: sales.length,
      totalRevenue: kept.reduce((sum, sale) => sum + sale.total, 0),
      totalDiscount: kept.reduce((sum, sale) => sum + (sale.discount || 0), 0),
      totalTax: kept.reduce((sum, sale) => sum + (sale.tax || 0), 0),
      totalExtraCharge: kept.reduce((sum, sale) => sum + (sale.extraCharge || 0), 0),
      completedSales: sales.filter((s) => s.status === "completed").length,
      refundedSales: sales.filter((s) => s.status === "refunded").length,
    };

    res.json(stats);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

module.exports = {
  createSale,
  getAllSales,
  getSaleById,
  updateSale,
  deleteSale,
  getSalesStats,
};

