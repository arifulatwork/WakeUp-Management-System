import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePerm, currentSession } from "@/lib/guard";
import { can } from "@/lib/permissions";
import { logAudit } from "@/lib/audit";

// GET /api/workers/:id — read current role fresh from the DB.
// Pages call this on every load instead of trusting a cached role,
// so a Super Admin change takes effect the moment the person reloads —
// no re-onboarding, no redeploy.
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const worker = await db.worker.findUnique({ where: { id: params.id } });
  if (!worker) return NextResponse.json({ error: "not found" }, { status: 404 });
  const { passwordHash, ...safe } = worker;
  return NextResponse.json(safe);
}

// PATCH /api/workers/:id — Super Admin reassigns a role, and/or sets
// login credentials when promoting someone to manager/coordinator/admin.
// Body: { role?, username?, password? }
//
// Requires a valid admin session cookie — this is the fix for the
// earlier gap where anyone could call this endpoint and self-promote.
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const body = await req.json();
  const { role, username, password, language } = body;

  // A person changing their own display language needs no admin rights —
  // it's the only field that can be changed without an admin session.
  const LANGS = ["en", "pt", "es", "fr", "it", "uk", "pl"];
  const languageOnly = Object.keys(body).length === 1 && !!language;
  if (languageOnly) {
    if (!LANGS.includes(language)) {
      return NextResponse.json({ error: "invalid language" }, { status: 400 });
    }
    // Your own language only (an admin may change anyone's).
    const me = await currentSession(req);
    if (!me) return NextResponse.json({ error: "sign in required" }, { status: 401 });
    if (me.workerId !== params.id && !can(me.role, "staff.manage")) {
      return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }
    const w = await db.worker.update({ where: { id: params.id }, data: { language } });
    return NextResponse.json({ id: w.id, language: w.language });
  }

  const g = await requirePerm(req, "staff.manage");
  if (g.error) return g.error;
  const session = g.session;

  // Nobody can strip their own Super Admin rights (that could leave nobody in charge).
  if (role && params.id === session.workerId && role !== "admin") {
    return NextResponse.json({ error: "you cannot remove your own Super Admin rights" }, { status: 400 });
  }

  const data: Record<string, unknown> = {};
  if (language) {
    if (!LANGS.includes(language)) return NextResponse.json({ error: "invalid language" }, { status: 400 });
    data.language = language;
  }
  if (body.name !== undefined) {
    if (!String(body.name).trim()) return NextResponse.json({ error: "name required" }, { status: 400 });
    data.name = String(body.name).trim();
  }
  if (body.area !== undefined) {
    if (body.area !== "CLEANING" && body.area !== "MAINTENANCE") {
      return NextResponse.json({ error: "invalid area" }, { status: 400 });
    }
    data.area = body.area;
  }

  let deactivated = false;
  if (body.active !== undefined) {
    if (typeof body.active !== "boolean") return NextResponse.json({ error: "invalid status" }, { status: 400 });
    if (!body.active && params.id === session.workerId) {
      return NextResponse.json({ error: "you cannot make your own account inactive" }, { status: 400 });
    }
    data.active = body.active;
    deactivated = body.active === false;
  }

  if (role) {
    const allowed = ["worker", "manager", "coordinator", "admin", "supplier"]; // students are never made here: they join with a group code
    if (!allowed.includes(role)) {
      return NextResponse.json({ error: "invalid role" }, { status: 400 });
    }
    data.role = role;
  }
  if (username) {
    const uname = String(username).trim().toLowerCase();
    const taken = await db.worker.findUnique({ where: { username: uname } });
    if (taken && taken.id !== params.id) return NextResponse.json({ error: "username already taken" }, { status: 409 });
    data.username = uname;
  }
  if (password && String(password).length < 8) {
    return NextResponse.json({ error: "password must be at least 8 characters" }, { status: 400 });
  }
  if (password) {
    const bcrypt = (await import("bcryptjs")).default;
    data.passwordHash = await bcrypt.hash(password, 10);
  }

  const before = await db.worker.findUnique({ where: { id: params.id } });
  const worker = await db.worker.update({ where: { id: params.id }, data });
  if (deactivated && before?.active !== false) {
    // No longer working here: jobs that are still open go back to "unassigned" and phone alerts stop.
    // Finished work keeps their name (history is untouched).
    await db.cleaningTask.updateMany({ where: { assignedWorkerId: params.id, status: { in: ["SCHEDULED", "ASSIGNED", "IN_PROGRESS", "ON_HOLD"] } }, data: { assignedWorkerId: null } });
    await db.maintenanceTicket.updateMany({ where: { assignedWorkerId: params.id, status: { in: ["OPEN", "ACCEPTED", "IN_PROGRESS"] } }, data: { assignedWorkerId: null } });
    await db.pushSubscription.deleteMany({ where: { workerId: params.id } });
  }
  // Names of changed fields only — never the password itself.
  const changed = Object.keys(data).map((k) => (k === "passwordHash" ? "password" : k === "area" ? "team" : k === "active" ? "status" : k)).join(",") || "—";
  if (body.active !== undefined && before?.active !== body.active) {
    await logAudit(req, "staff", params.id, body.active ? "activate" : "deactivate",
      body.active ? "{name} set active again" : "{name} set inactive (no longer working here)", { name: worker.name });
  } else if (role && before?.role !== role) {
    await logAudit(req, "staff", params.id, "role", "{name}: role {from} → {to}; changed {fields}",
      { name: worker.name, from: before?.role ?? "worker", to: role, fields: changed });
  } else {
    await logAudit(req, "staff", params.id, "update", "{name}: changed {fields}", { name: worker.name, fields: changed });
  }
  // Don't leak the hash back to the client.
  const { passwordHash, ...safe } = worker;
  return NextResponse.json(safe);
}

