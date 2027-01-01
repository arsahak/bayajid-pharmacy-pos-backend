const Product = require("../model/Product");
const posCatalog = require("../utils/posCatalog");
const { uploadToImageBB } = require("../utils/imagebb");
const { syncInventory, openInventory, syncMinStock } = require("../utils/stock");
const { escapeRegex } = require("../utils/search");

/**
 * Check if user has permission to perform action
 */
const checkPermission = (user, permission, action = "perform this action") => {
  if (user.role === "super_admin") return null;
  if (!user.permissions || !user.permissions[permission]) {
    return { status: 403, message: `You do not have permission to ${action}` };
  }
  return null;
};

/**
 * Parse array from string or return array
 */
const parseArray = (field) => {
  if (!field) return [];
  if (Array.isArray(field)) return field;
  try {
    return JSON.parse(field);
  } catch {
    return field.split(",").map((item) => item.trim());
  }
};

/**
 * Parse supplier object from string or return object
 */
const parseSupplier = (supplierData) => {
  if (!supplierData) return undefined;
  if (typeof supplierData === "object") return supplierData;
  try {
    return JSON.parse(supplierData);
  } catch {
    return undefined;
  }
};

/**
 * Parse location object from string or return object
 */
const parseLocation = (locationData) => {
  if (!locationData) return undefined;
  if (typeof locationData === "object") return locationData;
  try {
    return JSON.parse(locationData);
  } catch {
    return undefined;
  }
};

/** Fields of the product form that the user may leave empty or empty again */
const OPTIONAL_FIELDS = [
  "sku", "barcode", "description", "subCategory", "brand", "manufacturer", "cost", "wholesalePrice",
  "purchasePriceBox", "discountPercentage", "hsnCode", "strength", "dosage", "batchNumber",
  "expiryDate", "manufacturingDate",
];

/** Splits what the form sent into filled in fields and optional fields left empty */
const readForm = (body) => {
  const values = { ...body };
  const empty = [];
  for (const [key, value] of Object.entries(values)) {
    if (typeof value !== "string") continue;
    values[key] = value.replace(/\r\n/g, "\n"); // browsers send line breaks that way
    if (OPTIONAL_FIELDS.includes(key) && !value.trim()) {
      empty.push(key);
      delete values[key];
    }
  }
  return { values, empty };
};

/**
 * Before a product gets a new barcode or SKU: the POS must find one product per
 * barcode, and a deleted product gives its SKU back.
 */
const claimCodes = async ({ barcode, sku }, current = {}) => {
  const others = current._id ? { _id: { $ne: current._id } } : {};
  const newBarcode = String(barcode || "").trim();
  if (newBarcode && newBarcode !== current.barcode) {
    const other = await Product.findOne({ ...others, barcode: newBarcode, isActive: { $ne: false } }).select("name").lean();
    if (other) throw new Error(`Barcode ${newBarcode} is already used by "${other.name}"`);
  }
  const newSku = String(sku || "").trim();
  if (newSku && newSku !== current.sku) {
    await Product.updateOne({ ...others, sku: newSku, isActive: false }, { $unset: { sku: 1 } });
  }
};

/** A product with this name, whatever the capitals and spaces */
const findSameName = (name) => {
  const words = String(name || "").trim().split(/\s+/).filter(Boolean).map(escapeRegex);
  if (!words.length) return null;
  return Product.findOne({ name: new RegExp(`^\\s*${words.join("\\s+")}\\s*$`, "i"), isActive: { $ne: false } })
    .select("name brand stock")
    .lean();
};

/** "category is required" instead of Mongoose's "Product validation failed: category: Path ..." */
const readableError = (error) => {
  if (error.code === 11000) return "SKU already exists";
  const fields = Object.values(error.errors || {});
  if (!fields.length) return error.message;
  return fields.map((e) => e.message.replace(/Path `(\w+)`/g, "$1").replace(/\.$/, "")).join(", ");
};

/**
 * Upload images to ImageBB
 */
