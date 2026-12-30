/**
 * Factur-X assembly: take a validated invoice, compute its totals once,
 * attach the CII XML to the PDF/A-3 document, and stamp the XMP with the
 * Factur-X extension schema. After applyFacturX(), doc.build() produces a
 * Factur-X (EN 16931 profile) file.
 */
import type { LayoutDocument } from '@epdf/document';
import { invoiceToCiiXml } from './cii.js';
import { computeTotals, validateInvoice, type Invoice, type InvoiceTotals } from './model.js';

const FX_NS = 'urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#';

export const FACTURX_FILENAME = 'factur-x.xml';
export const FACTURX_VERSION = '1.0';
export const FACTURX_CONFORMANCE = 'EN 16931';

const FX_PROPERTIES: ReadonlyArray<[name: string, description: string]> = [
  ['DocumentFileName', 'The name of the embedded XML document'],
  ['DocumentType', 'The type of the hybrid document in capital letters, e.g. INVOICE or ORDER'],
  ['Version', 'The actual version of the standard applying to the embedded XML document'],
  ['ConformanceLevel', 'The conformance level of the embedded XML document'],
];

/**
 * The PDF/A extension schema that declares the fx: properties. PDF/A-3
 * (ISO 19005-3, 6.6.2.3) allows a property outside the predefined XMP
 * schemas only when the same packet describes it this way; without the
 * description the file is not PDF/A, whatever its pdfaid says.
 */
function facturXExtensionSchema(): string {
  const properties = FX_PROPERTIES.map(
    ([name, description]) =>
      `<rdf:li rdf:parseType="Resource">` +
      `<pdfaProperty:name>${name}</pdfaProperty:name>` +
      `<pdfaProperty:valueType>Text</pdfaProperty:valueType>` +
      `<pdfaProperty:category>external</pdfaProperty:category>` +
      `<pdfaProperty:description>${description}</pdfaProperty:description>` +
      `</rdf:li>`,
  ).join('');
  return (
    `<pdfaExtension:schemas xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" ` +
    `xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" ` +
    `xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#">` +
    `<rdf:Bag><rdf:li rdf:parseType="Resource">` +
    `<pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema>` +
    `<pdfaSchema:namespaceURI>${FX_NS}</pdfaSchema:namespaceURI>` +
    `<pdfaSchema:prefix>fx</pdfaSchema:prefix>` +
    `<pdfaSchema:property><rdf:Seq>${properties}</rdf:Seq></pdfaSchema:property>` +
    `</rdf:li></rdf:Bag>` +
    `</pdfaExtension:schemas>`
  );
}

/**
 * The Factur-X XMP: the four required fx: properties, then the PDF/A
 * extension schema that declares them.
 */
export function facturXXmpFragments(): string[] {
  return [
    `<fx:DocumentType xmlns:fx="${FX_NS}">INVOICE</fx:DocumentType>`,
    `<fx:DocumentFileName xmlns:fx="${FX_NS}">${FACTURX_FILENAME}</fx:DocumentFileName>`,
    `<fx:Version xmlns:fx="${FX_NS}">${FACTURX_VERSION}</fx:Version>`,
    `<fx:ConformanceLevel xmlns:fx="${FX_NS}">${FACTURX_CONFORMANCE}</fx:ConformanceLevel>`,
    facturXExtensionSchema(),
  ];
}

export interface FacturXResult {
  /** Totals as embedded in the XML — reuse them for the visual invoice. */
  totals: InvoiceTotals;
  /** The CII XML that was attached. */
  xml: string;
}

/**
 * Validate the invoice, attach its CII XML, and add the Factur-X XMP
 * extension. The document must be in PDF/A-3 mode (Factur-X requires it);
 * pass pdfa: '3B' | '3U' to LayoutDocumentOptions.
 */
export function applyFacturX(doc: LayoutDocument, invoice: Invoice): FacturXResult {
  const errors = validateInvoice(invoice);
  if (errors.length) {
    throw new Error(`invoice fails EN 16931 validation:\n  - ${errors.join('\n  - ')}`);
  }
  const totals = computeTotals(invoice);
  const xml = invoiceToCiiXml(invoice, totals);
  doc.attach(FACTURX_FILENAME, new TextEncoder().encode(xml), {
    mime: 'text/xml',
    description: 'Factur-X XML invoice (EN 16931, CII D16B)',
    afRelationship: 'Alternative',
  });
  for (const fragment of facturXXmpFragments()) doc.xmpExtension(fragment);
  return { totals, xml };
}
