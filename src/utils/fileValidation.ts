import path from 'path';

export interface FileValidationResult {
  isValid: boolean;
  detectedType?: 'pdf' | 'docx' | 'doc' | 'png' | 'jpeg';
  detectedMime?: string;
  error?: string;
}

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB
const EICAR_SIGNATURE = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

/**
 * Scans an uploaded file buffer for known malware signatures, executable headers,
 * and dangerous active script/macro payloads before document parsing.
 */
export function scanBufferForMalwareOrActiveContent(buffer: Buffer): { clean: boolean; reason?: string } {
  if (!buffer || buffer.length === 0) {
    return { clean: false, reason: 'Empty file buffer.' };
  }

  // Executable headers (PE/MZ, ELF, Mach-O)
  if (buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) {
    return { clean: false, reason: 'Invalid file format: Executable PE/MZ binaries are not permitted.' };
  }
  if (buffer.length >= 4 && buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) {
    return { clean: false, reason: 'Invalid file format: Executable ELF binaries are not permitted.' };
  }
  if (
    buffer.length >= 4 &&
    ((buffer[0] === 0xcf && buffer[1] === 0xfa && buffer[2] === 0xed && buffer[3] === 0xfe) ||
      (buffer[0] === 0xfe && buffer[1] === 0xed && buffer[2] === 0xfa && buffer[3] === 0xcf))
  ) {
    return { clean: false, reason: 'Invalid file format: Executable Mach-O binaries are not permitted.' };
  }

  const ascii = buffer.toString('latin1');
  if (ascii.includes(EICAR_SIGNATURE)) {
    return { clean: false, reason: 'Malware signature detected (EICAR test pattern).' };
  }

  // PDF active script / launch actions
  if (buffer.length >= 4 && buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46) {
    // PDF names terminate at PDF delimiters or whitespace, not a JS word boundary.
    // Match escaped name bytes too, without decoding arbitrary binary streams.
    for (const match of ascii.matchAll(/\/((?:[a-z]|#[a-f0-9]{2}){2,10})(?=$|[\0\t\n\f\r ()<>\[\]{}%/])/gi)) {
      const name = match[1].replace(/#([a-f0-9]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
      if (!/^(JavaScript|JS|Launch)$/i.test(name)) continue;
      return { clean: false, reason: 'PDF documents containing active scripts or launch actions are not permitted.' };
    }
  }

  // DOCX macro / ActiveX payloads
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b) {
    if (/word\/vbaProject\.bin|activeX\//i.test(ascii)) {
      return { clean: false, reason: 'Macro-enabled or ActiveX Word documents are not permitted.' };
    }
  }

  return { clean: true };
}

/**
 * Validates document content using binary magic numbers (signatures)
 * to ensure that filenames or declared MIME types cannot be spoofed.
 */
export function validateFileContent(
  buffer: Buffer,
  originalFilename: string,
  declaredMimeType?: string
): FileValidationResult {
  if (!buffer || buffer.length === 0) {
    return {
      isValid: false,
      error: 'File is empty (0 bytes).',
    };
  }

  if (buffer.length > MAX_FILE_SIZE) {
    return {
      isValid: false,
      error: 'File exceeds maximum allowed limit of 10 MB.',
    };
  }

  const malwareScan = scanBufferForMalwareOrActiveContent(buffer);
  if (!malwareScan.clean) {
    return {
      isValid: false,
      error: malwareScan.reason || 'File failed security inspection.',
    };
  }

  const ext = (path.extname(originalFilename || '')).toLowerCase();

  // 1. Check Magic Numbers
  // PDF: %PDF (0x25 0x50 0x44 0x46)
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46
  ) {
    if (ext && ext !== '.pdf') {
      return {
        isValid: false,
        error: `File signature mismatch: Content is PDF but filename extension is '${ext}'.`,
      };
    }
    return {
      isValid: true,
      detectedType: 'pdf',
      detectedMime: 'application/pdf',
    };
  }

  // DOCX / ZIP: PK\x03\x04 (0x50 0x4B 0x03 0x04)
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07) &&
    (buffer[3] === 0x04 || buffer[3] === 0x06 || buffer[3] === 0x08)
  ) {
    if (ext && ext !== '.docx') {
      return {
        isValid: false,
        error: `File signature mismatch: Content is DOCX/ZIP archive but filename extension is '${ext}'.`,
      };
    }

    // Deep inspection of DOCX package structure:
    // A valid DOCX is an OPC package containing [Content_Types].xml and word/document.xml (or word/ directory structure)
    const rawContent = buffer.toString('binary');
    const hasContentTypes = rawContent.includes('[Content_Types].xml');
    const hasWordDir = rawContent.includes('word/document.xml') || rawContent.includes('word/');

    if (!hasContentTypes || !hasWordDir) {
      return {
        isValid: false,
        error: 'Invalid DOCX file: Archive is missing WordprocessingML structure ([Content_Types].xml and word/document.xml).',
      };
    }

    return {
      isValid: true,
      detectedType: 'docx',
      detectedMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
  }

  // DOC: OLE Compound Document (0xD0 0xCF 0x11 0xE0)
  if (
    buffer.length >= 4 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0
  ) {
    if (ext && ext !== '.doc') {
      return {
        isValid: false,
        error: `File signature mismatch: Content is legacy Word DOC but filename extension is '${ext}'.`,
      };
    }
    return {
      isValid: true,
      detectedType: 'doc',
      detectedMime: 'application/msword',
    };
  }

  // PNG: \x89PNG\r\n\x1a\n (0x89 0x50 0x4E 0x47 0x0D 0x0A 0x1A 0x0A)
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    if (ext && ext !== '.png') {
      return {
        isValid: false,
        error: `File signature mismatch: Content is PNG image but filename extension is '${ext}'.`,
      };
    }
    return {
      isValid: true,
      detectedType: 'png',
      detectedMime: 'image/png',
    };
  }

  // JPEG: 0xFF 0xD8 0xFF
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    if (ext && !['.jpg', '.jpeg'].includes(ext)) {
      return {
        isValid: false,
        error: `File signature mismatch: Content is JPEG image but filename extension is '${ext}'.`,
      };
    }
    return {
      isValid: true,
      detectedType: 'jpeg',
      detectedMime: 'image/jpeg',
    };
  }

  // Reject executable, script, or unsupported binary types
  return {
    isValid: false,
    error: 'Invalid file format. File does not match valid PDF, DOCX, DOC, PNG, or JPEG binary structure.',
  };
}