const uploadImages = async (files) => {
  let mainImageData = null;
  const featureImagesData = [];

  // Upload main image
  if (files && files.mainImage && files.mainImage[0]) {
    const mainImageFile = files.mainImage[0];
    console.log("📸 Uploading main image to ImageBB...", {
      filename: mainImageFile.originalname,
      mimetype: mainImageFile.mimetype,
      size: mainImageFile.size,
      hasBuffer: !!mainImageFile.buffer,
      bufferLength: mainImageFile.buffer?.length || 0,
    });
    
    // Validate file buffer
    if (!mainImageFile.buffer || mainImageFile.buffer.length === 0) {
      throw { 
        status: 400, 
        message: "Main image file is empty or corrupted",
        error: "File buffer is empty"
      };
    }
    
    try {
      const uploadResult = await uploadToImageBB(
        mainImageFile.buffer,
        mainImageFile.originalname,
        "products"
      );
      mainImageData = {
        url: uploadResult.url,
        thumbUrl: uploadResult.thumbUrl,
        displayUrl: uploadResult.displayUrl,
        deleteUrl: uploadResult.deleteUrl,
      };
      console.log(`✅ Main image uploaded: ${uploadResult.url}`);
    } catch (uploadError) {
      console.error("❌ Main image upload error:", uploadError.message);
      throw { 
        status: 500, 
        message: uploadError.message || "Failed to upload main image", 
        error: uploadError.message 
      };
    }
  }

  // Upload feature images
  if (files && files.featureImages && files.featureImages.length > 0) {
    console.log(`📸 Uploading ${files.featureImages.length} feature images to ImageBB...`);
    for (const file of files.featureImages) {
      try {
        const uploadResult = await uploadToImageBB(file.buffer, file.originalname, "products");
        featureImagesData.push({
          url: uploadResult.url,
          thumbUrl: uploadResult.thumbUrl,
          displayUrl: uploadResult.displayUrl,
          deleteUrl: uploadResult.deleteUrl,
        });
        console.log(`✅ Feature image uploaded: ${uploadResult.url}`);
      } catch (uploadError) {
        console.error("Feature image upload error:", uploadError.message);
        // Continue with other images even if one fails
      }
    }
  }

  return { mainImageData, featureImagesData };
};

/**
 * Get all products with pagination, search, and filters
 */
// Fields used by the dashboard POS screen (PointOFSaleDetilasPage)
const POS_FIELDS =
  "name price cost discountPrice discountPercentage category stock sku barcode " +
  "isPrescription isControlled genericName dosage strength unit manufacturer " +
  "hasExpiry expiryDate batchNumber taxRate reorderLevel mainImage location";

/**
 * GET /api/products/pos-catalog?since=<serverTime of last sync>
 * POS catalogue from the in-memory cache. Without `since` (or if it is too
 * old) returns the full list; otherwise only changed / removed products.
 */
const getPosCatalog = async (req, res) => {
  try {
    const permissionError = checkPermission(req.user, "canViewProducts", "view products");
    if (permissionError) {
      return res.status(permissionError.status).json({ message: permissionError.message });
    }
    const data = await posCatalog.getCatalog(req.query.since);
    res.set("Cache-Control", "no-store");
    res.json(data);
  } catch (error) {
    console.error("Error fetching POS catalogue:", error);
    res.status(500).json({ message: error.message });
  }
};

