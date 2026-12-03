// ORDERING — shared constants and small pure helpers for the product-ordering feature
// (students / coordinators / suppliers). Safe to import from server routes AND browser screens.

export type OrderingModel = "STUDENT_REQUESTS" | "COORDINATOR_ORDERS";

// What the Administrator configures (Catalogue & Ordering -> Ordering rules).
export type OrderingConfig = {
  model: OrderingModel;       // who places the order: students send requests, or the coordinator orders for the group
  orderingDays: number[];     // weekdays when ordering is open (0 = Sunday ... 6 = Saturday)
  cutoffTime: string;         // "HH:MM" — ordering closes at this time on an ordering day
  requireApproval: boolean;   // student requests need the coordinator's approval (off = auto-approved unless a quantity exception)
  allowExceptions: boolean;   // students may ask for a quantity different from the standard one (with a reason)
  deliveryDelayDays: number;  // days between the order day and the delivery day (1: Sunday -> Monday, Tuesday -> Wednesday, Friday -> Saturday)
};

export const DEFAULT_ORDERING: OrderingConfig = {
  model: "STUDENT_REQUESTS",
  orderingDays: [0, 2, 5],    // Sunday, Tuesday, Friday
  cutoffTime: "18:00",
  requireApproval: true,
  allowExceptions: true,
  deliveryDelayDays: 1,
};

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function cleanOrdering(v: any): OrderingConfig {
  const d = DEFAULT_ORDERING;
  const model: OrderingModel = v?.model === "COORDINATOR_ORDERS" ? "COORDINATOR_ORDERS" : "STUDENT_REQUESTS";
  const days = Array.isArray(v?.orderingDays)
    ? Array.from(new Set(v.orderingDays.map((n: any) => Number(n)).filter((n: number) => Number.isInteger(n) && n >= 0 && n <= 6))).sort() as number[]
    : d.orderingDays;
  const cutoffTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v?.cutoffTime ?? "")) ? String(v.cutoffTime) : d.cutoffTime;
  return {
    model,
    orderingDays: days,
    cutoffTime,
    requireApproval: typeof v?.requireApproval === "boolean" ? v.requireApproval : d.requireApproval,
    allowExceptions: typeof v?.allowExceptions === "boolean" ? v.allowExceptions : d.allowExceptions,
    deliveryDelayDays: Number.isInteger(Number(v?.deliveryDelayDays)) && Number(v.deliveryDelayDays) >= 0 && Number(v.deliveryDelayDays) <= 6 ? Number(v.deliveryDelayDays) : d.deliveryDelayDays,
  };
}