// DELETE /api/workers/:id — Super Admin only. Their jobs go back to "unassigned".
// Refused ("has history", 409) if they have reported tickets / material requests / orders, since those
// records keep pointing at who raised them (audit trail) — set the person inactive instead.
// ?force=1 (Super Admin, i.e. the only role allowed here): delete anyway. Their tickets, material requests
// and student requests are deleted with them; orders they created stay and move to the Super Admin who deletes.
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await requirePerm(req, "staff.manage");
  if (g.error) return g.error;
  const session = g.session;
  if (session.workerId === params.id) {
    return NextResponse.json({ error: "you cannot delete your own account" }, { status: 400 });
  }
  const force = req.nextUrl.searchParams.get("force") === "1";
  const history =
    (await db.maintenanceTicket.count({ where: { reportedById: params.id } })) +
    (await db.materialRequest.count({ where: { requestedById: params.id } })) +
    (await db.order.count({ where: { createdById: params.id } })) +
    (await db.studentRequest.count({ where: { studentId: params.id } }));
  if (history > 0 && !force) {
    return NextResponse.json({ error: "has history" }, { status: 409 });
  }
  if (history > 0) {
    // Their reports and requests go; orders are kept (the group still needs its order record) under the Super Admin.
    await db.maintenanceTicket.deleteMany({ where: { reportedById: params.id } });
    await db.materialRequest.deleteMany({ where: { requestedById: params.id } });
    const reqs = await db.studentRequest.findMany({ where: { studentId: params.id }, select: { id: true } });
    for (const r of reqs) {
      await db.requestLine.deleteMany({ where: { requestId: r.id } });
      await db.studentRequest.delete({ where: { id: r.id } });
    }
    await db.order.updateMany({ where: { createdById: params.id }, data: { createdById: session.workerId } });
  }
  await db.cleaningTask.updateMany({ where: { assignedWorkerId: params.id }, data: { assignedWorkerId: null } });
  await db.cleaningTask.updateMany({ where: { completedByWorkerId: params.id }, data: { completedByWorkerId: null } });
  await db.maintenanceTicket.updateMany({ where: { assignedWorkerId: params.id }, data: { assignedWorkerId: null } });
  await db.group.updateMany({ where: { coordinatorId: params.id }, data: { coordinatorId: null } }); // their groups wait for a new coordinator
  await db.studentRequest.updateMany({ where: { decidedById: params.id }, data: { decidedById: null } });
  const gone = await db.worker.findUnique({ where: { id: params.id } });
  await db.worker.delete({ where: { id: params.id } });
  await logAudit(req, "staff", params.id, "delete",
    history > 0 ? "Removed staff member {name} together with {n} records" : "Removed staff member {name}",
    { name: gone?.name ?? params.id, n: history });
  return NextResponse.json({ ok: true });
}
