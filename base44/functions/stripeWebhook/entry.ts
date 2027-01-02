import { createClientFromRequest } from 'npm:@base44/sdk@0.8.31';
import Stripe from 'npm:stripe@17.5.0';

function getTierSettings(tier) {
  switch (tier) {
    case 'professional':
      return { alert_sending_enabled: true, alert_incidents_included: 3, max_first_aid_kits: 20, max_members: 100 };
    case 'enterprise':
      return { alert_sending_enabled: true, alert_incidents_included: -1, max_first_aid_kits: 9999, max_members: 9999 };
    default:
      return { alert_sending_enabled: false, alert_incidents_included: 0, max_first_aid_kits: 5, max_members: 25 };
  }
}

Deno.serve(async (req) => {
    try {
        const base44 = createClientFromRequest(req);
        const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY'));
        const webhookSecret = Deno.env.get('STRIPE_WEBHOOK_SECRET');

        const body = await req.text();
        const sig = req.headers.get('stripe-signature');

        if (!webhookSecret) {
            return Response.json({ error: 'Webhook secret not configured' }, { status: 500 });
        }
        if (!sig) {
            return Response.json({ error: 'Missing stripe-signature header' }, { status: 400 });
        }
        const event = await stripe.webhooks.constructEventAsync(body, sig, webhookSecret);

        const { type, data } = event;

        // Base44's own self-test charge is not a customer order. Ignoring it here keeps a
        // test payment from ever creating a donation or a business subscription.
        const isSelfTestCheckout =
            (type === 'checkout.session.completed' || type === 'checkout.session.async_payment_succeeded') &&
            data?.object?.metadata?.base44_test_checkout === 'true';
        if (isSelfTestCheckout) {
            return Response.json({ received: true, ignored: 'base44_test_checkout' });
        }

        // Helper: find or create BusinessSubscription by stripe customer/subscription IDs
        const syncSubscription = async (stripeSubId, stripeCustomerId, status, tierOverride) => {
            const subs = await base44.asServiceRole.entities.BusinessSubscription.filter({
                stripe_subscription_id: stripeSubId,
            });

            // Map Stripe status → our status enum
            const statusMap = {
                active: 'active',
                trialing: 'trialing',
                past_due: 'past_due',
                canceled: 'cancelled',
                unpaid: 'past_due',
                incomplete: 'trialing',
                incomplete_expired: 'cancelled',
            };
            const mappedStatus = statusMap[status] || 'trialing';

            if (subs.length > 0) {
                const tierSettings = tierOverride ? getTierSettings(tierOverride) : {};
                await base44.asServiceRole.entities.BusinessSubscription.update(subs[0].id, {
                    status: mappedStatus,
                    stripe_subscription_id: stripeSubId,
                    stripe_customer_id: stripeCustomerId,
                    ...(tierOverride ? { tier: tierOverride, ...tierSettings } : {}),
                });
            }
        };

        if (type === 'customer.subscription.created' || type === 'customer.subscription.updated') {
            const sub = data.object;
            // Determine tier from product metadata if available
            let tier = null;
            if (sub.items?.data?.length > 0) {
                const priceId = sub.items.data[0].price.id;
                const price = await stripe.prices.retrieve(priceId, { expand: ['product'] });
                tier = price.product?.metadata?.tier || null;
            }
            await syncSubscription(sub.id, sub.customer, sub.status, tier);
        }

        if (type === 'customer.subscription.deleted') {
            const sub = data.object;
            await syncSubscription(sub.id, sub.customer, 'canceled', null);
        }

        if (type === 'checkout.session.completed') {
            const session = data.object;
            // One-time donation — record it
            if (session.mode === 'payment' && session.metadata?.donation === 'true') {
                await base44.asServiceRole.entities.Donation.create({
                    amount_cents: session.amount_total || 0,
                    donor_email: session.customer_email || '',
                    donor_name: session.metadata?.donor_name || '',
                    stripe_checkout_session_id: session.id,
                    stripe_payment_intent_id: session.payment_intent || '',
                });
            }
            if (session.mode === 'subscription' && session.subscription) {
                const sub = await stripe.subscriptions.retrieve(session.subscription, {
                    expand: ['items.data.price.product'],
                });
                const tier = sub.items?.data?.[0]?.price?.product?.metadata?.tier || null;
                const userEmail = session.customer_email || session.metadata?.user_email;

                // Try to find existing BusinessSubscription for this user
                const existing = await base44.asServiceRole.entities.BusinessSubscription.filter({
                    owner_email: userEmail,
                });
                if (existing.length > 0) {
                    const tierSettings = tier ? getTierSettings(tier) : {};
                    await base44.asServiceRole.entities.BusinessSubscription.update(existing[0].id, {
                        status: sub.status === 'trialing' ? 'trialing' : 'active',
                        stripe_subscription_id: sub.id,
                        stripe_customer_id: sub.customer,
                        ...(tier ? { tier, ...tierSettings } : {}),
                        current_period_start: new Date(sub.current_period_start * 1000).toISOString(),
                        current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
                    });
                } else if (userEmail) {
                    const finalTier = tier || 'basic';
                    const tierSettings = getTierSettings(finalTier);
                    await base44.asServiceRole.entities.BusinessSubscription.create({
                        owner_email: userEmail,
                        organization_name: session.metadata?.organization_name || userEmail,
                        status: sub.status === 'trialing' ? 'trialing' : 'active',
                        tier: finalTier,
                        stripe_subscription_id: sub.id,
                        stripe_customer_id: sub.customer,
                        current_period_start: new Date(sub.current_period_start * 1000).toISOString(),
                        current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
                        ...tierSettings,
                    });
                }
            }
        }

        return Response.json({ received: true });
    } catch (error) {
        console.error('stripeWebhook error:', error);
        return Response.json({ error: error.message }, { status: 400 });
    }
});