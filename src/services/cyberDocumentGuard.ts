export interface DocumentSignatureStructureResult {
  format: 'xml' | 'pdf' | 'unknown';
  hasSignature: boolean;
  structuralIntegrityValid: boolean;
  caTrustVerified: false;
  verificationScope: 'structural_only_not_ca_trusted';
  markersFound: string[];
  issues: string[];
  summary: string;
}

export interface EInvoiceQrVerificationResult {
  validStructure: boolean;
  format: 'jwt' | 'json' | 'unknown';
  liveGstnVerified: false;
  verificationScope: 'offline_structural_only_no_gstn_api';
  expired: boolean;
  irnValid: boolean;
  gstinValid: boolean;
  docNoPresent: boolean;
  extracted: {
    irn?: string;
    docNo?: string;
    sellerGstin?: string;
    buyerGstin?: string;
    docDate?: string;
    totInvVal?: number;
    exp?: number;
  };
  issues: string[];
}

export interface DocumentFraudFinding {
  code: string;
  category: 'tax_math_mismatch' | 'obfuscation' | 'bank_change_bec';
  severity: 'medium' | 'high' | 'critical';
  detail: string;
}

export interface DocumentFraudRiskResult {
  riskScore: number;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  obfuscationDetected: boolean;
  taxMismatchDetected: boolean;
  bankChangeInstructionDetected: boolean;
  findings: DocumentFraudFinding[];
}

export interface GstInvoiceDeterministicValidationResult {
  valid: boolean;
  supplierGstinValid: boolean;
  buyerGstinValid: boolean | null;
  mathValid: boolean;
  liveGstnVerified: false;
  verificationScope: 'offline_deterministic_only_external_gstn_api_required';
  supplierGstin: string;
  buyerGstin?: string;
  invoiceNumber: string;
  stateCode?: string;
  pan?: string;
  anomalies: string[];
  summary: string;
}

const GSTIN_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

function computeGstinCheckDigit(gstin14: string): string | null {
  if (gstin14.length !== 14) return null;
  let sum = 0;
  for (let i = 0; i < 14; i += 1) {
    const cp = GSTIN_ALPHABET.indexOf(gstin14[i]);
    if (cp === -1) return null;
    const factor = i % 2 === 0 ? 1 : 2;
    const product = cp * factor;
    sum += Math.floor(product / 36) + (product % 36);
  }
  const checkCp = (36 - (sum % 36)) % 36;
  return GSTIN_ALPHABET[checkCp];
}

function validateSingleGstin(
  rawGstin: string,
  roleLabel: string,
): { valid: boolean; normalized: string; stateCode?: string; pan?: string; issues: string[] } {
  const normalized = (rawGstin || '').trim().toUpperCase();
  const issues: string[] = [];

  if (normalized.length !== 15) {
    issues.push(`${roleLabel} GSTIN must be 15 characters.`);
    return { valid: false, normalized, issues };
  }

  if (!GSTIN_REGEX.test(normalized)) {
    issues.push(`${roleLabel} GSTIN does not match 15-character GSTIN format.`);
  }

  const stateCode = normalized.slice(0, 2);
  const stateNum = Number.parseInt(stateCode, 10);
  if (!Number.isInteger(stateNum) || stateNum < 1 || stateNum > 38) {
    issues.push(`${roleLabel} GSTIN state code (${stateCode}) must be between 01 and 38.`);
  }

  const pan = normalized.slice(2, 12);
  if (!PAN_REGEX.test(pan)) {
    issues.push(`${roleLabel} GSTIN embedded PAN (${pan}) has invalid structure.`);
  }

  const expectedCheck = computeGstinCheckDigit(normalized.slice(0, 14));
  if (!expectedCheck || normalized[14] !== expectedCheck) {
    issues.push(
      `${roleLabel} GSTIN mod-36 check digit mismatch (got '${normalized[14]}', expected '${expectedCheck ?? '?'}').`,
    );
  }

  return {
    valid: issues.length === 0,
    normalized,
    stateCode,
    pan,
    issues,
  };
}

