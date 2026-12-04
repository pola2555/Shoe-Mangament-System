const db = require('../../config/database');
const AppError = require('../../utils/AppError');
const { generateUUID } = require('../../utils/generateCodes');
const { paginate, wantsPage } = require('../../utils/paginate');
const { summariseSales, paidSelect, outstandingSelect } = require('../../utils/customerBalance');

class CustomersService {
  async list({ search, page, limit, paginate: wantPage } = {}) {
    // `outstanding` on every row, so "who owes me money" is answerable by looking at
    // the book rather than by opening fifty profiles one at a time. It is a correlated
    // subquery, so this stays a single query; paginate() strips the SELECT for its
    // COUNT, so the count is unaffected by it.
    let query = db('customers')
      .select('customers.*', outstandingSelect(db))
      .orderBy('name', 'asc');
    if (search) {
      const safeSearch = search.replace(/[%_\\]/g, '\\$&');
      query = query.where(function () {
        this.where('phone', 'ilike', `%${safeSearch}%`)
          .orWhere('name', 'ilike', `%${safeSearch}%`);
      });
    }
    // The customers page pages through the book; the POS/quick-add pickers just want a
    // capped list to search, and get the plain array they always did.
    if (wantsPage({ page, paginate: wantPage })) {
      return paginate(query, { page, limit, defaultLimit: 50, maxLimit: 200 });
    }
    return query.limit(500);
  }

  async getById(id) {
    const customer = await db('customers').where('id', id).first();
    if (!customer) throw new AppError('Customer not found', 404);

    // Purchase history, carrying what has actually been paid against each sale.
    //
    // WHETHER THIS PERSON OWES ANYTHING IS THE QUESTION THE PROFILE EXISTS TO ANSWER.
    // It used to list sale totals alone, so a sale taken entirely on account looked
    // exactly like one paid in cash, and the only screen in the app that knew the
    // difference was the POS — after you had already picked the customer.
    //
    // `paid` is a correlated subquery, not a join: a sale settled in three instalments
    // is three payment rows, and joining them would multiply the sale's own figures by
    // three before anything was summed.
    const saleRows = await db('sales').whereNull('sales.voided_at')
      .join('stores', 'sales.store_id', 'stores.id')
      .where('customer_id', id)
      .select('sales.*', 'stores.name as store_name', paidSelect(db))
      .orderBy('sales.created_at', 'desc');

    // Summarised by the shared util, which is what the POS asks too, so the two screens
    // cannot quote different debt for the same person.
    //
    // Deliberately NOT store-scoped, because the history above never has been: the
    // total has to describe the sales actually listed beside it, or the profile shows
    // an unpaid sale under a headline saying nothing is owed.
    const balance = summariseSales(saleRows);
    customer.sales = balance.sales;
    customer.balance = {
      outstanding: balance.outstanding,
      unpaid_count: balance.unpaid_count,
    };

    // Fetch items for each sale with product, color, size, and color image
    if (customer.sales.length > 0) {
      const saleIds = customer.sales.map(s => s.id);
      const items = await db('sale_items')
        .join('inventory_items', 'sale_items.inventory_item_id', 'inventory_items.id')
        .join('product_variants', 'inventory_items.variant_id', 'product_variants.id')
        .join('products', 'product_variants.product_id', 'products.id')
        .join('product_colors', 'product_variants.product_color_id', 'product_colors.id')
        .leftJoin('product_categories as pcat', 'pcat.id', 'products.category_id')
        .leftJoin('size_scales as sscale', 'sscale.id', 'pcat.size_scale_id')
        .leftJoin('size_scale_values as ssv', 'ssv.id', 'product_variants.size_scale_value_id')
        .leftJoin('customer_return_items', 'sale_items.id', 'customer_return_items.sale_item_id')
        .whereIn('sale_items.sale_id', saleIds)
        .select(
            // How this category writes a size, and whether the colour is the "no colour"
            // placeholder. Without them variantFormat assumes a shoe and prints "EU KIDS".
            'sscale.display_prefix as size_prefix',
            'sscale.display_suffix as size_suffix',
            'ssv.label_en as size_label_en',
            'ssv.label_ar as size_label_ar',
            'pcat.has_sizes',
            'product_colors.is_placeholder as color_is_placeholder',
          'sale_items.id',
          'sale_items.sale_id',
          'sale_items.sale_price',
          'product_variants.size_eu',
          'products.product_code',
          'products.model_name as product_name',
          'products.brand',
          'product_colors.color_name',
          'product_colors.hex_code',
          'product_colors.id as product_color_id',
          db.raw('CASE WHEN customer_return_items.id IS NOT NULL THEN true ELSE false END as is_returned'),
          db.raw(`(SELECT pci.image_url FROM product_color_images pci WHERE pci.product_color_id = product_colors.id ORDER BY pci.is_primary DESC, pci.created_at ASC LIMIT 1) as color_image_url`)
        );

      // Group items by sale_id
      const itemsBySale = {};
      for (const item of items) {
        if (!itemsBySale[item.sale_id]) itemsBySale[item.sale_id] = [];
        itemsBySale[item.sale_id].push(item);
      }
      for (const sale of customer.sales) {
        sale.items = itemsBySale[sale.id] || [];
      }
    }

    return customer;
  }

  async searchByPhone(phone) {
    const safePhone = phone.replace(/[%_\\]/g, '\\$&');
    return db('customers').where('phone', 'ilike', `%${safePhone}%`).limit(10);
  }

  async create(data) {
    const existing = await db('customers').where('phone', data.phone).first();
    if (existing) throw new AppError('Customer with this phone already exists', 409);

    const safeData = { id: generateUUID() };
    if (data.phone !== undefined) safeData.phone = data.phone;
    if (data.name !== undefined) safeData.name = data.name;
    if (data.notes !== undefined) safeData.notes = data.notes;

    const [customer] = await db('customers')
      .insert(safeData)
      .returning('*');
    return customer;
  }

  async update(id, data) {
    const safeData = { updated_at: new Date() };
    if (data.phone !== undefined) safeData.phone = data.phone;
    if (data.name !== undefined) safeData.name = data.name;
    if (data.notes !== undefined) safeData.notes = data.notes;

    const [customer] = await db('customers')
      .where('id', id).update(safeData).returning('*');
    if (!customer) throw new AppError('Customer not found', 404);
    return customer;
  }

  async delete(id) {
    const salesCount = await db('sales').whereNull('sales.voided_at').where('customer_id', id).count('id as count').first();
    if (parseInt(salesCount.count) > 0) {
      throw new AppError('Cannot delete customer with existing sales. Edit their info instead.', 400);
    }
    const count = await db('customers').where('id', id).del();
    if (!count) throw new AppError('Customer not found', 404);
  }
}

module.exports = new CustomersService();
