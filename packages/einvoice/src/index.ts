export {
  computeTotals,
  decimalString,
  round2,
  validateInvoice,
  vatCategoryOf,
} from './model.js';
export type {
  Invoice,
  InvoiceLine,
  InvoiceTotals,
  Party,
  VatBreakdown,
  VatCategory,
} from './model.js';

export { invoiceToCiiXml, xmlEscape } from './cii.js';

export {
  applyFacturX,
  facturXXmpFragments,
  FACTURX_FILENAME,
  FACTURX_VERSION,
  FACTURX_CONFORMANCE,
} from './facturx.js';
export type { FacturXResult } from './facturx.js';