/**
 * DG-005, DG-008: Deterministically validates GSTIN structure (15-char format, state code 01..38,
 * embedded PAN, mod-36 check digit), invoice subtotal + tax == total math, and flags anomalies.
 * Live GSTN portal API verification is external.
 */
export function validateGstInvoiceDeterministically(params: {
  supplierGstin: string;
  buyerGstin?: string;
  invoiceNumber: string;
  subtotal: number;
  taxAmount: number;
  totalAmount: number;
}): GstInvoiceDeterministicValidationResult {
  const anomalies: string[] = [];
  const invoiceNumber = (params.invoiceNumber || '').trim();

  if (!invoiceNumber) {
    anomalies.push('Invoice number is missing.');
  } else if (invoiceNumber.length > 16) {
    anomalies.push('Invoice number exceeds standard 16-character GST limit.');
  }

  const supplierCheck = validateSingleGstin(params.supplierGstin, 'Supplier');
  anomalies.push(...supplierCheck.issues);

  let buyerGstinValid: boolean | null = null;
  let normalizedBuyerGstin: string | undefined;
  if (params.buyerGstin !== undefined && params.buyerGstin.trim() !== '') {
    const buyerCheck = validateSingleGstin(params.buyerGstin, 'Buyer');
    buyerGstinValid = buyerCheck.valid;
    normalizedBuyerGstin = buyerCheck.normalized;
    anomalies.push(...buyerCheck.issues);
    if (buyerCheck.normalized === supplierCheck.normalized) {
      anomalies.push('Supplier GSTIN and Buyer GSTIN are identical (self-invoicing anomaly).');
    }
  }

  const { subtotal, taxAmount, totalAmount } = params;
  let mathValid = true;
  if (
    !Number.isFinite(subtotal) ||
    !Number.isFinite(taxAmount) ||
    !Number.isFinite(totalAmount)
  ) {
    mathValid = false;
    anomalies.push('Invoice amounts must be finite numbers.');
  } else {
    if (subtotal < 0 || taxAmount < 0 || totalAmount <= 0) {
      mathValid = false;
      anomalies.push('Invoice contains negative subtotal/tax or non-positive total amount.');
    }
    const expectedTotal = subtotal + taxAmount;
    if (Math.abs(expectedTotal - totalAmount) > 0.01) {
      mathValid = false;
      anomalies.push(
        `Invoice math mismatch: subtotal (${subtotal}) + tax (${taxAmount}) = ${expectedTotal.toFixed(2)}, but totalAmount is ${totalAmount}.`,
      );
    }
  }

  const valid =
    supplierCheck.valid &&
    (buyerGstinValid === null || buyerGstinValid) &&
    mathValid &&
    anomalies.length === 0;

  const externalNote =
    'Live GSTN portal API verification is external and not performed by this deterministic check.';
  const summary = valid
    ? `GST invoice passed deterministic GSTIN (state code, PAN, mod-36 check digit) and math checks. ${externalNote}`
    : `GST invoice flagged ${anomalies.length} deterministic anomaly/anomalies. ${externalNote}`;

  return {
    valid,
    supplierGstinValid: supplierCheck.valid,
    buyerGstinValid,
    mathValid,
    liveGstnVerified: false,
    verificationScope: 'offline_deterministic_only_external_gstn_api_required',
    supplierGstin: supplierCheck.normalized,
    buyerGstin: normalizedBuyerGstin,
    invoiceNumber,
    stateCode: supplierCheck.stateCode,
    pan: supplierCheck.pan,
    anomalies,
    summary,
  };
}

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const IRN_HEX_REGEX = /^[0-9a-fA-F]{64}$/;

/**
 * DG-007: Inspects XML (<Signature>/<SignedInfo>) or PDF (/ByteRange//Contents)
 * digital signature presence and structural integrity markers.
 * Clearly distinguishes structural inspection from CA-chain trust verification.
 */
