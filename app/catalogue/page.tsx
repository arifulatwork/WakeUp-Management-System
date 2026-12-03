"use client";

import { Fragment, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import PanelShell, { PanelCard, StatCard, StatGrid } from "@/components/PanelShell";
import PanelTabs, { useHashTab } from "@/components/PanelTabs";
import { LoadError, SkeletonRows } from "@/components/PanelKit";
import { api, saveError } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useCan } from "@/lib/useSession";
import { useLiveRefresh } from "@/lib/useLiveRefresh";
import { useStages, useStagesAdvance } from "@/lib/useStagedLoad";
import { Pills, S } from "@/components/ui";
import { FOOD_CATEGORIES, OrderingConfig, WEEKDAYS, categoryOf, countryName, countryOptions } from "@/lib/ordering";
import { CountrySelect, Info, Pill, Product, ProductThumb, td, th, useJson } from "@/components/ordering/common";
import { Pager, norm } from "@/components/ordering/Pager";

const PRODUCTS_PER_PAGE = 15;
// One tab per section. Only the open tab loads its data (NEEDS), so the screen no longer asks the server
// for products, rules, dietary requirements and the report at the same moment. The open tab is kept in
// the address (#rules).
const TABS = ["products", "categories", "rules", "dietary", "reports"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = { products: "Products", categories: "Categories", rules: "Ordering rules", dietary: "Dietary requirements", reports: "Reports & history" };
type Res = "info" | "products" | "categories" | "dietary" | "report" | "groups";
const NEEDS: Record<Tab, Res[]> = { products: ["products", "categories"], categories: ["categories", "products"], rules: ["info"], dietary: ["dietary"], reports: ["report"] };

type Report = {
  totals: { orders: number; units: number; requests: number }; byStatus: Record<string, number>;
  groups: { group: string; orders: number; delivered: number; units: number }[];
  products: { product: string; unit: string; ordered: number; prepared: number; missing: number }[];
  history: { id: string; group: string; orderDate: string; status: string; units: number }[];
};

// CATALOGUE & ORDERING — the administrator manages products, quantities, brands/alternatives, dietary requirements and the
// ordering workflow. Managers see the same screen read-only, plus the reports.
export default function CataloguePage() {
  const { tr, locale } = useI18n();
  const canEdit = useCan("catalogue.manage");
  const canConfigure = useCan("ordering.configure");
  const canProducts = useCan("catalogue.products");   // admin, or a coordinator (only for the countries of their own groups)
  const canReports = useCan("reports.read");
  const [tab, chooseTab] = useHashTab<Tab>(TABS, "products");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  // Coordinators may edit only the products of their own groups' countries, so for them the group list is needed
  // too (it loads right after the open tab's list). The dietary list is needed by the product pop-up.
  const needsGroups = !canEdit && canProducts;
  const want: Res[] = tab === "reports" && !canReports ? [] : [...NEEDS[tab]]; // the report is only for roles that may read it
  if (needsGroups) want.push("groups");
  const stages = useStages(want);
  const on = stages.on;

  const myGroups = useJson<{ country?: string | null }[]>(on("groups") ? "/api/groups" : null, []);
  const info = useJson<Info | null>(on("info") ? "/api/ordering" : null, null);
  const products = useJson<Product[]>(on("products") ? "/api/products" : null, []);
  const dietary = useJson<{ id: string; name: string; description?: string | null }[]>(on("dietary") ? "/api/dietary" : null, []);
  const catList = useJson<{ categories: string[]; counts: Record<string, number> }>(on("categories") ? "/api/categories" : null, { categories: [], counts: {} });
  const report = useJson<Report | null>(on("report") ? `/api/reports?from=${from}&to=${to}` : null, null);
  useStagesAdvance(stages, { info: info.loaded, products: products.loaded, categories: catList.loaded, dietary: dietary.loaded, report: report.loaded, groups: myGroups.loaded });
  const router = useRouter();
  const [cfg, setCfg] = useState<OrderingConfig | null>(null);
  const [saved, setSaved] = useState("");
  const [newDiet, setNewDiet] = useState("");
  const [newCat, setNewCat] = useState("");
  const [renaming, setRenaming] = useState<{ from: string; to: string } | null>(null);
  const [picked, setPicked] = useState<string[]>([]);   // products ticked in the Products tab
  const [moveTo, setMoveTo] = useState("General");
  const [moving, setMoving] = useState(false);
  const [closedCats, setClosedCats] = useState<string[]>([]); // categories folded shut in the Categories tab
  const toggleCat = (c: string) => setClosedCats((cur) => (cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c]));
  const [err, setErr] = useState("");
  const [countryFilter, setCountryFilter] = useState(""); // "" = every product, "ALL" = products for all countries, else a country code
  const [categoryFilter, setCategoryFilter] = useState(""); // "" = every category
  const [q, setQ] = useState("");
  const [stock, setStock] = useState<"available" | "unavailable">("available"); // which sub-tab of Products is open
  const [toggling, setToggling] = useState<string | null>(null);
  const [toggleErr, setToggleErr] = useState("");
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [q, countryFilter, categoryFilter, stock]);
  useEffect(() => setPicked([]), [q, countryFilter, categoryFilter, stock]);

  const refresh = () => { info.reload(); products.reload(); catList.reload(); dietary.reload(); report.reload(); };
  useLiveRefresh(refresh, { models: ["product", "category", "dietaryRequirement", "appSetting", "order", "orderLine", "studentRequest"] });
  useEffect(() => { if (info.data && !cfg) setCfg(info.data.config); }, [info.data, cfg]);

  // Opening the product pop-up starts loading the dietary list it needs.
  const openEditing = (product: Product | null) => router.push(product ? `/catalogue/product?id=${encodeURIComponent(product.id)}` : "/catalogue/product");
  // A list that has not arrived (or could not be loaded) shows grey rows / a retry button instead of "nothing here".
  type L = { loaded: boolean; error: boolean; data: unknown; reload: () => void };
  const blocked = (q: L) => !q.loaded || (q.error && (Array.isArray(q.data) ? q.data.length === 0 : !q.data));
  const waiting = (q: L, rows = 4) => (q.error ? <LoadError onRetry={q.reload} /> : <SkeletonRows rows={rows} />);

  // Switch a product on/off for ordering straight from the list (no need to open the pop-up).
  async function toggleActive(p: Product) {
    setToggling(p.id); setToggleErr("");
    try { await api(`/api/products/${p.id}`, "PATCH", { active: !p.active }); products.reload(); }
    catch (e) { setToggleErr(saveError(e, tr)); }
    setToggling(null);
  }

  async function saveRules() {
    if (!cfg) return;
    setErr(""); setSaved("");
    try { await api("/api/ordering", "PUT", cfg); setSaved(tr("Saved.")); info.reload(); }
    catch (e: any) { setErr(e?.message?.includes("at least one") ? tr("Choose at least one ordering day.") : saveError(e, tr)); }
  }
  async function addDiet() {
    if (!newDiet.trim()) return;
    try { await api("/api/dietary", "POST", { name: newDiet }); setNewDiet(""); dietary.reload(); }
    catch (e: any) { setErr(e?.status === 409 ? tr("That requirement already exists.") : saveError(e, tr)); }
  }
  // Move every ticked product to another category in one go.
  async function moveSelected() {
    if (!picked.length || !moveTo) return;
    setMoving(true); setErr("");
    let failed = 0;
    for (const id of picked) {
      try { await api(`/api/products/${id}`, "PATCH", { category: moveTo }); } catch { failed++; }
    }
    setMoving(false); setPicked([]);
    if (failed) setErr(tr("Some products could not be moved."));
    products.reload(); catList.reload();
  }
  const togglePick = (id: string) => setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  // Categories: the Super Admin creates, renames and removes them; products only pick one.
  async function catCall(method: "POST" | "PATCH" | "DELETE", body: object) {
    setErr("");
    try { await api("/api/categories", method, body); catList.reload(); products.reload(); return true; }
    catch (e: any) {
      setErr(e?.message === "exists" ? tr("That category already exists.")
        : e?.message === "in use" ? tr("Some products still use this category. Change their category first.")
        : saveError(e, tr));
      return false;
    }
  }
  async function addCat() {
    if (!newCat.trim()) return;
    if (await catCall("POST", { name: newCat })) setNewCat("");
  }
  async function saveRename() {
    if (!renaming) return;
    if (await catCall("PATCH", renaming)) setRenaming(null);
  }
  async function delDiet(id: string) {
    try { await api(`/api/dietary/${id}`, "DELETE"); refresh(); } catch (e) { setErr(saveError(e, tr)); }
  }

  const names = dietary.data.map((d) => d.name);
  const R = report.data;
  // Admin: every product, any country. Coordinator: only products of the countries of their own groups.
  const myCountries = Array.from(new Set(myGroups.data.map((g) => g.country).filter((c): c is string => !!c)));
  // the filter only lists countries that have products
  const usedCountries = Array.from(new Set(products.data.map((p) => p.country).filter((c): c is string => !!c)));
  const mayEdit = (p: Product) => canEdit || (canProducts && !!p.country && myCountries.includes(p.country));
  // the category filter lists the categories that exist (the sections: Food, Drinks, …)
  const categories = Array.from(new Set(products.data.map((p) => p.category).filter(Boolean))).sort((a, b) => a.localeCompare(b));
  const needle = norm(q.trim());
  const shownProducts = products.data.filter((p) =>
    (!countryFilter || (countryFilter === "ALL" ? !p.country : p.country === countryFilter)) &&
    (!categoryFilter || p.category === categoryFilter) &&
    (stock === "available") === p.active &&
    (!needle || [p.name, p.brand, p.category, ...Object.values(p.names ?? {})].some((v) => norm(v).includes(needle))))
    .sort((a, b) => categoryOf(a).localeCompare(categoryOf(b)) || a.name.localeCompare(b.name)); // by category, then A–Z
  const pages = Math.max(1, Math.ceil(shownProducts.length / PRODUCTS_PER_PAGE));
  const curPage = Math.min(page, pages);
  const pagedProducts = shownProducts.slice((curPage - 1) * PRODUCTS_PER_PAGE, curPage * PRODUCTS_PER_PAGE);

  return (
    <PanelShell title={tr("Catalogue & Ordering")} subtitle={tr("Products, standard quantities, dietary requirements and the ordering workflow.")} actions={canEdit || (canProducts && myCountries.length > 0) ? <button style={S.navDark} onClick={() => openEditing(null)}>+ {tr("Add product")}</button> : undefined}>
      <PanelTabs
        tabs={TABS.filter((t) => t !== "reports" || canReports).map((t) => ({ id: t, label: tr(TAB_LABEL[t]) }))}
        value={tab}
        onChange={chooseTab}
        label={tr("Catalogue & Ordering")}
      />

      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
      {err && <p style={{ color: "var(--red)", fontSize: 12.5 }}>{err}</p>}

      {tab === "rules" && (!cfg ? <PanelCard title={tr("Ordering rules")} flush>{waiting(info)}</PanelCard> : (
        <PanelCard title={tr("Ordering rules")} subtitle={tr("Who orders, when ordering is open, and whether requests need approval.")}>
          <label style={S.label}>{tr("Who places the order?")}</label>
          <Pills options={["STUDENT_REQUESTS", "COORDINATOR_ORDERS"]} value={cfg.model} onChange={(m) => canConfigure && setCfg({ ...cfg, model: m })}
            label={(m) => (m === "STUDENT_REQUESTS" ? tr("Students send requests, coordinator approves") : tr("Coordinator orders for the group"))} />
          <label style={S.label}>{tr("Ordering days")}</label>
          <Pills multi options={["1", "2", "3", "4", "5", "6", "0"]} value={cfg.orderingDays.map(String)} label={(d) => tr(WEEKDAYS[Number(d)])}
            onChange={(v: string[]) => canConfigure && setCfg({ ...cfg, orderingDays: v.map(Number) })} />
          <label style={S.label}>{tr("Delivery day")}</label>
          <select style={{ ...S.input, width: 220 }} value={cfg.deliveryDelayDays} disabled={!canConfigure} onChange={(e) => setCfg({ ...cfg, deliveryDelayDays: Number(e.target.value) })}>
            {[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n === 0 ? tr("Same day") : n === 1 ? tr("The day after the order") : tr("{n} days after the order", { n })}</option>)}
          </select>
          <label style={S.label}>{tr("Cut-off time")}</label>
          <input style={{ ...S.input, width: 120 }} type="time" value={cfg.cutoffTime} disabled={!canConfigure} onChange={(e) => setCfg({ ...cfg, cutoffTime: e.target.value })} />
          <label style={{ ...S.label, display: "flex", gap: 8, alignItems: "center" }}>
            <input type="checkbox" checked={cfg.requireApproval} disabled={!canConfigure} onChange={(e) => setCfg({ ...cfg, requireApproval: e.target.checked })} />
            {tr("Student requests need the coordinator's approval")}
          </label>
          <label style={{ ...S.label, display: "flex", gap: 8, alignItems: "center" }}>
            <input type="checkbox" checked={cfg.allowExceptions} disabled={!canConfigure} onChange={(e) => setCfg({ ...cfg, allowExceptions: e.target.checked })} />
            {tr("Students may request a different quantity (with a reason)")}
          </label>
          {canConfigure && (
            <div style={{ marginTop: 14, display: "flex", gap: 10, alignItems: "center" }}>
              <button style={{ ...S.primary, flex: "none", padding: "10px 22px" }} onClick={saveRules}>{tr("Save")}</button>
              {saved && <span style={{ fontSize: 12.5, color: "var(--green-dark)" }}>{saved}</span>}
            </div>
          )}
        </PanelCard>
      ))}

      {tab === "products" && (
        <PanelCard title={products.loaded ? `${tr("Products")} (${shownProducts.length})` : tr("Products")} flush>
          {blocked(products) ? waiting(products) : (
          <>
          <div style={{ padding: "12px 14px 10px", display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
            <div style={{ flex: "2 1 220px", minWidth: 0 }}>
              <label style={S.label}>{tr("Search")}</label>
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} maxLength={60} aria-label={tr("Search products, brands or categories…")}
                placeholder={tr("Search products, brands or categories…")} style={{ ...S.input, boxSizing: "border-box" }} />
            </div>
            <div style={{ flex: "1 1 160px", minWidth: 0 }}>
              <label style={S.label}>{tr("Category")}</label>
              <select aria-label={tr("Category")} style={{ ...S.input, width: "100%", minWidth: 0, boxSizing: "border-box" }} value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
                <option value="">{tr("All categories")}</option>
                {categories.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div style={{ flex: "1 1 160px", minWidth: 0 }}>
              <label style={S.label}>{tr("Country")}</label>
              <select aria-label={tr("Country")} style={{ ...S.input, width: "100%", minWidth: 0, boxSizing: "border-box" }} value={countryFilter} onChange={(e) => setCountryFilter(e.target.value)}>
                <option value="">{tr("All products")}</option>
                <option value="ALL">{tr("All countries")}</option>
                {countryOptions(locale, usedCountries).map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
              </select>
            </div>
          </div>
          <div className="h-tabs" style={{ marginTop: 4 }}>
            <PanelTabs<"available" | "unavailable">
              tabs={[
                { id: "available", label: `${tr("Available")} · ${products.data.filter((p) => p.active).length}` },
                { id: "unavailable", label: `${tr("Unavailable")} · ${products.data.filter((p) => !p.active).length}` },
              ]}
              value={stock} onChange={setStock} label={tr("Products")} />
          </div>
          {picked.length > 0 && (
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", padding: "10px 14px", background: "#E8F1DD", borderTop: "1px solid var(--line)", borderBottom: "1px solid var(--line)", fontSize: 13 }}>
              <strong>{picked.length} {tr("selected")}</strong>
              <span>{tr("Move to")}</span>
              <select aria-label={tr("Move to")} style={{ ...S.input, width: "auto", minWidth: 160 }} value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
                {["General", ...catList.data.categories].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
              <button style={S.smallDark} disabled={moving} onClick={moveSelected}>{moving ? tr("Saving…") : tr("Move")}</button>
              <button style={S.small} disabled={moving} onClick={() => setPicked([])}>{tr("Clear")}</button>
            </div>
          )}
          {toggleErr && <p role="alert" style={{ margin: 0, padding: "6px 14px", fontSize: 12.5, color: "var(--red)" }}>{toggleErr}</p>}
          {shownProducts.length > 0 && (
          <table className="h-table p-table">
            <thead>
              <tr>
                <th>{tr("Product")}</th>
                <th>{tr("Country")}</th>
                <th>{tr("Standard")}</th>
                <th>{tr("Suitable for")}</th>
                <th>{tr("Alternatives")}</th>
                <th>{tr("Status")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {pagedProducts.map((p, i) => {
                const startsCategory = i === 0 || categoryOf(pagedProducts[i - 1]) !== categoryOf(p); // a heading row before each category
                const countryLabel = p.country ? countryName(p.country, locale)
                  : p.excludedCountries?.length ? `${tr("All countries")} ${tr("except")} ${p.excludedCountries.map((c) => countryName(c, locale)).join(", ")}` : tr("All countries");
                const translated = Object.entries(p.names ?? {});
                return (
                  <Fragment key={p.id}>
                  {startsCategory && (
                    <tr><td colSpan={7} style={{ background: "#F3F2EE", fontSize: 11.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: ".05em", color: "var(--ink-soft)", padding: "7px 12px" }}>
                      {(() => {
                        const ids = shownProducts.filter((x) => categoryOf(x) === categoryOf(p) && mayEdit(x)).map((x) => x.id);
                        const all = ids.length > 0 && ids.every((id) => picked.includes(id));
                        return (
                          <label style={{ display: "inline-flex", gap: 8, alignItems: "center", cursor: ids.length ? "pointer" : "default" }}>
                            {ids.length > 0 && <input type="checkbox" checked={all} aria-label={`${tr("Select all")}: ${categoryOf(p)}`}
                              onChange={() => setPicked((cur) => (all ? cur.filter((id) => !ids.includes(id)) : Array.from(new Set([...cur, ...ids]))))} />}
                            {categoryOf(p)} <span style={{ fontWeight: 500 }}>· {shownProducts.filter((x) => categoryOf(x) === categoryOf(p)).length}</span>
                          </label>
                        );
                      })()}
                    </td></tr>
                  )}
                  <tr className={p.active ? "" : "p-off"}>
                    <td>
                      <div className="h-cell-name" style={{ minWidth: 220 }}>
                        {mayEdit(p) && <input type="checkbox" checked={picked.includes(p.id)} onChange={() => togglePick(p.id)} aria-label={`${tr("Select")}: ${p.name}`} style={{ flex: "none" }} />}
                        <ProductThumb p={p} size={46} />
                        <div style={{ minWidth: 0 }}>
                          <div className="h-name">{p.name}</div>
                          {translated.length > 0 && (
                            <div title={translated.map(([l, n]) => `${l.toUpperCase()}: ${n}`).join(" · ")}
                              style={{ marginTop: 3, fontSize: 11, color: "var(--ink-soft)", display: "-webkit-box", WebkitLineClamp: 1, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
                              {translated.map(([l, n]) => `${l.toUpperCase()}: ${n}`).join(" · ")}
                            </div>
                          )}
                          <div className="h-sub">{countryLabel}</div>
                        </div>
                      </div>
                    </td>
                    <td style={{ color: "var(--ink-soft)", whiteSpace: "nowrap" }}>{countryLabel}</td>
                    <td style={{ whiteSpace: "nowrap" }}><strong>{p.standardQty}</strong> <span style={{ color: "var(--ink-soft)" }}>{p.unit}</span></td>
                    <td>
                      {p.dietaryTags.length ? <div className="p-chips">{p.dietaryTags.map((t) => <span key={t} className="p-chip diet">{t}</span>)}</div> : <span style={{ color: "var(--ink-soft)" }}>—</span>}
                    </td>
                    <td>
                      {p.alternatives.length ? (
                        <div className="p-chips" title={p.alternatives.map((a) => a.name).join(", ")}>
                          {p.alternatives.slice(0, 2).map((a) => <span key={a.id} className="p-chip alt">{a.name}</span>)}
                          {p.alternatives.length > 2 && <span className="p-chip more">+{p.alternatives.length - 2}</span>}
                        </div>
                      ) : <span style={{ color: "var(--ink-soft)" }}>—</span>}
                    </td>
                    <td>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 8, whiteSpace: "nowrap", fontSize: 12, color: p.active ? "var(--green-dark)" : "var(--ink-soft)", fontWeight: 600 }}>
                        {mayEdit(p) ? (
                          <button type="button" role="switch" aria-checked={p.active} aria-label={`${p.name}: ${p.active ? tr("Available") : tr("Unavailable")}`}
                            disabled={toggling === p.id} onClick={() => toggleActive(p)} className={`switch${p.active ? " on" : ""}`}><span /></button>
                        ) : <span className={`switch${p.active ? " on" : ""}`} aria-hidden="true"><span /></span>}
                        {p.active ? tr("Available") : tr("Unavailable")}
                      </span>
                    </td>
                    <td>
                      <div className="h-actions">{mayEdit(p) && <button className="h-btn primary" onClick={() => openEditing(p)}>{tr("Edit")}</button>}</div>
                    </td>
                  </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          )}
          {!shownProducts.length && (
            <div className="h-empty">
              <div className="h-empty-icon" aria-hidden="true">{stock === "unavailable" ? "🗄️" : "🛒"}</div>
              {stock === "unavailable" && !products.data.some((p) => !p.active) ? tr("No unavailable products.") : tr("No matching products.")}
            </div>
          )}
          {shownProducts.length > 0 && <div className="h-count">{pagedProducts.length} / {shownProducts.length} {tr("Products")}</div>}
          <Pager page={curPage} pages={pages} onPage={setPage} />
          </>
          )}
        </PanelCard>
      )}

      {tab === "categories" && (
        <PanelCard title={tr("Categories")} subtitle={tr("Created here by the Super Admin, then chosen on each product. Orders are shown grouped by category.")}>
          {blocked(catList) ? waiting(catList) : (
          <>
          {!catList.data.categories.length && <p style={{ margin: "0 0 10px", fontSize: 13, color: "var(--ink-soft)" }}>{tr("No categories yet.")}</p>}
          {(() => {
            // Every category with its products underneath, plus "General" (products without a category) so no product is hidden.
            const blocks = [
              ...catList.data.categories.map((name) => ({ name, kind: "listed" as const })),
              ...(products.data.some((x) => categoryOf(x) === "General") ? [{ name: "General", kind: "general" as const }] : []),
            ];
            const canAdd = canEdit || (canProducts && myCountries.length > 0);
            return blocks.map(({ name: c, kind }) => {
              const items = products.data.filter((x) => categoryOf(x) === c).sort((a, b) => a.name.localeCompare(b.name));
              const open = !closedCats.includes(c);
              return (
                <div key={c} style={{ border: "1px solid var(--line)", borderRadius: 10, marginBottom: 10, overflow: "hidden", background: "#fff" }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", padding: "8px 10px", background: "#F3F2EE", flexWrap: "wrap" }}>
                    {renaming?.from === c ? (
                      <>
                        <input style={{ ...S.input, flex: "1 1 160px" }} autoFocus value={renaming.to} maxLength={40} onChange={(e) => setRenaming({ from: c, to: e.target.value })} onKeyDown={(e) => e.key === "Enter" && saveRename()} />
                        <button style={S.smallDark} onClick={saveRename}>{tr("Save")}</button>
                        <button style={S.small} onClick={() => setRenaming(null)}>{tr("Cancel")}</button>
                      </>
                    ) : (
                      <>
                        <button type="button" onClick={() => toggleCat(c)} aria-expanded={open} style={{ border: "none", background: "none", cursor: "pointer", padding: 0, display: "inline-flex", gap: 8, alignItems: "baseline", flex: "1 1 160px", textAlign: "left", font: "inherit" }}>
                          <span aria-hidden style={{ fontSize: 11, width: 10 }}>{open ? "▼" : "▶"}</span>
                          <strong style={{ fontSize: 14 }}>{c}</strong>
                          <span style={{ fontSize: 12, color: "var(--ink-soft)" }}>({items.length})</span>
                        </button>
                        {canAdd && <button style={S.small} onClick={() => router.push(`/catalogue/product?category=${encodeURIComponent(c)}`)}>+ {tr("Add product")}</button>}
                        {canEdit && kind === "listed" && <button style={S.small} onClick={() => setRenaming({ from: c, to: c })}>{tr("Rename")}</button>}
                        {canEdit && kind === "listed" && <button style={S.small} onClick={() => {
                          // Super Admin: a category that still has products is removed too; its products move to "General".
                          if (items.length > 0 && !window.confirm(tr("Remove this category? Its {n} products move to General.", { n: items.length }))) return;
                          catCall("DELETE", items.length > 0 ? { name: c, force: true } : { name: c });
                        }}>{tr("Remove")}</button>}
                      </>
                    )}
                  </div>
                  {open && (items.length === 0
                    ? <p style={{ margin: 0, padding: "10px 12px", fontSize: 12.5, color: "var(--ink-soft)" }}>{tr("No matching products.")}</p>
                    : items.map((x) => (
                      <div key={x.id} className={x.active ? "" : "p-off"} style={{ display: "flex", gap: 10, alignItems: "center", padding: "7px 12px", borderTop: "1px solid var(--line)", flexWrap: "wrap" }}>
                        <ProductThumb p={x} size={32} />
                        <div style={{ flex: "1 1 160px", minWidth: 0, fontSize: 13 }}>
                          <strong>{x.name}</strong>
                          <div style={{ fontSize: 11.5, color: "var(--ink-soft)" }}>{x.standardQty} {x.unit}{x.brand ? ` · ${x.brand}` : ""}</div>
                        </div>
                        {!x.active && <span style={{ fontSize: 11.5, color: "var(--ink-soft)" }}>{tr("Unavailable")}</span>}
                        {mayEdit(x) && <button style={S.small} onClick={() => openEditing(x)}>{tr("Edit")}</button>}
                      </div>
                    )))}
                </div>
              );
            });
          })()}
          {canEdit && (
            <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
              <input style={{ ...S.input, flex: "1 1 200px" }} placeholder={tr("New category, e.g. Fruit")} value={newCat} maxLength={40} onChange={(e) => setNewCat(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addCat()} />
              <button style={S.smallDark} onClick={addCat}>{tr("Add")}</button>
              <button style={S.small} onClick={() => catCall("POST", { names: FOOD_CATEGORIES.filter((c) => c !== "General") })}>{tr("Add suggested categories")}</button>
            </div>
          )}
          </>
          )}
        </PanelCard>
      )}

      {tab === "dietary" && (
        <PanelCard title={tr("Dietary requirements")} subtitle={tr("Register them on students (Groups & Orders) and tag the products that suit them.")}>
          {blocked(dietary) ? waiting(dietary) : (
          <>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
            {dietary.data.map((d) => (
              <span key={d.id} style={{ fontSize: 12.5, padding: "5px 10px", borderRadius: 999, background: "var(--green-bg)", display: "inline-flex", gap: 6, alignItems: "center" }}>
                {d.name}{canEdit && <button onClick={() => delDiet(d.id)} aria-label={tr("Remove")} style={{ border: "none", background: "none", cursor: "pointer", padding: 0 }}>×</button>}
              </span>
            ))}
          </div>
          {canEdit && (
            <div style={{ display: "flex", gap: 8 }}>
              <input style={S.input} placeholder={tr("New requirement, e.g. Nut-free")} value={newDiet} maxLength={40} onChange={(e) => setNewDiet(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addDiet()} />
              <button style={S.smallDark} onClick={addDiet}>{tr("Add")}</button>
            </div>
          )}
          </>
          )}
        </PanelCard>
      )}

      {tab === "reports" && canReports && (
        <PanelCard title={tr("Reports & history")}
          action={<>
            <input style={{ ...S.input, width: 140 }} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            <input style={{ ...S.input, width: 140 }} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </>}>
          {blocked(report) ? waiting(report) : R && (
            <>
              <StatGrid>
                <StatCard n={R.totals.orders} label={tr("Orders")} />
                <StatCard n={R.totals.units} label={tr("Units ordered")} />
                <StatCard n={R.totals.requests} label={tr("Student requests")} />
                <StatCard n={R.byStatus.DELIVERED ?? 0} label={tr("Delivered")} color="#4F7A26" />
              </StatGrid>
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5, marginBottom: 14 }}>
                  <thead><tr><th style={th}>{tr("Group")}</th><th style={th}>{tr("Orders")}</th><th style={th}>{tr("Delivered")}</th><th style={th}>{tr("Units")}</th></tr></thead>
                  <tbody>{R.groups.map((g) => <tr key={g.group}><td style={td}>{g.group}</td><td style={td}>{g.orders}</td><td style={td}>{g.delivered}</td><td style={td}>{g.units}</td></tr>)}</tbody>
                </table>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5, marginBottom: 14 }}>
                  <thead><tr><th style={th}>{tr("Product")}</th><th style={th}>{tr("Ordered")}</th><th style={th}>{tr("Prepared")}</th><th style={th}>{tr("Missing")}</th></tr></thead>
                  <tbody>{R.products.map((p) => <tr key={p.product}><td style={td}>{p.product}</td><td style={td}>{p.ordered} {p.unit}</td><td style={td}>{p.prepared}</td><td style={{ ...td, color: p.missing ? "var(--red)" : undefined }}>{p.missing || "—"}</td></tr>)}</tbody>
                </table>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
                  <thead><tr><th style={th}>{tr("Date")}</th><th style={th}>{tr("Group")}</th><th style={th}>{tr("Units")}</th><th style={th}>{tr("Status")}</th></tr></thead>
                  <tbody>{R.history.map((h) => <tr key={h.id}><td style={td}>{h.orderDate}</td><td style={td}>{h.group}</td><td style={td}>{h.units}</td><td style={td}><Pill status={h.status} /></td></tr>)}</tbody>
                </table>
              </div>
            </>
          )}
        </PanelCard>
      )}
      </div>

    </PanelShell>
  );
}