const getAllProducts = async (req, res) => {
  try {
    const permissionError = checkPermission(req.user, "canViewProducts", "view products");
    if (permissionError) {
      return res.status(permissionError.status).json({ message: permissionError.message });
    }

    const {
      page = 1,
      limit = 20,
      search = "",
      category = "",
      subCategory = "",
      brand = "",
      minPrice,
      maxPrice,
      inStock,
      expiring,
      expired,
      lowStock,
      featured,
      sortBy = "createdAt",
      sortOrder = "desc",
    } = req.query;

    // Build query
    const query = { isActive: true };

    // Search
    if (search) {
      query.$or = [
        { name: { $regex: escapeRegex(search), $options: "i" } },
        { genericName: { $regex: escapeRegex(search), $options: "i" } },
        { sku: { $regex: escapeRegex(search), $options: "i" } },
        { barcode: { $regex: escapeRegex(search), $options: "i" } },
        { brand: { $regex: escapeRegex(search), $options: "i" } },
        { description: { $regex: escapeRegex(search), $options: "i" } },
      ];
    }

    // Category filter
    if (category) query.category = category;
    if (subCategory) query.subCategory = subCategory;
    if (brand) query.brand = brand;

    // Price range
    if (minPrice || maxPrice) {
      query.price = {};
      if (minPrice) query.price.$gte = parseFloat(minPrice);
      if (maxPrice) query.price.$lte = parseFloat(maxPrice);
    }

    // Stock filter
    if (inStock === "true") {
      query.stock = { $gt: 0 };
    } else if (inStock === "false") {
      query.stock = 0;
    }

    // Low stock filter
    if (lowStock === "true") {
      query.$expr = { $lte: ["$stock", "$reorderLevel"] };
    }

    // Featured filter
    if (featured === "true") {
      query.isFeatured = true;
    }

    // Expiring Soon — has expiryDate set, not yet expired, within next 90 days
    if (expiring === "true") {
      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);
      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 90);
      query.expiryDate = { $exists: true, $ne: null, $gte: todayStart, $lte: futureDate };
    }

    // Expired — expiryDate is in the past
    if (expired === "true") {
      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);
      query.expiryDate = { $exists: true, $ne: null, $lt: todayStart };
    }

    // Pagination
    const pageNum = parseInt(page);
    const limitNum = parseInt(limit);
    const skip = (pageNum - 1) * limitNum;

    // Sort
    const sort = {};
    sort[sortBy] = sortOrder === "asc" ? 1 : -1;

    // ?view=pos → only the fields the POS screen uses, no populates, plain
    // objects. Much smaller and faster when loading the whole catalogue.
    const productQuery =
      req.query.view === "pos"
        ? Product.find(query).select(POS_FIELDS).lean()
        : Product.find(query)
            .populate("createdBy", "name email")
            .populate("updatedBy", "name email")
            .populate("storeId", "name address")
            .populate("suppliers", "name company phone email");

    // Execute query + total count in parallel (saves one DB round trip)
    const [products, total] = await Promise.all([
      productQuery
        .sort(sort)
        .skip(skip)
        .limit(limitNum),
      Product.countDocuments(query),
    ]);

    res.json({
      products,
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum),
        hasMore: pageNum * limitNum < total,
      },
    });
  } catch (error) {
    console.error("Error fetching products:", error);
    res.status(500).json({ message: error.message });
  }
};

/**
 * Get products expiring soon
 */
/**
 * GET /api/products/alerts/expiring - Products with expiryDate today or within N days (not yet expired)
 */
const getExpiringProducts = async (req, res) => {
  try {
    const permissionError = checkPermission(req.user, "canViewProducts", "view products");
    if (permissionError) {
      return res.status(permissionError.status).json({ message: permissionError.message });
    }

    const { days = 90 } = req.query;

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + parseInt(days));

    const expiringQuery = {
      isActive: true,
      expiryDate: { $exists: true, $ne: null, $gte: todayStart, $lte: futureDate },
    };

    // ?countOnly=true → just the number (used for badges), no product list
    if (req.query.countOnly === "true") {
      const count = await Product.countDocuments(expiringQuery);
      return res.json({ products: [], count, alertDays: parseInt(days) });
    }

    const expiringProducts = await Product.find(expiringQuery)
      .populate("createdBy", "name email")
      .sort({ expiryDate: 1 });

    res.json({
      products: expiringProducts,
      count: expiringProducts.length,
      alertDays: parseInt(days),
    });
  } catch (error) {
    console.error("Error fetching expiring products:", error);
    res.status(500).json({ message: error.message });
  }
};

/**
 * GET /api/products/alerts/expired - Products whose expiryDate has already passed
 */