export function verifyDocumentSignatureStructure(content: string): DocumentSignatureStructureResult {
  const input = typeof content === 'string' ? content : '';
  const markersFound: string[] = [];
  const issues: string[] = [];

  const looksLikePdf =
    input.includes('%PDF-') ||
    /\/ByteRange\b/.test(input) ||
    /\/Type\s*\/Sig\b/.test(input) ||
    /\/Contents\s*</.test(input);

  const looksLikeXml =
    !looksLikePdf &&
    (input.includes('<?xml') ||
      /<([a-zA-Z0-9_-]+:)?Signature\b/.test(input) ||
      /<([a-zA-Z0-9_-]+:)?SignedInfo\b/.test(input));

  if (looksLikeXml) {
    const hasSignatureOpen = /<([a-zA-Z0-9_-]+:)?Signature\b/.test(input);
    const hasSignatureClose = /<\/([a-zA-Z0-9_-]+:)?Signature>/.test(input);
    const hasSignedInfoOpen = /<([a-zA-Z0-9_-]+:)?SignedInfo\b/.test(input);
    const hasSignedInfoClose = /<\/([a-zA-Z0-9_-]+:)?SignedInfo>/.test(input);
    const sigValMatch = input.match(
      /<([a-zA-Z0-9_-]+:)?SignatureValue\b[^>]*>([\s\S]*?)<\/([a-zA-Z0-9_-]+:)?SignatureValue>/,
    );
    const digestValMatch = input.match(
      /<([a-zA-Z0-9_-]+:)?DigestValue\b[^>]*>([\s\S]*?)<\/([a-zA-Z0-9_-]+:)?DigestValue>/,
    );
    const hasX509 = /<([a-zA-Z0-9_-]+:)?X509Certificate\b/.test(input);

    if (hasSignatureOpen) markersFound.push('XML:<Signature>');
    if (hasSignedInfoOpen) markersFound.push('XML:<SignedInfo>');
    if (sigValMatch) markersFound.push('XML:<SignatureValue>');
    if (digestValMatch) markersFound.push('XML:<DigestValue>');
    if (hasX509) markersFound.push('XML:<X509Certificate>');

    const hasSignature = hasSignatureOpen || hasSignedInfoOpen;
    if (!hasSignature) {
      issues.push('No XML <Signature> element found');
    } else {
      if (!hasSignatureClose) issues.push('Unclosed XML <Signature> element');
      if (!hasSignedInfoOpen || !hasSignedInfoClose) {
        issues.push('Missing or unclosed XML <SignedInfo> element');
      }
      if (!sigValMatch || !sigValMatch[2].trim()) {
        issues.push('Missing or empty XML <SignatureValue>');
      }
      if (!digestValMatch || !digestValMatch[2].trim()) {
        issues.push('Missing or empty XML <DigestValue>');
      }
    }

    const structuralIntegrityValid = hasSignature && issues.length === 0;
    return {
      format: 'xml',
      hasSignature,
      structuralIntegrityValid,
      caTrustVerified: false,
      verificationScope: 'structural_only_not_ca_trusted',
      markersFound,
      issues,
      summary: structuralIntegrityValid
        ? 'XML signature structure is intact (structural check only; CA-chain trust not verified).'
        : 'XML signature structure is missing or incomplete (structural check only; CA-chain trust not verified).',
    };
  }

  if (looksLikePdf) {
    const byteRangeMatch = input.match(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/);
    const contentsMatch = input.match(/\/Contents\s*<([0-9a-fA-F\s]+)>/);
    const hasSigType = /\/Type\s*\/Sig\b/.test(input);
    const hasSubFilter = /\/SubFilter\s*\/[A-Za-z0-9._-]+/.test(input);

    if (hasSigType) markersFound.push('PDF:/Type/Sig');
    if (hasSubFilter) markersFound.push('PDF:/SubFilter');
    if (byteRangeMatch) markersFound.push('PDF:/ByteRange');
    if (contentsMatch) markersFound.push('PDF:/Contents');

    const hasSignature = Boolean(byteRangeMatch || contentsMatch || hasSigType);
    if (!hasSignature) {
      issues.push('No PDF signature dictionary (/ByteRange, /Contents, /Type /Sig) found');
    } else {
      if (!byteRangeMatch) {
        issues.push('Missing or malformed PDF /ByteRange array');
      } else {
        const [, s1, l1, s2, l2] = byteRangeMatch.map(Number);
        if (s1 < 0 || l1 <= 0 || s2 <= s1 + l1 || l2 <= 0) {
          issues.push('Invalid PDF /ByteRange offsets or lengths');
        }
      }

      if (!contentsMatch) {
        issues.push('Missing or non-hex PDF /Contents signature payload');
      } else {
        const hex = contentsMatch[1].replace(/\s+/g, '');
        if (hex.length < 16 || /^0+$/.test(hex)) {
          issues.push('PDF /Contents signature payload is empty or all-zero');
        }
      }
    }

    const structuralIntegrityValid = hasSignature && issues.length === 0;
    return {
      format: 'pdf',
      hasSignature,
      structuralIntegrityValid,
      caTrustVerified: false,
      verificationScope: 'structural_only_not_ca_trusted',
      markersFound,
      issues,
      summary: structuralIntegrityValid
        ? 'PDF signature structure is intact (structural check only; CA-chain trust not verified).'
        : 'PDF signature structure is missing or incomplete (structural check only; CA-chain trust not verified).',
    };
  }

  return {
    format: 'unknown',
    hasSignature: false,
    structuralIntegrityValid: false,
    caTrustVerified: false,
    verificationScope: 'structural_only_not_ca_trusted',
    markersFound: [],
    issues: ['Unrecognized document format or no XML/PDF signature markers present'],
    summary: 'No recognized XML or PDF signature structure found (CA-chain trust not verified).',
  };
}

