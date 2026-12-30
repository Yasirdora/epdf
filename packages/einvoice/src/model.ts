/**
 * EN 16931 semantic invoice model — the single source of truth for both the
 * human-readable PDF (via @epdf/templates) and the machine-readable
 * Factur-X CII XML. Totals are computed once here so the two can never drift.
 */

export interface Party {
  name: string;
  street?: string;
  city?: string;
  zip?: string;
  /** ISO 3166-1 alpha-2, e.g. 'FR', 'DE'. */
  country: string;
  /** VAT identifier incl. country prefix, e.g. 'FR12345678901'. */
  vatId?: string;
  email?: string;
}

export interface InvoiceLine {
  description: string;
  quantity: number;
  /** Net price per unit. */
  unitPrice: number;
  /** VAT rate in percent, e.g. 20 for French standard rate. */
  vatRate: number;
  /** UN/ECE Rec 20 unit code; default 'C62' (piece/one). */
  unitCode?: string;
  /**
   * VAT category (UNCL 5305). Default: 'S' (standard rate) when vatRate > 0,
   * 'Z' (zero rated) when vatRate is 0. 'E' exempt, 'AE' reverse charge,
   * 'K' intra-community supply and 'G' export all need vatRate 0 and a
   * vatExemptionReason.
   */
  vatCategory?: VatCategory;
  /** Why no VAT is charged (BT-120); required for E, AE, K and G. */
  vatExemptionReason?: string;
}

export type VatCategory = 'S' | 'Z' | 'E' | 'AE' | 'K' | 'G';

/** The VAT category a line falls in: its own, or S / Z by its rate. */
export function vatCategoryOf(line: InvoiceLine): VatCategory {
  return line.vatCategory ?? (line.vatRate > 0 ? 'S' : 'Z');
}

export interface Invoice {
  number: string;
  /** YYYY-MM-DD. */
  issueDate: string;
  /** YYYY-MM-DD. */
  dueDate?: string;
  /** ISO 4217, e.g. 'EUR'. */
  currency: string;
  seller: Party;
  buyer: Party;
  lines: InvoiceLine[];
  /** Free-text note printed on the document and embedded in the XML. */
  notes?: string;
  paymentTerms?: string;
  /** Seller IBAN for SEPA credit transfer (payment means type 58). */
  iban?: string;
  /** Buyer reference required by some jurisdictions (BT-10). */
  buyerReference?: string;
}

export interface VatBreakdown {
  rate: number;
  basis: number;
  tax: number;
  category: VatCategory;
  /** Exemption reason text (BT-120), for categories that need one. */
  exemptionReason?: string;
}

export interface InvoiceTotals {
  /** Per-line net amounts (rounded), aligned with lines[]. */
  lineAmounts: number[];
  net: number;
  vat: VatBreakdown[];
  tax: number;
  gross: number;
}

// ---------------------------------------------------------------------------
// Exact decimal arithmetic
//
// A JS number is read through its shortest decimal form (the digits a person
// typed: 6.35, not 6.3499999999999996447), then multiplied, summed and rounded
// as integers. No product or sum of money is ever taken in binary floating
// point, where 1.3 × 6.35 is 8.254999999999999 and would round down.
// ---------------------------------------------------------------------------

/** value = int / 10^scale */
interface Dec {
  int: bigint;
  scale: number;
}

function toDec(v: number): Dec {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(v));
  if (!m) throw new RangeError(`not a finite decimal number: ${v}`);
  const frac = m[3] ?? '';
  let int = BigInt(m[2]! + frac);
  let scale = frac.length - Number(m[4] ?? 0);
  if (scale < 0) {
    int *= 10n ** BigInt(-scale);
    scale = 0;
  }
  return { int: m[1] ? -int : int, scale };
}

/** Round half away from zero to a whole number of 10^-places units. */
function roundUnits(d: Dec, places: number): bigint {
  if (d.scale <= places) return d.int * 10n ** BigInt(places - d.scale);
  const div = 10n ** BigInt(d.scale - places);
  const abs = d.int < 0n ? -d.int : d.int;
  let q = abs / div;
  if ((abs % div) * 2n >= div) q += 1n;
  return d.int < 0n ? -q : q;
}

const fromCents = (cents: bigint): number => Number(cents) / 100;

/**
 * A number as a plain decimal string, never in exponent form (xs:decimal):
 * 1e-7 → "0.0000001". `minDecimals` pads with zeros: (450, 2) → "450.00".
 */
export function decimalString(v: number, minDecimals = 0): string {
  const d = toDec(v);
  const abs = d.int < 0n ? -d.int : d.int;
  const digits = abs.toString().padStart(d.scale + 1, '0');
  const whole = digits.slice(0, digits.length - d.scale);
  const frac = digits.slice(digits.length - d.scale).padEnd(minDecimals, '0');
  return `${d.int < 0n ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`;
}

/**
 * Round half away from zero to 2 decimals (EN 16931: rounding happens at
 * line level, VAT is computed on the summed basis per category and rate).
 * Exact for every finite number, whatever its size or exponent.
 */
export function round2(v: number): number {
  if (!Number.isFinite(v)) return NaN;
  return fromCents(roundUnits(toDec(v), 2));
}

