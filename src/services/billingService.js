// src/services/billingService.js
// -----------------------------------------------------------------------------
// Cobros y suscripciones con Stripe. Una suscripcion de Stripe puede cubrir varias
// tools; en la tabla `subscriptions` queda una fila por (organization_id, tool).
// -----------------------------------------------------------------------------
import Stripe from 'stripe';
import pool from '../db/index.js';
import { validOrganizationId } from '../auth/event-organization.js';

// Catalogo de productos (Stripe Sandbox). Clave = id corto de la tool.
export const TOOL_PRODUCTS = Object.freeze({
  cpa: 'prod_VleseqWX4ljqT3',
  tpp: 'prod_Vleu6OIQpR3l7e',
  gk: 'prod_VliYT4mjFHep3A',
  dba: 'prod_VliaR1tMIUuuW3',
  af: 'prod_VlibinwgIUl4Vj',
  ipq: 'prod_Vlibu4yphk8Fyh',
  mdr: 'prod_VlicQvJkMBS9x1',
  rap: 'prod_VlidFBbu3ZrZRE',
  ccc: 'prod_Vliei2BEaPKfa1',
  rdp: 'prod_VlifSDjkO3suJZ',
  mnc: 'prod_VligaobSrl6uSX',
  g8r: 'prod_VlihaB2Gk5nvvD',
  ccp: 'prod_VliiddfWctLHTd',
  mps: 'prod_VlijaD1pW7WAWW',
  rma: 'prod_Vlil5IorF3RsOp',
  cqm: 'prod_Vlil4OJc30jXXe'
});

export const CHECKOUT_SUCCESS_URL =
  process.env.CHECKOUT_SUCCESS_URL || 'https://orcalabs.mx/success?session_id={CHECKOUT_SESSION_ID}';
export const CHECKOUT_CANCEL_URL = process.env.CHECKOUT_CANCEL_URL || 'https://orcalabs.mx';

let stripeClient = null;
export function stripe () {
  if (!stripeClient) {
    if (!process.env.STRIPE_SECRET_KEY) {
      const err = new Error('STRIPE_SECRET_KEY no configurada');
      err.status = 500;
      throw err;
    }
    stripeClient = new Stripe(process.env.STRIPE_SECRET_KEY);
  }
  return stripeClient;
}

// Precio por defecto activo de cada producto.
export async function resolvePrices (tools) {
  return Promise.all(tools.map(async (tool) => {
    const product = await stripe().products.retrieve(TOOL_PRODUCTS[tool], { expand: ['default_price'] });
    const price = product.default_price;
    if (!product.active || !price || typeof price === 'string' || !price.active) {
      const err = new Error(`El producto de "${tool}" no tiene un precio por defecto activo`);
      err.status = 409;
      throw err;
    }
    return price.id;
  }));
}

export async function createCheckoutSession ({ organizationId, tools, userId }) {
  const prices = await resolvePrices(tools);
  return stripe().checkout.sessions.create({
    mode: 'subscription',
    line_items: prices.map((price) => ({ price, quantity: 1 })),
    metadata: { organization_id: organizationId, tools: tools.join(',') },
    // Se copia a la suscripcion para poder reconciliar desde el dashboard de Stripe.
    subscription_data: { metadata: { organization_id: organizationId, tools: tools.join(',') } },
    client_reference_id: userId,
    success_url: CHECKOUT_SUCCESS_URL,
    cancel_url: CHECKOUT_CANCEL_URL
  });
}

// En API versions recientes (>= 2025-03-31) current_period_end vive en los items.
function periodEnd (subscription) {
  const ts = subscription.current_period_end ??
    subscription.items?.data?.reduce((max, item) => Math.max(max, item.current_period_end || 0), 0);
  return ts ? new Date(ts * 1000) : null;
}

function idOf (value) {
  return value && typeof value === 'object' ? value.id : value || null;
}

// Igual: invoice.subscription se movio a invoice.parent.subscription_details.
function invoiceSubscriptionId (invoice) {
  return idOf(invoice.subscription) ||
    idOf(invoice.parent?.subscription_details?.subscription) ||
    idOf(invoice.lines?.data?.find((l) => l.parent?.subscription_item_details?.subscription)
      ?.parent.subscription_item_details.subscription);
}

