import { notifyOrderSent } from "@/lib/orderPush";
import { NextResponse } from "next/server";
import { randomInt } from "crypto";
import { db } from "@/lib/db";
import type { FullSession } from "@/lib/guard";
import { CODE_ALPHABET, CODE_LENGTH, MAX_QTY, MAX_QTY_TOTAL, Alternative, PRODUCT_LANGS, cleanCountry, dateKey, productInCountry } from "@/lib/ordering";
import { getOrdering } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { MEDIA_ENABLED } from "@/lib/features";
import { isValidPhoto } from "@/lib/photoValidation";
import { slimProduct } from "@/lib/mediaSlim";

// Server-side helpers shared by the ordering routes (groups, products, requests, orders).

export const jerr = (error: string, status = 400) => NextResponse.json({ error }, { status });

// A fresh, unused group code (8 characters from CODE_ALPHABET).
export async function newGroupCode(): Promise<string> {
  for (let i = 0; i < 20; i++) {
    let c = "";
    for (let j = 0; j < CODE_LENGTH; j++) c += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    if (!(await db.group.findUnique({ where: { accessCode: c } }))) return c;
  }
  throw new Error("could not make a unique group code");
}

// Which groups may this person see? admin/manager: all; coordinator: the ones they coordinate; student: their own.
export async function groupsFor(s: FullSession): Promise<any[]> {
  const include = { coordinator: true, house: true };
  if (s.role === "admin" || s.role === "manager") return db.group.findMany({ orderBy: { name: "asc" }, include });
  if (s.role === "coordinator") return db.group.findMany({ where: { coordinatorId: s.workerId }, orderBy: { name: "asc" }, include });
  if (s.role === "student" && s.groupId) {
    const g = await db.group.findUnique({ where: { id: s.groupId }, include });
    return g ? [g] : [];
  }
  return [];
}

// The countries of the groups a coordinator runs (a coordinator may manage the products of these countries only).
export async function coordinatorCountries(s: FullSession): Promise<string[]> {
  const list = (await groupsFor(s)).map((g: any) => g.country as string | null).filter((c): c is string => !!c);
  return Array.from(new Set(list));
}

// Admin, or the coordinator OF THIS group. (Managers only read.)
export async function canManageGroup(s: FullSession, groupId: string): Promise<boolean> {
  if (s.role === "admin") return true;
  if (s.role !== "coordinator") return false;
  const g = await db.group.findUnique({ where: { id: groupId } });
  return !!g && g.coordinatorId === s.workerId;
}

export async function requestsWithLines(requests: any[]) {
  if (!requests.length) return [];
  const lines = await db.requestLine.findMany({ where: { requestId: { in: requests.map((r) => r.id) } }, include: { product: true } });
  return requests.map((r) => ({ ...r, lines: lines.filter((l: any) => l.requestId === r.id).map((l: any) => ({ ...l, product: slimProduct(l.product) })) }));
}

export async function ordersWithLines(orders: any[]) {
  if (!orders.length) return [];
  const lines = await db.orderLine.findMany({ where: { orderId: { in: orders.map((o) => o.id) } }, include: { product: true } });
  return orders.map((o) => ({ ...o, lines: lines.filter((l: any) => l.orderId === o.id).map((l: any) => ({ ...l, product: slimProduct(l.product) })) }));
}

export const MAX_MEMBER_LIMIT = 200;

// The students of a group, oldest first (the order they joined in).
export async function groupStudents(groupId: string): Promise<any[]> {
  const rows = await db.worker.findMany({ where: { groupId } });
  return rows
    .filter((w: any) => w.role === "student")
    .sort((a: any, b: any) => +new Date(a.createdAt) - +new Date(b.createdAt));
}

// Clean the member limit sent by the coordinator: null/"" = no limit, otherwise a whole number 1..MAX_MEMBER_LIMIT.
export function cleanMemberLimit(v: unknown): { value?: number | null; error?: string } {
  if (v === null || v === "" || v === undefined) return { value: null };
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > MAX_MEMBER_LIMIT) return { error: `group size must be 1-${MAX_MEMBER_LIMIT}` };
  return { value: n };
}

// May this student still order? Only the first `memberLimit` students of the group count (extra ones, if any
// slipped in, are blocked). No limit set = everybody may.
export async function studentWithinLimit(group: any, studentId: string): Promise<boolean> {
  if (!group || group.memberLimit == null) return true;
  const students = await groupStudents(group.id);
  return students.slice(0, group.memberLimit).some((s: any) => s.id === studentId);
}

export class OrderLocked extends Error {}