function decodeBase64UrlToUtf8(segment: string): string {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
  return Buffer.from(padded, 'base64').toString('utf8');
}

/**
 * DG-009: Parses GST e-invoice signed QR JWT (header.payload.sig base64url) or JSON structure,
 * validates Irn, DocNo, and SellerGstin format, and flags expired/malformed tokens
 * without claiming live GSTN API verification.
 */
export function verifyEInvoiceQrPayload(qrToken: string): EInvoiceQrVerificationResult {
  const token = typeof qrToken === 'string' ? qrToken.trim() : '';
  const issues: string[] = [];

  if (!token) {
    return {
      validStructure: false,
      format: 'unknown',
      liveGstnVerified: false,
      verificationScope: 'offline_structural_only_no_gstn_api',
      expired: false,
      irnValid: false,
      gstinValid: false,
      docNoPresent: false,
      extracted: {},
      issues: ['Empty e-invoice QR payload'],
    };
  }

  let format: 'jwt' | 'json' | 'unknown' = 'unknown';
  let payloadObj: Record<string, unknown> | null = null;
  let expired = false;

  const parts = token.split('.');
  if (parts.length === 3) {
    format = 'jwt';
    const [headerSeg, payloadSeg, sigSeg] = parts;
    if (!headerSeg || !payloadSeg) {
      issues.push('Malformed JWT: missing header or payload segment');
    } else {
      try {
        const header = JSON.parse(decodeBase64UrlToUtf8(headerSeg)) as Record<string, unknown>;
        if (!header || typeof header !== 'object') {
          issues.push('Malformed JWT header');
        } else if (String(header.alg || '').toLowerCase() === 'none') {
          issues.push('Unsigned JWT algorithm (alg=none) is not permitted');
        }
      } catch {
        issues.push('Malformed JWT header: invalid base64url JSON');
      }

      if (!sigSeg || sigSeg.trim().length === 0) {
        issues.push('Missing JWT signature segment');
      }

      try {
        const decodedPayload = JSON.parse(decodeBase64UrlToUtf8(payloadSeg)) as Record<string, unknown>;
        if (decodedPayload && typeof decodedPayload === 'object') {
          payloadObj = decodedPayload;
        } else {
          issues.push('Malformed JWT payload');
        }
      } catch {
        issues.push('Malformed JWT payload: invalid base64url JSON');
      }
    }
  } else if (token.startsWith('{')) {
    format = 'json';
    try {
      const parsed = JSON.parse(token) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        payloadObj = parsed;
      } else {
        issues.push('QR JSON payload must be an object');
      }
    } catch {
      issues.push('Malformed JSON QR payload');
    }
  } else {
    issues.push('Unrecognized QR payload format (expected JWT header.payload.sig or JSON)');
  }

  let dataRecord: Record<string, unknown> = payloadObj || {};
  if (payloadObj && payloadObj.data !== undefined) {
    if (typeof payloadObj.data === 'string') {
      try {
        const parsedInner = JSON.parse(payloadObj.data) as Record<string, unknown>;
        if (parsedInner && typeof parsedInner === 'object') {
          dataRecord = { ...payloadObj, ...parsedInner };
        }
      } catch {
        issues.push('Malformed nested data JSON string in QR payload');
      }
    } else if (typeof payloadObj.data === 'object' && payloadObj.data !== null) {
      dataRecord = { ...payloadObj, ...(payloadObj.data as Record<string, unknown>) };
    }
  }

  const exp = typeof payloadObj?.exp === 'number' ? payloadObj.exp : undefined;
  if (exp !== undefined) {
    if (!Number.isFinite(exp)) {
      issues.push('Invalid exp claim in QR JWT');
    } else if (exp * 1000 < Date.now()) {
      expired = true;
      issues.push('E-invoice QR token is expired');
    }
  }

  const irn = typeof dataRecord.Irn === 'string' ? dataRecord.Irn.trim() : undefined;
  const docNo = typeof dataRecord.DocNo === 'string' ? dataRecord.DocNo.trim() : undefined;
  const sellerGstin =
    typeof dataRecord.SellerGstin === 'string' ? dataRecord.SellerGstin.trim().toUpperCase() : undefined;
  const buyerGstin =
    typeof dataRecord.BuyerGstin === 'string' ? dataRecord.BuyerGstin.trim().toUpperCase() : undefined;
  const docDate = typeof dataRecord.DocDt === 'string' ? dataRecord.DocDt.trim() : undefined;
  const totInvVal = typeof dataRecord.TotInvVal === 'number' ? dataRecord.TotInvVal : undefined;

  const irnValid = Boolean(irn && IRN_HEX_REGEX.test(irn));
  if (!irn) {
    issues.push('Missing Irn in e-invoice QR payload');
  } else if (!irnValid) {
    issues.push('Invalid Irn format (expected 64-character hex SHA-256 string)');
  }

  const docNoPresent = Boolean(docNo && docNo.length > 0);
  if (!docNoPresent) {
    issues.push('Missing DocNo in e-invoice QR payload');
  }

  const gstinValid = Boolean(sellerGstin && GSTIN_REGEX.test(sellerGstin));
  if (!sellerGstin) {
    issues.push('Missing SellerGstin in e-invoice QR payload');
  } else if (!gstinValid) {
    issues.push('Invalid SellerGstin format');
  }

  const validStructure =
    (format === 'jwt' || format === 'json') &&
    issues.length === 0 &&
    !expired &&
    irnValid &&
    gstinValid &&
    docNoPresent;

  return {
    validStructure,
    format,
    liveGstnVerified: false,
    verificationScope: 'offline_structural_only_no_gstn_api',
    expired,
    irnValid,
    gstinValid,
    docNoPresent,
    extracted: {
      irn,
      docNo,
      sellerGstin,
      buyerGstin,
      docDate,
      totInvVal,
      exp,
    },
    issues,
  };
}