async function onCheckoutCompleted (session) {
  const organizationId = session.metadata?.organization_id;
  const tools = (session.metadata?.tools || '').split(',').map((t) => t.trim()).filter(Boolean);
  const subscriptionId = idOf(session.subscription);
  if (!validOrganizationId(organizationId) || tools.length === 0 || !subscriptionId) {
    console.warn('[billing] checkout.session.completed sin metadata/suscripcion; se ignora', session.id);
    return;
  }
  if (session.payment_status !== 'paid') return;
  await withSubscriptionLock(subscriptionId, async client => {
    const subscription = await stripe().subscriptions.retrieve(subscriptionId, { expand: ['latest_invoice'] });
    const end = periodEnd(subscription);
    if (subscription.metadata?.organization_id !== organizationId || currentBillingStatus(subscription) !== 'active' || !end) return;
    const customerId = idOf(session.customer) || idOf(subscription.customer);
    for (const tool of tools) {
      if (!Object.hasOwn(TOOL_PRODUCTS, tool)) continue;
      await client.query(
        `INSERT INTO subscriptions
           (organization_id, tool_name, stripe_customer_id, stripe_subscription_id, status, current_period_end, stripe_subscription_created, updated_at)
         VALUES ($1, $2, $3, $4, 'active', $5, $6, NOW())
         ON CONFLICT (organization_id, tool_name) DO UPDATE SET
           stripe_customer_id     = EXCLUDED.stripe_customer_id,
           stripe_subscription_id = EXCLUDED.stripe_subscription_id,
           status                 = 'active',
           current_period_end     = EXCLUDED.current_period_end,
           stripe_subscription_created = EXCLUDED.stripe_subscription_created,
           updated_at             = NOW()
         WHERE subscriptions.organization_id = $1
           AND (subscriptions.stripe_subscription_created IS NULL
             OR subscriptions.stripe_subscription_created <= EXCLUDED.stripe_subscription_created)`,
        [organizationId, tool, customerId, subscriptionId, end, subscription.created]
      );
    }
  });
}

async function withSubscriptionLock (subscriptionId, apply) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [subscriptionId]);
    await apply(client);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export function currentBillingStatus (subscription) {
  if (subscription.status !== 'active') return subscription.status;
  if (subscription.latest_invoice?.status === 'paid') return 'active';
  return subscription.latest_invoice?.attempted ? 'past_due' : null;
}

async function reconcileSubscription (subscriptionId) {
  if (!subscriptionId) return;
  await withSubscriptionLock(subscriptionId, async client => {
    // Stripe can deliver webhooks out of order. Resolve the current subscription
    // and latest invoice inside the lock before changing the entitlement.
    const subscription = await stripe().subscriptions.retrieve(subscriptionId, { expand: ['latest_invoice'] });
    const organizationId = subscription.metadata?.organization_id;
    const status = currentBillingStatus(subscription);
    if (!validOrganizationId(organizationId) || !status) return;
    await client.query(
      `UPDATE subscriptions SET status = $3, current_period_end = $4, updated_at = NOW()
        WHERE organization_id = $1 AND stripe_subscription_id = $2`,
      [organizationId, subscriptionId, status, periodEnd(subscription)]
    );
  });
}

export async function handleStripeEvent (event) {
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
      return onCheckoutCompleted(event.data.object);
    case 'invoice.paid':
    case 'invoice.payment_failed':
      return reconcileSubscription(invoiceSubscriptionId(event.data.object));
    case 'customer.subscription.deleted':
      return reconcileSubscription(event.data.object.id);
    default:
      return undefined;
  }
}

export async function listSubscriptions (organizationId) {
  const { rows } = await pool.query(
    `SELECT organization_id, tool_name, status, current_period_end, updated_at
       FROM subscriptions WHERE organization_id = $1 ORDER BY tool_name`,
    [organizationId]
  );
  return rows;
}