// Put approved items into the group's order for that ordering day (created if needed).
// Only an OPEN order can still take items: once it was sent to the supplier it is closed.
export async function addToGroupOrder(groupId: string, orderDate: string, actorId: string, items: { productId: string; quantity: number; alternativeName?: string | null }[]) {
  let order = (await db.order.findMany({ where: { groupId, orderDate } })).find((o: any) => o.status !== "CANCELLED");
  if (order && order.status !== "OPEN") throw new OrderLocked();
  if (!order) order = await db.order.create({ data: { groupId, orderDate, createdById: actorId, status: "OPEN" } });
  const existing = await db.orderLine.findMany({ where: { orderId: order.id } });
  // A product with a group quantity (a pack) is ordered once for the group: two students asking for it do not double it.
  // Only per-student products (fruit) add up.
  const prods = await db.product.findMany({ where: { id: { in: items.map((i) => i.productId) } } });
  for (const it of items) {
    const alt = it.alternativeName ?? null;
    const same = existing.find((l: any) => l.productId === it.productId && (l.alternativeName ?? null) === alt);
    if (same) {
      const perStudent = !!prods.find((p: any) => p.id === it.productId)?.perStudent;
      same.quantity = perStudent ? Math.min(MAX_QTY_TOTAL, same.quantity + it.quantity) : Math.max(same.quantity, it.quantity);
      await db.orderLine.update({ where: { id: same.id }, data: { quantity: same.quantity } });
    } else {
      const row = await db.orderLine.create({ data: { orderId: order.id, productId: it.productId, quantity: it.quantity, alternativeName: alt } });
      existing.push(row);
    }
  }
  return order;
}

// Once the cut-off has passed, every OPEN order goes to the supplier by itself (no second confirmation).
// An order is left open only while it is empty or a student request for that day is still waiting for the
// coordinator: as soon as the last one is approved or rejected, the next call sends it.
// Called whenever the order list is loaded, so no scheduled job is needed.
export async function autoSendDueOrders() {
  try {
    const cfg = await getOrdering();
    const now = new Date();
    const [h, m] = cfg.cutoffTime.split(":").map(Number);
    const cut = new Date(now); cut.setHours(h, m, 0, 0);
    const today = dateKey(now);
    const open = await db.order.findMany({ where: { status: "OPEN" }, include: { group: true } });
    for (const o of open) {
      const due = o.orderDate < today || (o.orderDate === today && now >= cut);
      if (!due) continue;
      if (!(await db.orderLine.count({ where: { orderId: o.id } }))) continue;
      const waiting = await db.studentRequest.findMany({ where: { groupId: o.groupId, orderDate: o.orderDate, status: "PENDING" } });
      if (waiting.length) continue;
      await db.order.update({ where: { id: o.id }, data: { status: "APPROVED", approvedAt: new Date() } });
      await logAudit(null, "order", o.id, "submit", "Sent the order of {group} to the supplier", { group: o.group?.name ?? "" });
      notifyOrderSent(o, o.group?.name ?? "");
    }
  } catch (e) {
    console.error("[orders] automatic send failed", e); // never breaks loading the list
  }
}

// After the supplier marks a line: PENDING lines left -> PREPARING (or APPROVED if none done yet), none left -> PREPARED.
export async function refreshOrderStatus(orderId: string) {
  const order = await db.order.findUnique({ where: { id: orderId } });
  if (!order || !["APPROVED", "PREPARING", "PREPARED"].includes(order.status)) return order;
  const lines = await db.orderLine.findMany({ where: { orderId } });
  const pending = lines.filter((l: any) => l.status === "PENDING").length;
  const status = pending === 0 && lines.length ? "PREPARED" : pending < lines.length ? "PREPARING" : "APPROVED";
  if (status === order.status) return order;
  return db.order.update({ where: { id: orderId }, data: { status, preparedAt: status === "PREPARED" ? new Date() : null } });
}

// ---- product input ----
const str = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const qty = (v: unknown) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= 1 && n <= MAX_QTY ? n : null; };
export const intQty = qty;

export async function dietaryNames(): Promise<string[]> {
  return (await db.dietaryRequirement.findMany({})).map((d: any) => d.name as string);
}

