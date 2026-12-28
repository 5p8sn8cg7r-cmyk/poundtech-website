import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const cors = {
  "Access-Control-Allow-Origin": "https://poundtech.co.za",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-review-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c] || c));
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return json({ error: "Server configuration missing" }, 500);

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const { data: expected, error: secretError } = await admin.rpc("get_review_automation_token");
  const supplied = req.headers.get("x-review-token") || "";
  if (secretError || !expected || supplied.length < 32 || supplied !== String(expected)) {
    return json({ error: "Unauthorized" }, 401);
  }

  const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data: paidOrders, error: ordersError } = await admin
    .from("orders")
    .select("id,order_number,customer_name,email,paid_at,payment_status")
    .eq("payment_status", "Paid")
    .not("paid_at", "is", null)
    .lte("paid_at", new Date().toISOString())
    .order("paid_at", { ascending: true })
    .limit(1000);

  if (ordersError) {
    console.error("Review automation order lookup failed", ordersError.message);
    return json({ error: "Could not load eligible orders" }, 500);
  }

  const { data: deliveredRows, error: deliveryError } = await admin
    .from("order_deliveries")
    .select("order_id,status")
    .in("status", ["Delivered", "delivered", "Completed", "completed"]);
  const { data: supplierStatusRows, error: supplierStatusError } = await admin
    .from("supplier_order_statuses")
    .select("order_id,status")
    .in("status", ["Delivered", "delivered", "Completed", "completed"]);

  if (deliveryError || supplierStatusError) {
    console.error("Review automation delivery lookup failed", deliveryError?.message || supplierStatusError?.message);
    return json({ error: "Could not load delivery statuses" }, 500);
  }

  const delivered = new Set([
    ...(deliveredRows || []).map((r: any) => String(r.order_id)),
    ...(supplierStatusRows || []).map((r: any) => String(r.order_id))
  ]);
  const eligible = (paidOrders || []).filter((o: any) =>
    new Date(o.paid_at).getTime() <= Date.parse(cutoff) || delivered.has(String(o.id))
  );

  let queued = 0;
  let skipped = 0;
  let failed = 0;

  for (const order of eligible) {
    if (!order.email || !String(order.email).includes("@")) { skipped++; continue; }

    const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
    const token = Array.from(tokenBytes).map((b) => b.toString(16).padStart(2, "0")).join("");
    const tokenHash = await sha256(token);
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    const { data: invite, error: inviteError } = await admin
      .from("review_invites")
      .insert({ order_id: order.id, token_hash: tokenHash, expires_at: expiresAt })
      .select("id")
      .single();

    if (inviteError) {
      if (inviteError.code === "23505") { skipped++; continue; }
      console.error("Could not create review invite", order.id, inviteError.message);
      failed++;
      continue;
    }

    const customerName = escapeHtml(String(order.customer_name || "there").split(" ")[0]);
    const link = "https://poundtech.co.za/review.html?token=" + encodeURIComponent(token);
    const subject = "How was your PoundTech order?";
    const html = `
      <h2 style="margin:0 0 12px;color:#d00000;">How did we do?</h2>
      <p>Hi ${customerName},</p>
      <p>Thank you for shopping with PoundTech. We'd appreciate a quick review of the items in order <strong>${escapeHtml(order.order_number)}</strong>.</p>
      <p>Your private review link lets you rate each item and share a comment. Reviews are checked by our team before they appear publicly.</p>
      <p style="text-align:center;margin:24px 0;">
        <a href="${link}" style="display:inline-block;background:#e00000;color:#fff;padding:13px 22px;border-radius:7px;text-decoration:none;font-weight:bold;">Review my order</a>
      </p>
      <p style="font-size:13px;color:#666;">This one-time link expires in 30 days and can only be used once.</p>
      <p>Thank you,<br><strong>The PoundTech Team</strong></p>`;

    const { error: emailError } = await admin.from("email_outbox").insert({
      event_type: "review_request",
      entity_type: "raw_email",
      entity_id: invite.id,
      recipient_type: "customer",
      recipient_email: order.email,
      recipient_name: order.customer_name || "Customer",
      payload: { subject, html },
      dedupe_key: "review-invite:" + order.id,
      status: "Pending",
      scheduled_at: new Date().toISOString(),
    });

    if (emailError) {
      console.error("Could not queue review email", order.id, emailError.message);
      await admin.from("review_invites").delete().eq("id", invite.id);
      failed++;
      continue;
    }

    await admin.from("review_invites").update({ sent_at: new Date().toISOString() }).eq("id", invite.id);
    queued++;
  }

  return json({ eligible: eligible.length, queued, skipped, failed });
});
