const mongoose = require('mongoose');

const saleItemSchema = new mongoose.Schema({
  productId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Product',
    required: true
  },
  variantId: String,
  productName: String,
  quantity: Number,
  unitPrice: Number,
  discount: {
    type: Number,
    default: 0
  },
  tax: Number,
  total: Number,
  isSourced: {
    type: Boolean,
    default: false
  },
  sourcingCost: {
    type: Number,
    default: 0
  }
});

const paymentSchema = new mongoose.Schema({
  method: {
    type: String,
    enum: ['cash', 'card', 'mobile_wallet', 'gift_card', 'voucher', 'due'],
    required: true
  },
  amount: Number,
  reference: String
});

const saleSchema = new mongoose.Schema({
  storeId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Store',
    required: true,
    index: true
  },
  saleNo: {
    type: String,
    unique: true,
    required: true
  },
  items: [saleItemSchema],
  subtotal: Number,
  discount: Number,
  tax: Number,
  total: {
    type: Number,
    required: true
  },
  payments: [paymentSchema],
  customerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Customer'
  },
  cashierId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  status: {
    type: String,
    enum: ['completed', 'refunded', 'partially_refunded', 'due'],
    default: 'completed'
  },
  dueAmount: {
    type: Number,
    default: 0,
    min: 0
  },
  // When the money of a due sale came in; empty for sales paid at the till
  duePaidAt: Date,
  // Extra cash kept from the customer's change (e.g. no ৳5 coin to give back).
  // Not printed on the invoice as its own line; tracked in reports as other income.
  extraCharge: {
    type: Number,
    default: 0,
    min: 0
  },
  notes: String
}, {
  timestamps: true
});

saleSchema.index({ createdAt: -1 });
saleSchema.index({ storeId: 1, createdAt: -1 });
saleSchema.index({ status: 1, duePaidAt: 1 }); // the Due List

module.exports = mongoose.model('Sale', saleSchema);