// Validates a product body (create: everything; update: only the fields that were sent).
export async function cleanProduct(b: any, partial: boolean): Promise<{ data?: Record<string, any>; error?: string }> {
  const data: Record<string, any> = {};
  const has = (k: string) => !partial || b[k] !== undefined;
  if (has("name")) { const n = str(b.name, 80); if (!n) return { error: "name required" }; data.name = n; }
  if (has("category")) data.category = str(b.category, 40) || "General";
  if (has("unit")) data.unit = str(b.unit, 20) || "pcs";
  if (has("brand")) data.brand = str(b.brand, 60) || null;
  if (has("standardQty")) { const q = qty(b.standardQty ?? 1); if (q === null) return { error: `standard quantity must be 1-${MAX_QTY}` }; data.standardQty = q; }
  if (has("active")) data.active = b.active !== false;
  if (has("perStudent")) data.perStudent = b.perStudent === true;
  if (has("country")) {
    const raw = String(b.country ?? "").trim();
    if (raw && !cleanCountry(raw)) return { error: "invalid country" };
    data.country = raw ? cleanCountry(raw) : null;
    if (data.country) data.excludedCountries = []; // exceptions only make sense for "all countries"
  }
  if (has("excludedCountries") && !(data.country)) {
    const arr = Array.isArray(b.excludedCountries) ? b.excludedCountries : [];
    data.excludedCountries = Array.from(new Set(arr.map((c: unknown) => cleanCountry(c)).filter((c: string | null): c is string => !!c)));
  }
  if (has("names")) {
    const out: Record<string, string> = {};
    if (b.names && typeof b.names === "object") for (const l of PRODUCT_LANGS) { const n = str(b.names[l], 80); if (n) out[l] = n; }
    data.names = out;
  }
  if (MEDIA_ENABLED && has("photo")) {
    const v = b.photo || null;
    if (v !== null && !isValidPhoto(v)) return { error: "invalid photo (JPEG, PNG or WebP)" };
    data.photo = v;
  }
  const known = await dietaryNames();
  const tags = (v: unknown) => (Array.isArray(v) ? Array.from(new Set(v.map((x) => String(x))))  .filter((x) => known.includes(x)) : []);
  if (has("dietaryTags")) data.dietaryTags = tags(b.dietaryTags);
  if (has("alternatives")) {
    const arr = Array.isArray(b.alternatives) ? b.alternatives.slice(0, 12) : [];
    const out: Alternative[] = [];
    for (const a of arr) {
      const name = str(a?.name, 80);
      if (!name) continue;
      const id = String(a?.id ?? "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 30) || "a" + Math.random().toString(36).slice(2, 8);
      out.push({ id, name, brand: str(a?.brand, 60) || undefined, dietaryTags: tags(a?.dietaryTags) });
    }
    data.alternatives = out;
  }
  return { data };
}

// Validates [{ productId, quantity, alternativeId? }] for a coordinator-made order.
export async function cleanOrderLines(input: unknown, country?: string | null, rules: { allowExceptions: boolean; admin: boolean } = { allowExceptions: true, admin: true }): Promise<{ lines?: { productId: string; quantity: number; alternativeName: string | null; standardQty: number; exceptionReason: string | null }[]; error?: string }> {
  if (!Array.isArray(input) || !input.length) return { error: "choose at least one product" };
  if (input.length > 80) return { error: "too many products" };
  const products = await db.product.findMany({});
  const seen = new Set<string>();
  const lines = [];
  for (const l of input) {
    const p = products.find((x: any) => x.id === l?.productId && x.active && productInCountry(x, country));
    if (!p) return { error: "product not available" };
    const alt = l.alternativeId ? ((p.alternatives ?? []) as any[]).find((a) => a.id === l.alternativeId) : null;
    if (l.alternativeId && !alt) return { error: "alternative not found" };
    const key = p.id + "|" + (alt?.id ?? "");
    if (seen.has(key)) return { error: "each product only once" };
    seen.add(key);
    const quantity = Math.floor(Number(l.quantity));
    // a group quantity is limited like student requests (1-9999); a per-student product scales with the group size
    if (!Number.isFinite(quantity) || quantity < 1 || quantity > (p.perStudent ? MAX_QTY_TOTAL : MAX_QTY)) return { error: "invalid quantity" };
    // A group quantity that differs from the standard one is an exception: it needs a reason (and the admin must allow exceptions).
    const exception = !p.perStudent && quantity !== p.standardQty;
    const reason = String(l.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    if (exception && !rules.allowExceptions && !rules.admin) return { error: "quantity must be the standard quantity" };
    if (exception && reason.length < 3) return { error: "reason required" };
    lines.push({ productId: p.id, quantity, alternativeName: alt ? `${alt.name}${alt.brand ? ` (${alt.brand})` : ""}` : null, standardQty: p.standardQty, exceptionReason: exception ? reason : null });
  }
  return { lines };
}