function parseLabeledAmount(text: string, labelPattern: RegExp): number | null {
  const match = text.match(labelPattern);
  if (!match) return null;
  const raw = match[1].replace(/,/g, '').trim();
  const num = Number.parseFloat(raw);
  return Number.isFinite(num) ? num : null;
}

/**
 * DG-012: Detects anomalous total/tax mismatches, altered-font/zero-width obfuscation,
 * and urgent bank-account-change instructions in invoice/document text.
 */
export function analyzeDocumentFraudRisk(text: string): DocumentFraudRiskResult {
  const input = typeof text === 'string' ? text : '';
  const findings: DocumentFraudFinding[] = [];

  // 1. Altered-font / zero-width / bidi obfuscation detection
  const zeroWidthRegex = /[\u200B-\u200D\u2060\uFEFF\u00AD\u034F\u180E]/;
  const bidiOverrideRegex = /[\u202A-\u202E\u2066-\u2069]/;
  const mathStyledUnicodeRegex = /[\u{1D400}-\u{1D7FF}]/u;
  const fullwidthAsciiRegex = /[\uFF01-\uFF5E]/;
  const mixedCyrillicLatin = /[A-Za-z]/.test(input) && /[\u0400-\u04FF]/.test(input);

  let obfuscationDetected = false;
  if (zeroWidthRegex.test(input)) {
    obfuscationDetected = true;
    findings.push({
      code: 'DG-OBFUSCATION-ZEROWIDTH',
      category: 'obfuscation',
      severity: 'high',
      detail: 'Zero-width or invisible Unicode characters detected (possible text-filter evasion).',
    });
  }
  if (bidiOverrideRegex.test(input)) {
    obfuscationDetected = true;
    findings.push({
      code: 'DG-OBFUSCATION-BIDI',
      category: 'obfuscation',
      severity: 'critical',
      detail: 'Bidirectional override control characters detected (visual spoofing risk).',
    });
  }
  if (mathStyledUnicodeRegex.test(input) || fullwidthAsciiRegex.test(input) || mixedCyrillicLatin) {
    obfuscationDetected = true;
    findings.push({
      code: 'DG-OBFUSCATION-FONT',
      category: 'obfuscation',
      severity: 'high',
      detail: 'Altered-font Unicode glyphs or mixed-script homoglyphs detected.',
    });
  }

  // 2. Anomalous total / tax math mismatches
  let taxMismatchDetected = false;
  const subtotal = parseLabeledAmount(
    input,
    /(?:sub\s*-?\s*total|taxable\s+(?:value|amount)|base\s+amount|net\s+amount)\s*[:=\-]?\s*(?:rs\.?|inr|₹|\$)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  );
  const grandTotal = parseLabeledAmount(
    input,
    /(?:grand\s+total|invoice\s+total|total\s+amount|amount\s+payable|total\s+due)\s*[:=\-]?\s*(?:rs\.?|inr|₹|\$)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  );

  const cgst = parseLabeledAmount(
    input,
    /\bcgst(?:\s*@?\s*\d+(?:\.\d+)?%)?\s*[:=\-]?\s*(?:rs\.?|inr|₹|\$)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  );
  const sgst = parseLabeledAmount(
    input,
    /\bsgst(?:\s*@?\s*\d+(?:\.\d+)?%)?\s*[:=\-]?\s*(?:rs\.?|inr|₹|\$)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  );
  const igst = parseLabeledAmount(
    input,
    /\bigst(?:\s*@?\s*\d+(?:\.\d+)?%)?\s*[:=\-]?\s*(?:rs\.?|inr|₹|\$)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  );
  const genericTax = parseLabeledAmount(
    input,
    /\b(?:total\s+)?(?:gst|tax|vat)(?:\s*@?\s*\d+(?:\.\d+)?%)?\s*[:=\-]?\s*(?:rs\.?|inr|₹|\$)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  );

  let taxAmount: number | null = null;
  if (cgst !== null || sgst !== null || igst !== null) {
    taxAmount = (cgst ?? 0) + (sgst ?? 0) + (igst ?? 0);
  } else if (genericTax !== null) {
    taxAmount = genericTax;
  }

  if (subtotal !== null && grandTotal !== null) {
    const expected = subtotal + (taxAmount ?? 0);
    const diff = Math.abs(grandTotal - expected);
    const tolerance = Math.max(1, expected * 0.01);
    if (diff > tolerance) {
      taxMismatchDetected = true;
      findings.push({
        code: 'DG-MATH-TOTAL-MISMATCH',
        category: 'tax_math_mismatch',
        severity: 'high',
        detail: `Invoice math mismatch: subtotal (${subtotal}) + tax (${taxAmount ?? 0}) = ${expected}, but stated total is ${grandTotal}.`,
      });
    }
  }

  const rateMatch = input.match(
    /\b(?:gst|tax|vat)\s*@?\s*(\d{1,2}(?:\.\d+)?)\s*%\s*[:=\-]?\s*(?:rs\.?|inr|₹|\$)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  );
  if (subtotal !== null && subtotal > 0 && rateMatch) {
    const pct = Number.parseFloat(rateMatch[1]);
    const statedTax = Number.parseFloat(rateMatch[2].replace(/,/g, ''));
    const expectedTax = (subtotal * pct) / 100;
    if (Math.abs(statedTax - expectedTax) > Math.max(1, expectedTax * 0.02)) {
      taxMismatchDetected = true;
      findings.push({
        code: 'DG-MATH-TAX-RATE-MISMATCH',
        category: 'tax_math_mismatch',
        severity: 'high',
        detail: `Tax rate mismatch: ${pct}% of ${subtotal} is ${expectedTax.toFixed(2)}, but stated tax is ${statedTax}.`,
      });
    }
  }

  // 3. Urgent bank-account-change instructions (BEC / vendor impersonation)
  let bankChangeInstructionDetected = false;
  const hasBankChangePhrase =
    /\b(?:new|updated|changed|revised|alternate|different)\s+(?:bank\s+account|beneficiary\s+account|account\s+number|ifsc|swift|iban|remittance\s+details|payment\s+account)\b/i.test(
      input,
    ) ||
    /\b(?:bank\s+account|beneficiary|remittance)\s+(?:has\s+been\s+)?(?:changed|updated|modified)\b/i.test(
      input,
    ) ||
    /\bdo\s+not\s+(?:pay|remit|transfer)\s+to\s+(?:our\s+)?(?:old|previous)\s+(?:bank\s+)?account\b/i.test(
      input,
    );

  const hasUrgency =
    /\b(?:urgent|immediately|effective\s+immediately|today|asap|right\s+away|without\s+delay|final\s+notice)\b/i.test(
      input,
    );

  if (hasBankChangePhrase) {
    bankChangeInstructionDetected = true;
    findings.push({
      code: hasUrgency ? 'DG-BEC-URGENT-BANK-CHANGE' : 'DG-BEC-BANK-CHANGE',
      category: 'bank_change_bec',
      severity: hasUrgency ? 'critical' : 'high',
      detail: hasUrgency
        ? 'Urgent bank account or remittance change instruction detected (high BEC fraud risk; verify out-of-band).'
        : 'Bank account or remittance change instruction detected (verify out-of-band before payment).',
    });
  }

  let riskScore = 0;
  for (const f of findings) {
    if (f.severity === 'critical') riskScore += 45;
    else if (f.severity === 'high') riskScore += 30;
    else riskScore += 15;
  }
  riskScore = Math.min(100, riskScore);

  const riskLevel: DocumentFraudRiskResult['riskLevel'] =
    riskScore >= 70 ? 'critical' : riskScore >= 40 ? 'high' : riskScore >= 20 ? 'medium' : 'low';

  return {
    riskScore,
    riskLevel,
    obfuscationDetected,
    taxMismatchDetected,
    bankChangeInstructionDetected,
    findings,
  };
}
