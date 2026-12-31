/**
 * Find inventory entries whose quantity differs from the product's stock and
 * set them to Product.stock (the number the POS and the website sell from).
 * Only products kept in a single store are touched.
 *
 * Usage:
 *   node scripts/syncInventory.js            show the differences, change nothing
 *   node scripts/syncInventory.js --apply    fix them
 */
require("dotenv").config();
const mongoose = require("mongoose");
const Inventory = require("../model/Inventory");
const Product = require("../model/Product");

const main = async () => {
  const apply = process.argv.includes("--apply");
  await mongoose.connect(process.env.MONGO_URI);

  const rows = await Inventory.find().select("productId quantity").lean();
  const products = await Product.find({ _id: { $in: rows.map((r) => r.productId) } })
    .select("name stock isActive")
    .lean();
  const productsById = new Map(products.map((p) => [String(p._id), p]));
  const rowCount = new Map();
  for (const row of rows) {
    rowCount.set(String(row.productId), (rowCount.get(String(row.productId)) || 0) + 1);
  }

  const wrong = rows
    .map((row) => ({ row, product: productsById.get(String(row.productId)) }))
    .filter(
      ({ row, product }) =>
        product && rowCount.get(String(row.productId)) === 1 && product.stock !== row.quantity
    );

  for (const { row, product } of wrong) {
    console.log(
      `${product.name}${product.isActive ? "" : " (inactive)"}: POS stock ${product.stock}, inventory ${row.quantity}`
    );
  }
  console.log(`\n${wrong.length} of ${rows.length} inventory entries differ from the POS stock.`);

  if (!apply) {
    console.log("Nothing was changed. Run again with --apply to set them to the POS stock.");
  } else if (wrong.length > 0) {
    // The filter on quantity skips entries that changed since they were read
    const result = await Inventory.bulkWrite(
      wrong.map(({ row, product }) => ({
        updateOne: {
          filter: { _id: row._id, quantity: row.quantity },
          update: { $set: { quantity: product.stock } },
        },
      }))
    );
    console.log(`Fixed ${result.modifiedCount} entries.`);
  }

  await mongoose.disconnect();
};

main().catch((error) => {
  console.error("Error:", error.message);
  process.exit(1);
});
