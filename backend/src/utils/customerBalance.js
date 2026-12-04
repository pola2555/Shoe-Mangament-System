const { applyStoreScope } = require('./storeScope');

/**
 * The single definition of what a customer owes.
 *
 *   due (per sale) = final_amount - payments taken against it
 *   outstanding    = the sum of that across sales still short
 *
 * REFUNDS ARE NOT SUBTRACTED, AND THAT IS DELIBERATE. A customer return is paid out
 * — it carries a `refund_method` and a cash one comes out of the open shift's drawer —
 * so the customer has already had that value back in money. Someone who took 1,000 on
 * account and returned 400 holds 600 of goods and 400 in cash, and still owes 1,000.
 * Subtracting the refund as well would hand them the 400 twice.
 *
 * Voided sales are excluded everywhere: a sale that did not happen is not a debt.
 *
 * This lives in one place because the supplier side taught the lesson first — three
 * call sites computed a supplier's balance three different ways and the suppliers page
 * and the financial report quoted different debt for the same supplier (see
 * supplierBalance.js). The customer figure is now on the POS and on the customer
 * profile, which is exactly how that starts.
 */

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * The per-sale "paid" column, as a correlated subquery.
 *
 * A subquery rather than a join to sale_payments: a sale settled in three instalments
 * is three payment rows, and joining them would multiply the sale's own figures by
 * three before anything got summed.
 */
function paidSelect(db) {
  return db.raw(
    'COALESCE((SELECT SUM(amount) FROM sale_payments sp WHERE sp.sale_id = sales.id), 0) as paid'
  );
}

/**
 * Turn rows carrying `final_amount` and `paid` into per-sale dues and a total.
 *
 * Takes rows rather than running its own query so a caller that has already selected
 * the sales (the customer profile lists them anyway) does not fetch them twice, and
 * cannot drift from this arithmetic by doing its own.
 *
 * The 0.01 floor keeps a sale that is short by a rounding artefact out of the "owes"
 * list — being chased for a third of a piastre is worse than letting it go.
 */
function summariseSales(rows) {
  const sales = (rows || []).map((r) => {
    const final = round2(r.final_amount);
    const paid = round2(r.paid);
    return { ...r, final_amount: final, paid, due: round2(final - paid) };
  });
  const unpaid = sales.filter((s) => s.due > 0.01);
  return {
    outstanding: round2(unpaid.reduce((n, s) => n + s.due, 0)),
    unpaid_count: unpaid.length,
    unpaid_sales: unpaid,
    sales,
  };
}

/**
 * Everything one customer owes, optionally limited to the stores the caller may see.
 *
 * @param {import('knex')} db
 * @param {string} customerId
 * @param {{store_id?: string, store_ids?: string[]}} [scope] - omit for every store
 */
async function customerBalance(db, customerId, scope) {
  const query = db('sales')
    .leftJoin('stores', 'stores.id', 'sales.store_id')
    .where('sales.customer_id', customerId)
    .whereNull('sales.voided_at')
    .select(
      'sales.id', 'sales.sale_number', 'sales.created_at', 'sales.final_amount',
      'sales.refunded_amount', 'stores.name as store_name',
      paidSelect(db)
    )
    .orderBy('sales.created_at', 'desc');

  if (scope) applyStoreScope(query, 'sales.store_id', scope);

  return summariseSales(await query);
}

/*
 * The per-sale shortfall, as SQL.
 *
 * `sales.final_amount - (payments taken against it)`, written against whatever alias the
 * surrounding query gave the sales table. Kept as a string rather than a knex fragment
 * because it is needed twice in the same statement — once to sum, once to filter — and
 * the two must be the same expression or a sale could be counted but not filtered.
 */
const dueExpr = (sales) =>
  `${sales}.final_amount - (SELECT COALESCE(SUM(sp.amount), 0) FROM sale_payments sp WHERE sp.sale_id = ${sales}.id)`;

/**
 * What one customer owes, as a column on a list of customers.
 *
 * A correlated subquery so the customers page stays one query. The obvious alternative
 * — fetch the page, then ask for each customer's balance — is fifty round trips per
 * page, and it is the kind of thing that looks fine on a test database with nine
 * customers.
 *
 * Only sales that are actually SHORT are summed. Without that filter an overpaid sale
 * would quietly cancel out a real debt elsewhere and report someone as settled.
 *
 * Correlates against `customers.id`, so the query must select FROM customers.
 */
function outstandingSelect(db) {
  const due = dueExpr('s');
  return db.raw(`COALESCE((
    SELECT SUM(${due})
    FROM sales s
    WHERE s.customer_id = customers.id
      AND s.voided_at IS NULL
      AND ${due} > 0.01
  ), 0) as outstanding`);
}

/**
 * Everything every customer owes the shop, for the dashboard.
 *
 * Current state, deliberately NOT bounded by the report's date range: a debt from March
 * is still owed in December, and a figure that shrank whenever you narrowed the window
 * would be worse than no figure. The sibling "outstanding loans" metric treats its own
 * total the same way.
 *
 * Walk-ins are excluded. The till refuses to sell one anything on credit — there is
 * nobody to chase — so a walk-in balance could only be historical, and it is not "owed
 * by customers" in the sense the label claims.
 *
 * Returns a knex builder, so the caller applies its own store scope.
 */
function totalOutstandingQuery(db) {
  const due = dueExpr('sales');
  return db('sales')
    .whereNull('sales.voided_at')
    .whereNotNull('sales.customer_id')
    .whereRaw(`${due} > 0.01`)
    .select(db.raw(`COALESCE(SUM(${due}), 0) as total`));
}

module.exports = {
  customerBalance, summariseSales, paidSelect, outstandingSelect, totalOutstandingQuery,
};