/** Compute all totals from invoice lines — the one place money is calculated. */
export function computeTotals(inv: Invoice): InvoiceTotals {
  // Everything below is in whole cents.
  const lineCents = inv.lines.map((l) => {
    const q = toDec(l.quantity);
    const p = toDec(l.unitPrice);
    return roundUnits({ int: q.int * p.int, scale: q.scale + p.scale }, 2);
  });
  const netCents = lineCents.reduce((a, b) => a + b, 0n);

  const groups = new Map<string, { category: VatCategory; rate: number; basis: bigint; reason?: string }>();
  inv.lines.forEach((l, i) => {
    const category = vatCategoryOf(l);
    const key = `${category} ${l.vatRate}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { category, rate: l.vatRate, basis: 0n }));
    g.basis += lineCents[i]!;
    if (g.reason === undefined && l.vatExemptionReason) g.reason = l.vatExemptionReason;
  });
  const rows = [...groups.values()]
    .sort((a, b) => a.rate - b.rate || (a.category < b.category ? -1 : a.category > b.category ? 1 : 0))
    .map((g) => {
      const rate = toDec(g.rate);
      // basis (cents) × rate (percent) / 100, rounded to the cent
      const tax = roundUnits({ int: g.basis * rate.int, scale: rate.scale + 4 }, 2);
      return { ...g, tax };
    });
  const taxCents = rows.reduce((a, r) => a + r.tax, 0n);

  return {
    lineAmounts: lineCents.map(fromCents),
    net: fromCents(netCents),
    vat: rows.map((r) => ({
      rate: r.rate,
      basis: fromCents(r.basis),
      tax: fromCents(r.tax),
      category: r.category,
      ...(r.reason !== undefined ? { exemptionReason: r.reason } : {}),
    })),
    tax: fromCents(taxCents),
    gross: fromCents(netCents + taxCents),
  };
}

function isCalendarDate(iso: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  return d <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1]!;
}

const NEEDS_REASON: ReadonlySet<string> = new Set(['E', 'AE', 'K', 'G']);

/**
 * Validate the invoice against the EN 16931 rules this model can express.
 * Returns one message per fault, each naming its business term or rule.
 */
export function validateInvoice(inv: Invoice): string[] {
  const errors: string[] = [];
  if (!inv.number) errors.push('invoice number is required (BT-1)');
  if (!isCalendarDate(inv.issueDate)) errors.push('issueDate must be a real date, YYYY-MM-DD (BT-2)');
  if (inv.dueDate && !isCalendarDate(inv.dueDate)) errors.push('dueDate must be a real date, YYYY-MM-DD (BT-9)');
  if (!/^[A-Z]{3}$/.test(inv.currency)) errors.push('currency must be ISO 4217, e.g. EUR (BT-5)');
  if (!inv.seller.name) errors.push('seller.name is required (BT-27)');
  if (!/^[A-Z]{2}$/.test(inv.seller.country ?? '')) errors.push('seller.country must be ISO 3166-1 alpha-2, e.g. FR (BT-40)');
  if (!inv.seller.vatId) errors.push('seller.vatId is required: the seller must carry an identifier (BR-CO-26, BT-31)');
  if (!inv.buyer.name) errors.push('buyer.name is required (BT-44)');
  if (!/^[A-Z]{2}$/.test(inv.buyer.country ?? '')) errors.push('buyer.country must be ISO 3166-1 alpha-2, e.g. DE (BT-55)');
  if (!inv.dueDate && !inv.paymentTerms) errors.push('dueDate or paymentTerms is required when an amount is due (BR-CO-25)');
  if (!inv.lines.length) errors.push('at least one invoice line is required (BG-25)');
  inv.lines.forEach((l, i) => {
    const at = `line ${i + 1}`;
    if (!l.description) errors.push(`${at}: description required (BT-153)`);
    if (!Number.isFinite(l.quantity) || !(l.quantity > 0)) errors.push(`${at}: quantity must be > 0 (BT-129)`);
    if (!Number.isFinite(l.unitPrice) || l.unitPrice < 0) errors.push(`${at}: unitPrice must be a number, not negative (BT-146, BR-27)`);
    if (!Number.isFinite(l.vatRate) || l.vatRate < 0) errors.push(`${at}: vatRate invalid (BT-152)`);
    if (l.unitCode !== undefined && !/^[A-Z0-9]{1,3}$/.test(l.unitCode)) errors.push(`${at}: unitCode must be a UN/ECE Rec 20 code, e.g. C62, HUR (BT-130)`);
    const category = vatCategoryOf(l);
    if (!['S', 'Z', 'E', 'AE', 'K', 'G'].includes(category)) {
      errors.push(`${at}: vatCategory must be one of S, Z, E, AE, K, G (BT-151)`);
    } else if (category === 'S') {
      if (!(l.vatRate > 0)) errors.push(`${at}: a standard rated line needs vatRate > 0 (BR-S-05); use category Z, E, AE, K or G for 0 %`);
    } else {
      if (l.vatRate !== 0) errors.push(`${at}: vatRate must be 0 for VAT category ${category} (BT-152)`);
      if (NEEDS_REASON.has(category) && !l.vatExemptionReason) errors.push(`${at}: vatExemptionReason is required for VAT category ${category} (BT-120)`);
      if ((category === 'AE' || category === 'K') && !inv.buyer.vatId) errors.push(`${at}: buyer.vatId is required for VAT category ${category} (BR-AE-02, BR-IC-02)`);
    }
  });
  return errors;
}
