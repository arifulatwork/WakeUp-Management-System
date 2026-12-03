"use client";

import { useState } from "react";
import { api, saveError } from "@/lib/api";
import { LANGS, useI18n } from "@/lib/i18n";
import { Modal, Pills, FormFooter, ForceDeleteBox, S } from "@/components/ui";
import { useSession } from "@/lib/useSession";

export type EdStaff = { id: string; name: string; area: string; language?: string; role: string; username?: string | null; active?: boolean };

// Admin: add a staff member (with their login), or edit name / team / language / password, or remove them.
export default function StaffEditor({ worker, selfId, onClose, onSaved }: {
  worker?: EdStaff | null; selfId?: string; onClose: () => void; onSaved: () => void;
}) {
  const { tr, ev } = useI18n();
  const editing = !!worker;
  const [name, setName] = useState(worker?.name ?? "");
  const [area, setArea] = useState(worker?.area ?? "CLEANING");
  const [role, setRole] = useState("worker"); // new staff only; an existing person's role is changed in the staff table
  const [language, setLanguage] = useState(worker?.language ?? "pt");
  const [username, setUsername] = useState(worker?.username ?? "");
  const [password, setPassword] = useState("");
  const [active, setActive] = useState(worker?.active !== false); // inactive = no longer working here: no login, not offered for jobs, history kept
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [forceAsk, setForceAsk] = useState(false); // delete refused because of records: the Super Admin is offered the choice

  // Everyone signs in, so a new person needs a username and a password (min. 8 characters).
  // When editing, leave the password empty to keep the current one.
  const hasLogin = !!worker?.username;
  const pwOk = editing ? password === "" || password.length >= 8 : password.length >= 8;
  const userOk = !!username.trim();
  const isSuperAdmin = useSession()?.role === "admin"; // only the Super Admin reaches this editor, but the server decides
  const isSelf = !!worker && worker.id === selfId;

  async function save() {
    setSaving(true);
    setError("");
    try {
      if (editing) {
        await api(`/api/workers/${worker!.id}`, "PATCH", { name, area, language, ...(!isSelf && active !== (worker!.active !== false) ? { active } : {}) });
        if (password) await api("/api/auth/register", "POST", { workerId: worker!.id, username: username.trim(), password });
      } else {
        await api("/api/workers", "POST", { name: name.trim(), area, role, language, username: username.trim(), password });
      }
      onSaved();
    } catch (e: any) {
      setError(e?.message === "username already taken" ? tr("That username is already taken.") : saveError(e, tr));
      setSaving(false);
    }
  }

  async function remove(force = false) {
    setSaving(true);
    setError("");
    try {
      await api(`/api/workers/${worker!.id}${force ? "?force=1" : ""}`, "DELETE");
      onSaved();
    } catch (e: any) {
      if (e.message === "has history") {
        // Records exist: the Super Admin may delete anyway (or set the person inactive); the server refuses everyone else.
        if (isSuperAdmin) setForceAsk(true);
        else setError(tr("This person has reports on record, so they can't be deleted."));
      } else setError(saveError(e, tr));
      setSaving(false);
    }
  }

  // The safe alternative to deleting: keep every record, just stop the person from signing in / receiving jobs.
  async function setInactive() {
    setSaving(true);
    try {
      await api(`/api/workers/${worker!.id}`, "PATCH", { active: false });
      onSaved();
    } catch (e: any) {
      setError(saveError(e, tr));
      setSaving(false);
    }
  }

  return (
    <Modal title={editing ? tr("Edit staff") : tr("Add staff")} onClose={onClose}>
      <label style={S.label}>{tr("Name")}</label>
      <input style={S.input} value={name} onChange={(e) => setName(e.target.value)} />

      {!editing && (
        <>
          <label style={S.label}>{tr("Role")}</label>
          <select style={S.input} value={role} onChange={(e) => setRole(e.target.value)}>
            {["worker", "manager", "coordinator", "admin", "supplier"].map((r) => <option key={r} value={r}>{ev(r)}</option>)}
          </select>
        </>
      )}

      <label style={S.label}>{tr("Team")}</label>
      <Pills options={["CLEANING", "MAINTENANCE"]} value={area} onChange={setArea} label={ev} />

      <label style={S.label}>{tr("Language")}</label>
      <select style={S.input} value={language} onChange={(e) => setLanguage(e.target.value)}>
        {LANGS.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
      </select>

      <label style={S.label}>{tr("Username")}</label>
      <input style={S.input} value={username} onChange={(e) => setUsername(e.target.value)}
        disabled={hasLogin} autoCapitalize="none" autoCorrect="off" spellCheck={false} />

      <label style={S.label}>{editing ? tr("New password (leave empty to keep the current one)") : tr("Password")}</label>
      <input style={S.input} type="password" value={password} onChange={(e) => setPassword(e.target.value)}
        autoComplete="new-password" />
      <p style={{ fontSize: 11.5, color: "var(--ink-soft)", margin: "-6px 0 10px" }}>{tr("At least 8 characters.")}</p>

      {editing && !isSelf && (
        <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 14, fontSize: 13, cursor: "pointer" }}>
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          <span>
            {tr("Active staff member")}
            <span style={{ display: "block", fontSize: 11.5, color: "var(--ink-soft)" }}>
              {tr("Untick when this person no longer works here: they can't sign in and no new jobs go to them. Everything they did stays on record.")}
            </span>
          </span>
        </label>
      )}

      {forceAsk ? (
        <ForceDeleteBox saving={saving} onCancel={() => setForceAsk(false)}
          message={tr("This person has records (reports, requests or orders). Deleting them also deletes their reports and requests. Setting them inactive keeps everything.")}
          altLabel={active ? tr("Set inactive instead") : undefined} onAlt={active ? setInactive : undefined}
          forceLabel={tr("Delete anyway")} onForce={() => remove(true)} />
      ) : (
        <FormFooter saving={saving} canSave={!!name.trim() && userOk && pwOk} onSave={save} onClose={onClose}
          onDelete={editing && !isSelf ? () => remove(false) : undefined} error={error}
          confirmText={tr("Remove this person? Their jobs will become unassigned.")} />
      )}
    </Modal>
  );
}