const getExpiredProducts = async (req, res) => {
  try {
    const permissionError = checkPermission(req.user, "canViewProducts", "view products");
    if (permissionError) {
      return res.status(permissionError.status).json({ message: permissionError.message });
    }

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const expiredQuery = {
      isActive: true,
      expiryDate: { $exists: true, $ne: null, $lt: todayStart },
    };

    if (req.query.countOnly === "true") {
      const count = await Product.countDocuments(expiredQuery);
      return res.json({ products: [], count });
    }

    const expiredProducts = await Product.find(expiredQuery)
      .populate("createdBy", "name email")
      .sort({ expiryDate: -1 });

    res.json({
      products: expiredProducts,
      count: expiredProducts.length,
    });
  } catch (error) {
    console.error("Error fetching expired products:", error);
    res.status(500).json({ message: error.message });
  }
};

/**
 * Get products with low stock
 */
const getLowStockProducts = async (req, res) => {
  try {
    const permissionError = checkPermission(req.user, "canViewProducts", "view products");
    if (permissionError) {
      return res.status(permissionError.status).json({ message: permissionError.message });
    }

    const lowStockQuery = {
      isActive: true,
      $expr: { $lte: ["$stock", "$reorderLevel"] },
    };

    if (req.query.countOnly === "true") {
      const count = await Product.countDocuments(lowStockQuery);
      return res.json({ products: [], count });
    }

    const lowStockProducts = await Product.find(lowStockQuery)
      .populate("createdBy", "name email")
      .sort({ stock: 1 });

    res.json({
      products: lowStockProducts,
      count: lowStockProducts.length,
    });
  } catch (error) {
    console.error("Error fetching low stock products:", error);
    res.status(500).json({ message: error.message });
  }
};

/**
 * Get all unique categories
 */