// "2026-11-02" in the server's local time. One ordering day = one round of orders (Order.orderDate).
export function dateKey(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// A "YYYY-MM-DD" date typed in a form -> the same string, or null when empty / not a real date. `error` = something typed but invalid.
export function cleanDateKey(v: unknown): { value: string | null; error?: string } {
  const s = String(v ?? "").trim();
  if (!s) return { value: null };
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return { value: null, error: "invalid date" };
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return { value: null, error: "invalid date" };
  return { value: s };
}

// Has this group's end date passed? The end date itself still counts as a current day; the group is archived from the day after.
export function groupEnded(g: { endDate?: string | null }, today: string = dateKey()): boolean {
  return !!g.endDate && g.endDate < today;
}

// The delivery day of an order made on `orderDate` ("2026-11-02" + 1 day = "2026-11-03").
export function deliveryDateKey(orderDate: string, delayDays: number): string {
  const [y, m, d] = orderDate.split("-").map(Number);
  if (!y || !m || !d) return orderDate;
  return dateKey(new Date(y, m - 1, d + delayDays));
}

export type WindowState = { open: boolean; reason?: "DAY" | "CUTOFF"; nextDay?: number };

// Is ordering open right now? Open on an ordering day, before the cut-off time.
export function orderingWindow(cfg: OrderingConfig, now: Date = new Date()): WindowState {
  if (!cfg.orderingDays.includes(now.getDay())) {
    const next = [1, 2, 3, 4, 5, 6, 7].map((i) => (now.getDay() + i) % 7).find((d) => cfg.orderingDays.includes(d));
    return { open: false, reason: "DAY", nextDay: next };
  }
  const [h, m] = cfg.cutoffTime.split(":").map(Number);
  const cut = new Date(now); cut.setHours(h, m, 0, 0);
  if (now >= cut) return { open: false, reason: "CUTOFF" };
  return { open: true };
}

// ---- statuses ----
export const REQUEST_STATUSES = ["PENDING", "APPROVED", "REJECTED", "CANCELLED"] as const;
export const ORDER_STATUSES = ["OPEN", "APPROVED", "PREPARING", "PREPARED", "DISPATCHED", "DELIVERED", "CANCELLED"] as const;
export const LINE_STATUSES = ["PENDING", "PREPARED", "UNAVAILABLE"] as const;
// Orders the supplier can see (the coordinator has sent them on).
export const SUPPLIER_STATUSES = ["APPROVED", "PREPARING", "PREPARED", "DISPATCHED", "DELIVERED"];

// ---- group codes ----
// No 0/O/1/I/L so a code read out loud or copied from a screen can't be mistyped.
export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 8;
export const normCode = (s: unknown) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
export const showCode = (c: string) => (c.length === CODE_LENGTH ? `${c.slice(0, 4)}-${c.slice(4)}` : c);

// ---- dietary ----
// Requirements of a student that a product does NOT cover (product tags = requirements it suits).
export const dietaryGaps = (studentReqs: string[] | null | undefined, tags: string[] | null | undefined): string[] =>
  (studentReqs ?? []).filter((r) => !(tags ?? []).includes(r));

export type Alternative = { id: string; name: string; brand?: string; dietaryTags: string[] };

export const MAX_QTY = 9999;          // largest quantity of one product for a group (e.g. 9999 g)
export const MAX_QTY_TOTAL = 99999;   // largest total when a per-student quantity is multiplied by the number of students

// ---- countries & product languages ----
// Each group belongs to a country; a product is sold in one country (or in all of them when country is empty).
// The standard list of countries (ISO 3166-1 codes); the names come from the browser in the language of the screen.
export const COUNTRY_CODES = ["AD", "AE", "AF", "AG", "AI", "AL", "AM", "AO", "AQ", "AR", "AS", "AT", "AU", "AW", "AX", "AZ", "BA", "BB", "BD", "BE", "BF", "BG", "BH", "BI", "BJ", "BL", "BM", "BN", "BO", "BQ", "BR", "BS", "BT", "BV", "BW", "BY", "BZ", "CA", "CC", "CD", "CF", "CG", "CH", "CI", "CK", "CL", "CM", "CN", "CO", "CR", "CU", "CV", "CW", "CX", "CY", "CZ", "DE", "DJ", "DK", "DM", "DO", "DZ", "EC", "EE", "EG", "EH", "ER", "ES", "ET", "FI", "FJ", "FK", "FM", "FO", "FR", "GA", "GB", "GD", "GE", "GF", "GG", "GH", "GI", "GL", "GM", "GN", "GP", "GQ", "GR", "GS", "GT", "GU", "GW", "GY", "HK", "HM", "HN", "HR", "HT", "HU", "ID", "IE", "IL", "IM", "IN", "IO", "IQ", "IR", "IS", "IT", "JE", "JM", "JO", "JP", "KE", "KG", "KH", "KI", "KM", "KN", "KP", "KR", "KW", "KY", "KZ", "LA", "LB", "LC", "LI", "LK", "LR", "LS", "LT", "LU", "LV", "LY", "MA", "MC", "MD", "ME", "MF", "MG", "MH", "MK", "ML", "MM", "MN", "MO", "MP", "MQ", "MR", "MS", "MT", "MU", "MV", "MW", "MX", "MY", "MZ", "NA", "NC", "NE", "NF", "NG", "NI", "NL", "NO", "NP", "NR", "NU", "NZ", "OM", "PA", "PE", "PF", "PG", "PH", "PK", "PL", "PM", "PN", "PR", "PS", "PT", "PW", "PY", "QA", "RE", "RO", "RS", "RU", "RW", "SA", "SB", "SC", "SD", "SE", "SG", "SH", "SI", "SJ", "SK", "SL", "SM", "SN", "SO", "SR", "SS", "ST", "SV", "SX", "SY", "SZ", "TC", "TD", "TF", "TG", "TH", "TJ", "TK", "TL", "TM", "TN", "TO", "TR", "TT", "TV", "TW", "TZ", "UA", "UG", "UM", "US", "UY", "UZ", "VA", "VC", "VE", "VG", "VI", "VN", "VU", "WF", "WS", "XK", "YE", "YT", "ZA", "ZM", "ZW"];
export const cleanCountry = (v: unknown): string | null => {
  const c = String(v ?? "").trim().toUpperCase();
  return COUNTRY_CODES.includes(c) ? c : null;
};
// The 27 EU member states: the only countries offered in the dropdowns.
export const EU_COUNTRY_CODES = ["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE"];
// Countries as dropdown options, sorted by name in the screen's language. `only` limits the list (e.g. a coordinator).
export function countryOptions(locale = "en-GB", only?: string[] | null): { code: string; name: string }[] {
  const col = new Intl.Collator(locale);
  return (only ?? EU_COUNTRY_CODES).map((code) => ({ code, name: countryName(code, locale) })).sort((a, b) => col.compare(a.name, b.name));
}
// "PT" -> "Portugal" / "Portugal" / "Portogallo" … in the language of the screen.
export function countryName(code: string, locale = "en-GB"): string {
  try { return new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? code; } catch { return code; }
}
// Keep in step with LANGS in lib/i18n.tsx (that file is browser-only, so the codes are repeated here).
export const PRODUCT_LANGS = ["en", "pt", "es", "fr", "it", "uk", "pl"];
// The product name in the viewer's language; the default name when that language was not filled in.
export const productName = (p: { name: string; names?: unknown }, lang: string): string => {
  const n = (p.names as Record<string, unknown> | null | undefined)?.[lang];
  return typeof n === "string" && n.trim() ? n.trim() : p.name;
};
// A product with no country is for everybody; otherwise it must match the group's country.
// `excludedCountries` = "all countries except these": a group of an excluded country never sees the product.
export const productInCountry = (p: { country?: string | null; excludedCountries?: string[] | null }, country?: string | null): boolean =>
  (!p.country || p.country === (country ?? null)) && !(country && (p.excludedCountries ?? []).includes(country));

// ---- food categories: the choices in the product editor, and a guess from the product name ----
export const FOOD_CATEGORIES = [
  "Fruit", "Vegetables", "Dairy", "Eggs", "Bread & bakery", "Meat & fish", "Cereals & pasta",
  "Drinks", "Snacks & sweets", "Condiments & spices", "Frozen", "General",
] as const;

// Words (English, Portuguese, Spanish, French, Italian) that point to a category. Checked in this order,
// so "apple juice" is Drinks and "frozen peas" is Frozen. It is only a suggestion: the person can change it.
const CATEGORY_WORDS: [string, string[]][] = [
  ["Frozen", ["frozen", "congelado", "congelados", "congelada", "surgelé", "surgele", "surgelato", "icecream", "gelado", "helado", "glace", "gelato"]],
  ["Drinks", ["water", "agua", "agua", "eau", "acqua", "juice", "sumo", "zumo", "jus", "succo", "tea", "coffee", "cafe", "caffe", "cola", "soda", "lemonade", "limonada", "drink", "bebida", "boisson", "bevanda"]],
  ["Dairy", ["milk", "leite", "leche", "lait", "latte", "cheese", "queijo", "queso", "fromage", "formaggio", "yogurt", "yoghurt", "iogurte", "yaourt", "butter", "manteiga", "mantequilla", "beurre", "burro", "cream", "natas", "nata", "creme", "crema", "creme"]],
  ["Eggs", ["egg", "eggs", "ovo", "ovos", "huevo", "huevos", "oeuf", "oeufs", "uovo", "uova"]],
  ["Bread & bakery", ["bread", "pao", "pan", "pain", "pane", "baguette", "croissant", "toast", "torrada", "tostada", "bun", "roll", "bagel", "wrap", "tortilla"]],
  ["Meat & fish", ["chicken", "frango", "pollo", "poulet", "beef", "vaca", "ternera", "boeuf", "manzo", "pork", "porco", "cerdo", "porc", "maiale", "ham", "fiambre", "presunto", "jamon", "jambon", "prosciutto", "sausage", "salsicha", "salchicha", "saucisse", "salsiccia", "turkey", "peru", "pavo", "fish", "peixe", "pescado", "poisson", "pesce", "tuna", "atum", "atun", "thon", "tonno", "salmon", "salmao", "saumon", "meat", "carne", "viande"]],
  ["Cereals & pasta", ["rice", "arroz", "riz", "riso", "pasta", "spaghetti", "macarrao", "macarrones", "pates", "noodle", "noodles", "cereal", "cereals", "cereais", "cereales", "oats", "oat", "aveia", "avena", "flour", "farinha", "harina", "farine", "farina", "couscous"]],
  ["Snacks & sweets", ["biscuit", "biscuits", "bolacha", "bolachas", "galleta", "galletas", "cookie", "cookies", "chocolate", "chips", "crisps", "candy", "sweets", "doce", "doces", "cake", "bolo", "pastel", "gateau", "torta", "snack", "nuts", "jam", "marmelada", "honey", "mel", "miel", "miele"]],
  ["Condiments & spices", ["salt", "sal", "sel", "sale", "sugar", "acucar", "azucar", "sucre", "zucchero", "oil", "azeite", "aceite", "huile", "olio", "vinegar", "vinagre", "vinaigre", "aceto", "ketchup", "mayonnaise", "maionese", "mayonesa", "mustard", "mostarda", "sauce", "molho", "salsa", "sauce", "spice", "spices", "pepper", "pimenta", "herbs", "oregano"]],
  ["Vegetables", ["tomato", "tomate", "tomates", "pomodoro", "potato", "batata", "patata", "pomme-de-terre", "patate", "carrot", "cenoura", "zanahoria", "carotte", "carota", "onion", "cebola", "cebolla", "oignon", "cipolla", "lettuce", "alface", "lechuga", "laitue", "lattuga", "cucumber", "pepino", "concombre", "cetriolo", "broccoli", "brocolos", "spinach", "espinafres", "espinacas", "epinards", "spinaci", "garlic", "alho", "ajo", "ail", "aglio", "cabbage", "couve", "repollo", "chou", "cavolo", "zucchini", "courgette", "curgete", "calabacin", "vegetable", "vegetables", "legume", "legumes", "verdura", "verduras", "bean", "beans", "feijao", "pea", "peas", "ervilhas"]],
  ["Fruit", ["apple", "apples", "maca", "manzana", "pomme", "mela", "banana", "bananas", "platano", "orange", "oranges", "laranja", "naranja", "pear", "pera", "poire", "grape", "grapes", "uva", "uvas", "raisin", "strawberry", "strawberries", "morango", "fresa", "fraise", "fragola", "lemon", "limao", "limon", "citron", "limone", "melon", "melao", "melon", "watermelon", "melancia", "sandia", "peach", "pessego", "melocoton", "peche", "pesca", "kiwi", "mango", "manga", "pineapple", "ananas", "abacaxi", "cherry", "cherries", "cereja", "cereza", "cerise", "ciliegia", "plum", "ameixa", "ciruela", "prune", "fruit", "fruta", "fruto", "fruits"]],
];
const plain = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
export function suggestCategory(name: string): string | null {
  const words = plain(name).split(/[^a-z0-9-]+/).filter(Boolean);
  if (!words.length) return null;
  for (const [category, list] of CATEGORY_WORDS) {
    if (words.some((w) => list.includes(w) || list.includes(w.replace(/(es|s)$/, "")))) return category;
  }
  return null;
}

// Maps a guess such as "Fruit" onto the category the admin actually created (e.g. "Fruits"); null when there is none.
export function matchCategory(suggestion: string, list: string[]): string | null {
  const s = plain(suggestion);
  return list.find((c) => { const p = plain(c); return p === s || (p.length >= 3 && (p.startsWith(s) || s.startsWith(p))); }) ?? null;
}

// ---- categories: every food list is shown by category (A–Z), products A–Z inside each category ----
export const categoryOf = (p?: { category?: string | null } | null): string => (p?.category ?? "").trim() || "General";
export function groupByCategory<T>(items: T[], getCategory: (x: T) => string, getName: (x: T) => string): { category: string; items: T[] }[] {
  const m = new Map<string, T[]>();
  for (const it of items) { const c = getCategory(it); m.set(c, [...(m.get(c) ?? []), it]); }
  return Array.from(m.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([category, list]) => ({ category, items: list.slice().sort((a, b) => getName(a).localeCompare(getName(b))) }));
}