const getCategories = async (req, res) => {
  try {
    const categories = await Product.distinct("category", { isActive: true });
    res.json({ categories: categories.filter((c) => c) });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * Get all unique brands
 */
const getBrands = async (req, res) => {
  try {
    const brands = await Product.distinct("brand", { isActive: true });
    res.json({ brands: brands.filter((b) => b) }); // Filter out null/empty
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * Bulk import products
 */
const bulkImportProducts = async (req, res) => {
  try {
    const permissionError = checkPermission(req.user, "canAddProducts", "add products");
    if (permissionError) {
      return res.status(permissionError.status).json({ message: permissionError.message });
    }

    const { products } = req.body;

    if (!products || !Array.isArray(products) || products.length === 0) {
      return res.status(400).json({ message: "No products provided for import" });
    }

    const results = {
      success: [],
      failed: [],
      imported: 0,
      errors: [],
    };

    // Process each product
    for (let i = 0; i < products.length; i++) {
      const productData = products[i];

      try {
        // Set required fields
        const product = new Product({
          name: productData.name,
          sku: productData.sku || undefined,
          barcode: productData.barcode || undefined,
          description: productData.description || undefined,
          category: productData.category,
          subCategory: productData.subCategory || undefined,
          brand: productData.brand || undefined,
          price: parseFloat(productData.price) || 0,
          cost: productData.cost ? parseFloat(productData.cost) : undefined,
          stock: parseInt(productData.stock) || 0,
          minStock: productData.minStock ? parseInt(productData.minStock) : 0,
          reorderLevel: productData.reorderLevel ? parseInt(productData.reorderLevel) : 0,
          unit: productData.unit || "pcs",
          hasExpiry: productData.hasExpiry === true || productData.hasExpiry === "TRUE",
          expiryDate: productData.expiryDate ? new Date(productData.expiryDate) : undefined,
          expiryAlertDays: productData.expiryAlertDays ? parseInt(productData.expiryAlertDays) : 0,
          isFeatured: productData.isFeatured === true || productData.isFeatured === "TRUE",
          isActive: productData.isActive !== false && productData.isActive !== "FALSE",
          createdBy: req.userId,
        });

        await claimCodes(product);
        await product.save();
        if (product.isActive) await openInventory(product);
        results.success.push({
          row: i + 1,
          name: productData.name,
          id: product._id,
        });
        results.imported++;
      } catch (error) {
        console.error(`Error importing product at row ${i + 1}:`, error.message);
        results.failed.push({
          row: i + 1,
          name: productData.name,
          error: error.message,
        });
        results.errors.push({
          row: i + 1,
          name: productData.name,
          error: readableError(error),
        });
      }
    }

    console.log(
      `✅ Bulk import completed: ${results.imported} products imported, ${results.failed.length} failed`
    );

    res.status(200).json({
      message: `Import completed: ${results.imported} products imported successfully`,
      imported: results.imported,
      failed: results.failed.length,
      results,
    });
  } catch (error) {
    console.error("Error during bulk import:", error);
    res.status(500).json({ message: error.message });
  }
};

/**
 * Get product by ID
 */
const getProductById = async (req, res) => {
  try {
    const permissionError = checkPermission(req.user, "canViewProducts", "view products");
    if (permissionError) {
      return res.status(permissionError.status).json({ message: permissionError.message });
    }

    const product = await Product.findById(req.params.id)
      .populate("createdBy", "name email")
      .populate("updatedBy", "name email")
      .populate("deletedBy", "name email")
      .populate("storeId", "name address")
      .populate("suppliers", "name company phone email");

    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }

    res.json(product);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * Create a new product
 */
const createProduct = async (req, res) => {
  try {
    const permissionError = checkPermission(req.user, "canAddProducts", "add products");
    if (permissionError) {
      return res.status(permissionError.status).json({ message: permissionError.message });
    }

    const { location: rawLocation, allowSameName, ...restBody } = req.body;
    const { values } = readForm(restBody);
    await claimCodes(values);

    // The same name twice is mostly a mistake, so the page asks first
    const same = String(allowSameName) === "true" ? null : await findSameName(values.name);
    if (same) {
      return res.status(409).json({
        code: "SAME_NAME",
        message: `"${same.name}"${same.brand ? ` (${same.brand})` : ""} is already in the product list with stock ${same.stock || 0}.`,
      });
    }

    // Upload images
    let mainImageData = null;
    let featureImagesData = [];
    
    // Only attempt upload if files are provided
    if (req.files && (req.files.mainImage || req.files.featureImages)) {
      try {
        const imageResult = await uploadImages(req.files);
        mainImageData = imageResult.mainImageData;
        featureImagesData = imageResult.featureImagesData;
      } catch (imageError) {
        console.error("❌ Image upload failed:", imageError);
        return res.status(imageError.status || 500).json({ 
          message: imageError.message || "Failed to upload image",
          error: imageError.error || imageError.message,
          hint: !process.env.IMAGEBB_API_KEY 
            ? "IMAGEBB_API_KEY environment variable is not configured. Please set it in your .env file."
            : "Please check your image file and try again."
        });
      }
    }

    // Create product data
    const productData = {
      ...values,
      mainImage: mainImageData,
      featureImages: featureImagesData,
      tags: parseArray(req.body.tags),
      searchKeywords: parseArray(req.body.searchKeywords),
      ingredients: parseArray(req.body.ingredients),
      allergens: parseArray(req.body.allergens),
      supplier: parseSupplier(req.body.supplier),
      suppliers: parseArray(req.body.suppliers), // Parse suppliers array
      location: parseLocation(rawLocation), // Parse location object from JSON string
      createdBy: req.userId,
    };

    // Debug log to verify location parsing
    if (rawLocation) {
      console.log("📍 Location raw:", rawLocation);
      console.log("📍 Location parsed:", productData.location);
    }

    const product = new Product(productData);
    await product.save();
    await openInventory(product);

    const newProduct = await Product.findById(product._id)
      .populate("createdBy", "name email")
      .populate("storeId", "name address")
      .populate("suppliers", "name company phone email");

    console.log(`✅ Product created: ${product.name} by ${req.user.name}`);

    res.status(201).json(newProduct);
  } catch (error) {
    console.error("Error creating product:", error);
    res.status(400).json({ message: readableError(error) });
  }
};

/**
 * Update product
 */
const updateProduct = async (req, res) => {
  try {
    const permissionError = checkPermission(req.user, "canEditProducts", "edit products");
    if (permissionError) {
      return res.status(permissionError.status).json({ message: permissionError.message });
    }

    // Find existing product. A deleted one stays deleted, also when somebody
    // still had its edit page open.
    const notDeleted = { _id: req.params.id, isActive: { $ne: false } };
    const existingProduct = await Product.findOne(notDeleted);
    if (!existingProduct) {
      return res.status(404).json({ message: "Product not found. It may have been deleted." });
    }

    const { location: rawLocation, removeMainImage, ...restBody } = req.body;
    const { values, empty } = readForm(restBody);
    await claimCodes(values, existingProduct);

    let mainImageData = null;
    let featureImagesData = existingProduct.featureImages || [];

    // Upload new images if provided
    if (req.files) {
      try {
        // Upload new main image if provided
        if (req.files.mainImage && req.files.mainImage[0]) {
          console.log("📸 Uploading new main image to ImageBB...");
          const uploadResult = await uploadToImageBB(
            req.files.mainImage[0].buffer,
            req.files.mainImage[0].originalname,
            "products"
          );
          mainImageData = {
            url: uploadResult.url,
            thumbUrl: uploadResult.thumbUrl,
            displayUrl: uploadResult.displayUrl,
            deleteUrl: uploadResult.deleteUrl,
          };
          console.log(`✅ Main image updated: ${uploadResult.url}`);
        }

        // Upload new feature images if provided
        if (req.files.featureImages && req.files.featureImages.length > 0) {
          console.log(
            `📸 Uploading ${req.files.featureImages.length} new feature images to ImageBB...`
          );

          // If keepExistingFeatureImages is true, keep existing ones, otherwise replace
          if (req.body.keepExistingFeatureImages === "true") {
            // Add to existing
            for (const file of req.files.featureImages) {
              if (featureImagesData.length >= 5) break; // Max 5 feature images

              try {
                const uploadResult = await uploadToImageBB(file.buffer, file.originalname, "products");
                featureImagesData.push({
                  url: uploadResult.url,
                  thumbUrl: uploadResult.thumbUrl,
                  displayUrl: uploadResult.displayUrl,
                  deleteUrl: uploadResult.deleteUrl,
                });
                console.log(`✅ Feature image uploaded: ${uploadResult.url}`);
              } catch (uploadError) {
                console.error("Feature image upload error:", uploadError.message);
              }
            }
          } else {
            // Replace all feature images
            featureImagesData = [];
            for (const file of req.files.featureImages) {
              try {
                const uploadResult = await uploadToImageBB(file.buffer, file.originalname, "products");
                featureImagesData.push({
                  url: uploadResult.url,
                  thumbUrl: uploadResult.thumbUrl,
                  displayUrl: uploadResult.displayUrl,
                  deleteUrl: uploadResult.deleteUrl,
                });
                console.log(`✅ Feature image uploaded: ${uploadResult.url}`);
              } catch (uploadError) {
                console.error("Feature image upload error:", uploadError.message);
              }
            }
          }
        }
      } catch (imageError) {
        console.error("Image upload error:", imageError.message);
        return res.status(500).json({
          message: "Failed to upload image",
          error: imageError.message,
        });
      }
    }

    // Update product data. Fields that were emptied on the form are removed.
    const updateData = { ...values, updatedBy: req.userId };
    if (mainImageData) updateData.mainImage = mainImageData;
    else if (removeMainImage === "true") empty.push("mainImage");
    if (req.files?.featureImages?.length) updateData.featureImages = featureImagesData;

    // Parse arrays and objects
    if (req.body.tags) updateData.tags = parseArray(req.body.tags);
    if (req.body.searchKeywords) updateData.searchKeywords = parseArray(req.body.searchKeywords);
    if (req.body.ingredients) updateData.ingredients = parseArray(req.body.ingredients);
    if (req.body.allergens) updateData.allergens = parseArray(req.body.allergens);
    if (req.body.supplier) updateData.supplier = parseSupplier(req.body.supplier);
    if (req.body.suppliers) updateData.suppliers = parseArray(req.body.suppliers);
    if (rawLocation) {
      updateData.location = parseLocation(rawLocation);
      console.log("📍 Update - Location raw:", rawLocation);
      console.log("📍 Update - Location parsed:", updateData.location);
    } else if (rawLocation === "") {
      empty.push("location");
    }

    const update = { $set: updateData };
    if (empty.length) update.$unset = Object.fromEntries(empty.map((field) => [field, 1]));
    const product = await Product.findOneAndUpdate(notDeleted, update, {
      returnDocument: "after",
      runValidators: true,
    })
      .populate("createdBy", "name email")
      .populate("updatedBy", "name email")
      .populate("storeId", "name address");

    if (!product) {
      return res.status(404).json({ message: "Product not found. It may have been deleted." });
    }

    // Stock typed on the product form: keep the inventory entry equal
    const stockChange = product.stock - existingProduct.stock;
    if (stockChange !== 0) {
      await syncInventory(product, { change: stockChange, allowShort: true });
    }
    if (product.minStock !== existingProduct.minStock) await syncMinStock(product);

    console.log(`✅ Product updated: ${product.name} by ${req.user.name}`);

    res.json(product);
  } catch (error) {
    console.error("Error updating product:", error);
    res.status(400).json({ message: readableError(error) });
  }
};

/**
 * Delete product (soft delete)
 */
const deleteProduct = async (req, res) => {
  try {
    const permissionError = checkPermission(req.user, "canDeleteProducts", "delete products");
    if (permissionError) {
      return res.status(permissionError.status).json({ message: permissionError.message });
    }

    const product = await Product.findOneAndUpdate(
      { _id: req.params.id, isActive: { $ne: false } },
      {
        isActive: false,
        deletedBy: req.userId,
        deletedAt: new Date(),
      },
      { returnDocument: "after" }
    );

    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }

    console.log(`🗑️ Product deleted: ${product.name} by ${req.user.name}`);

    res.json({
      message: "Product deleted successfully",
      product: {
        id: product._id,
        name: product.name,
        deletedBy: req.user.name,
        deletedAt: product.deletedAt,
      },
    });
  } catch (error) {
    console.error("Error deleting product:", error);
    res.status(500).json({ message: error.message });
  }
};

const getPublicProducts = async (req, res) => {
  try {
    const {
      page = 1,
      limit = 20,
      search = "",
      category = "",
      brand = "",
      sortBy = "createdAt",
      sortOrder = "desc",
    } = req.query;

    const query = { isActive: true };

    if (search) {
      query.$or = [
        { name: { $regex: escapeRegex(search), $options: "i" } },
        { genericName: { $regex: escapeRegex(search), $options: "i" } },
        { sku: { $regex: escapeRegex(search), $options: "i" } },
        { barcode: { $regex: escapeRegex(search), $options: "i" } },
        { brand: { $regex: escapeRegex(search), $options: "i" } },
      ];
    }

    if (category) query.category = category;
    if (brand) query.brand = brand;

    const pageNum = parseInt(page);
    const limitNum = parseInt(limit);
    const skip = (pageNum - 1) * limitNum;

    const sort = {};
    sort[sortBy] = sortOrder === "asc" ? 1 : -1;

    const products = await Product.find(query)
      .select("name genericName sku barcode brand category subCategory price stock unit mainImage isFeatured discountPrice discountPercentage")
      .sort(sort)
      .skip(skip)
      .limit(limitNum);

    const total = await Product.countDocuments(query);

    res.json({
      products,
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum),
        hasMore: pageNum * limitNum < total,
      },
    });
  } catch (error) {
    console.error("Error fetching public products:", error);
    res.status(500).json({ message: error.message });
  }
};

module.exports = {
  getPosCatalog,
  getAllProducts,
  getExpiringProducts,
  getExpiredProducts,
  getLowStockProducts,
  getCategories,
  getBrands,
  bulkImportProducts,
  getProductById,
  createProduct,
  updateProduct,
  deleteProduct,
  getPublicProducts,
};

