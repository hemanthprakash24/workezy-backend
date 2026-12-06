export type JDSourcePortal = 'naukri' | 'foundit' | 'indeed' | 'generic';

export interface PortalSkillTag {
  skillName: string;
  isMandatory: boolean;
  minYearsExperience: number | null;
  rawSnippet: string;
  section: 'requirements' | 'preferred';
}

export interface WrappedPortalJD {
  sourcePortal: JDSourcePortal;
  cleanedText: string;
  inferredTitle: string;
  inferredExperience: {
    minYears: number | null;
    maxYears: number | null;
    rawSnippet: string;
  } | null;
  inferredLocation: string;
  openToRemote: boolean;
  employmentType: 'full_time' | 'contract' | 'any';
  portalSkillTags: PortalSkillTag[];
  portalEducationHints: string[];
}

const PORTAL_NOISE_PATTERNS: RegExp[] = [
  /^(?:apply\s+now|save|share|report\s+this\s+job|register\s+to\s+apply|login\s+to\s+apply|be\s+an\s+early\s+applicant|easy\s+apply|quick\s+apply)$/i,
  /^(?:read\s+more|show\s+less|view\s+all\s+jobs|similar\s+jobs|send\s+me\s+jobs\s+like\s+this|job\s+insights|get\s+updates)$/i,
  /^skills?\s+highlighted\s+with\b.*?\bpreferred\s+key\s*skills?$/i,
  /^preferred\s+key\s*skills?$/i,
  /^\d+(?:\.\d+)?\s*[★\*]\s*(?:\|\s*)?\d[\d,]*\s+reviews?$/i,
  /^(?:posted|updated)\s*:\s*.*$/i,
  /^(?:openings?|vacancies)\s*:\s*\d+.*$/i,
  /^applicants?\s*:\s*[\d,+]+.*$/i,
  /^(?:not\s+disclosed|salary\s+not\s+disclosed)$/i,
  /^(?:₹|rs\.?|inr|\$|usd|eur|£)\s*[\d,.]+\s*(?:-|to)\s*[\d,.]+.*$/i,
  /^(?:pay|salary|ctc|compensation)\s*:\s*(?:₹|rs\.?|inr|\$|usd|not\s+disclosed).*$/i,
  /^ability\s+to\s+(?:commute|relocate)\b.*$/i,
  /^application\s+question\(s\)\s*:?.*$/i,
];

const METADATA_LABEL_RX = /^(?:role\s*category|industry\s*type|department|functional\s*area|employment\s*type|job\s*type|shift\s*and\s*schedule|work\s*location|pay|salary|ug|pg|doctorate|posted|openings|applicants|company\s*info|about\s*company|website|address)\s*:/i;

const KNOWN_CITIES_RX = /\b(Bengaluru|Bangalore|Chennai|Hyderabad|Pune|Mumbai|Navi\s+Mumbai|Thane|Delhi|New\s+Delhi|Delhi\s+NCR|NCR|Noida|Greater\s+Noida|Gurugram|Gurgaon|Coimbatore|Kochi|Cochin|Mysuru|Mysore|Kolkata|Ahmedabad|Chandigarh|Jaipur|Indore|Bhubaneswar|Thiruvananthapuram|Trivandrum|Vadodara|Surat|Nagpur|Visakhapatnam|Vizag|Mohali|Remote|Pan\s+India|London|New\s+York|San\s+Francisco|Seattle|Austin|Singapore|Dubai|Toronto)\b/gi;

/**
 * Wraps and normalizes Job Descriptions from Naukri, Foundit (Monster India),
 * Indeed, HTML copies, or Schema.org JobPosting JSON-LD into clean text plus
 * structured portal metadata hints for Workessy's JD Intelligence engine.
 */
export class PortalJDWrapper {
  static wrap(inputTitle: string, rawInput: string): WrappedPortalJD {
    const raw = (rawInput || '').trim();
    const jsonLd = this.extractJobPostingJsonLd(raw);
    const plainText = this.htmlToCleanText(raw);
    const combinedForDetection = `${raw}\n${plainText}`;
    const sourcePortal = this.detectPortal(combinedForDetection);

    const lines = plainText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    // Filter out portal UI chrome lines while keeping meaningful content
    const cleanedLines: string[] = [];
    for (const line of lines) {
      if (this.isPortalNoiseLine(line)) continue;
      // Strip inline pipe-delimited Naukri stats such as "Posted: 2 days ago | Openings: 4 | Applicants: 350+"
      if (/(?:posted|openings|applicants)\s*:/i.test(line) && line.includes('|')) continue;
      cleanedLines.push(line);
    }

    const cleanedText = cleanedLines.join('\n');

    const inferredTitle = this.extractPortalTitle(inputTitle, cleanedLines, sourcePortal, jsonLd?.title);
    const inferredExperience = this.extractPortalExperience(cleanedLines, jsonLd?.experienceText);
    const { location, openToRemote } = this.extractPortalLocation(cleanedLines, cleanedText, jsonLd?.location);
    const employmentType = this.extractEmploymentType(cleanedText, jsonLd?.employmentType);
    const portalSkillTags = this.extractPortalSkillTags(cleanedLines, sourcePortal, jsonLd?.skills);
    const portalEducationHints = this.extractPortalEducation(cleanedLines);

    return {
      sourcePortal,
      cleanedText: cleanedText || plainText || raw,
      inferredTitle,
      inferredExperience,
      inferredLocation: location,
      openToRemote,
      employmentType,
      portalSkillTags,
      portalEducationHints,
    };
  }

  static detectPortal(text: string): JDSourcePortal {
    if (!text) return 'generic';
    const lower = text.toLowerCase();

    let naukriScore = 0;
    if (/\bnaukri(?:\.com)?\b/i.test(lower)) naukriScore += 3;
    if (/skills?\s+highlighted\s+with\b.*?\bpreferred\s+key\s*skills?/i.test(lower)) naukriScore += 3;
    if (/^\s*role\s+category\s*:/im.test(text)) naukriScore += 2;
    if (/^\s*industry\s+type\s*:/im.test(text)) naukriScore += 2;
    if (/^\s*(?:ug|pg)\s*:/im.test(text)) naukriScore += 2;
    if (/^\s*key\s+skills\s*$/im.test(text)) naukriScore += 2;
    if (/lacs\s+p\.a\.|not\s+disclosed/i.test(lower)) naukriScore += 1;
    if (/\bjob\s+highlights\b/i.test(lower) && /\bdesired\s+candidate\s+profile\b/i.test(lower)) naukriScore += 2;

    let founditScore = 0;
    if (/\bfoundit(?:\.in)?\b|\bmonsterindia\b/i.test(lower)) founditScore += 3;
    if (/^\s*functional\s+area\s*:/im.test(text)) founditScore += 2;
    if (/^\s*job\s+details\s*$/im.test(text) && /^\s*industry\s*:/im.test(text)) founditScore += 2;
    if (/^\s*it\s+skills\s*$/im.test(text) || /^\s*skills\s*$/im.test(text)) founditScore += 1;
    if (/^\s*highlights\s*$/im.test(text) && /^\s*skills\s*$/im.test(text)) founditScore += 2;

    let indeedScore = 0;
    if (/\bindeed(?:\.com|\.co\.in)?\b/i.test(lower)) indeedScore += 3;
    if (/^\s*full\s+job\s+description\s*$/im.test(text)) indeedScore += 3;
    if (/^\s*job\s+type\s*:/im.test(text)) indeedScore += 2;
    if (/^\s*shift\s+and\s+schedule\s*:/im.test(text)) indeedScore += 2;
    if (/^\s*work\s+location\s*:/im.test(text)) indeedScore += 2;
    if (/^\s*[-•*]?\s*[a-z0-9.+#\/\s&-]{2,40}\s*:\s*\d+\+?\s*(?:years?|yrs?)\s*\((?:required|preferred)\)/im.test(text)) indeedScore += 3;

    const maxScore = Math.max(naukriScore, founditScore, indeedScore);
    if (maxScore < 2) return 'generic';
    if (naukriScore >= founditScore && naukriScore >= indeedScore) return 'naukri';
    if (indeedScore >= founditScore && indeedScore > naukriScore) return 'indeed';
    return 'foundit';
  }

  private static extractJobPostingJsonLd(raw: string): {
    title?: string;
    description?: string;
    skills?: string[];
    location?: string;
    employmentType?: string;
    experienceText?: string;
  } | null {
    if (!/<script[^>]+application\/ld\+json/i.test(raw)) return null;

    const rx = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    let m: RegExpExecArray | null;
    while ((m = rx.exec(raw)) !== null) {
      try {
        const parsed = JSON.parse(m[1].trim());
        const items = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of items) {
          if (!item || (item['@type'] !== 'JobPosting' && !String(item['@type'] || '').includes('JobPosting'))) {
            continue;
          }
          const loc =
            item.jobLocation?.address?.addressLocality ||
            item.jobLocation?.[0]?.address?.addressLocality ||
            '';
          let skills: string[] = [];
          if (typeof item.skills === 'string') {
            skills = item.skills.split(/[,;|]/).map((s: string) => s.trim()).filter(Boolean);
          } else if (Array.isArray(item.skills)) {
            skills = item.skills.map((s: any) => String(s).trim()).filter(Boolean);
          }
          const expMonths = item.experienceRequirements?.monthsOfExperience;
          const experienceText = typeof expMonths === 'number'
            ? `${Math.round(expMonths / 12)} years`
            : typeof item.experienceRequirements === 'string'
              ? item.experienceRequirements
              : undefined;
          return {
            title: typeof item.title === 'string' ? item.title.trim() : undefined,
            description: typeof item.description === 'string' ? this.htmlToCleanText(item.description) : undefined,
            skills,
            location: typeof loc === 'string' ? loc.trim() : undefined,
            employmentType: typeof item.employmentType === 'string' ? item.employmentType : undefined,
            experienceText,
          };
        }
      } catch {
        // Ignore malformed JSON-LD blocks
      }
    }
    return null;
  }

  static htmlToCleanText(raw: string): string {
    if (!raw) return '';
    const looksLikeHtml = /<(?:html|body|div|p|br|li|ul|ol|h[1-6]|span|section|article|table|tr|td)\b[^>]*>/i.test(raw);
    if (!looksLikeHtml) {
      return this.decodeHtmlEntities(raw).replace(/\r\n/g, '\n');
    }

    let text = raw
      .replace(/<script[\s\S]*?<\/script>/gi, '\n')
      .replace(/<style[\s\S]*?<\/style>/gi, '\n')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|h[1-6]|section|article|tr|header|footer|blockquote)>/gi, '\n')
      .replace(/<li[^>]*>/gi, '\n- ')
      .replace(/<\/li>/gi, '\n')
      .replace(/<\/(?:td|th)>/gi, ' ')
      .replace(/<[^>]+>/g, ' ');

    text = this.decodeHtmlEntities(text);
    return text
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  private static decodeHtmlEntities(text: string): string {
    return text
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&#x27;|&apos;/gi, "'")
      .replace(/&ndash;|&#8211;/gi, '-')
      .replace(/&mdash;|&#8212;/gi, '-')
      .replace(/&bull;|&#8226;/gi, '•')
      .replace(/&#(\d+);/g, (_m, code) => {
        const num = parseInt(code, 10);
        return num >= 32 && num <= 126 ? String.fromCharCode(num) : ' ';
      });
  }

  private static isPortalNoiseLine(line: string): boolean {
    if (!line || line.length <= 1) return true;
    return PORTAL_NOISE_PATTERNS.some((rx) => rx.test(line));
  }

  private static extractPortalTitle(
    inputTitle: string,
    lines: string[],
    sourcePortal: JDSourcePortal,
    jsonLdTitle?: string
  ): string {
    const trimmedInput = (inputTitle || '').trim();
    if (trimmedInput && trimmedInput.length >= 3) {
      return trimmedInput;
    }
    if (jsonLdTitle && jsonLdTitle.length >= 3) {
      return jsonLdTitle;
    }

    // 1. Check explicit Job Title / Position / Role declarations (never Role Category / Functional Area)
    let declaredRoleTitle = '';
    for (const line of lines) {
      const m = line.match(/^(?:job\s+title|project\s+role|position|designation|job\s+role)\s*[:\-]\s*(.+)$/i);
      if (m && m[1]) {
        return m[1].trim();
      }
      if (!declaredRoleTitle) {
        const roleMatch = line.match(/^role\s*[:\-]\s*(.+)$/i);
        if (roleMatch && roleMatch[1] && roleMatch[1].trim().length >= 3) {
          declaredRoleTitle = roleMatch[1].trim();
        }
      }
    }

    // 2. Inspect top header lines (Naukri / Foundit / Indeed place the exact posting title on line 1 before company/exp/location)
    const stopHeaderRx = /^(?:job\s+description|full\s+job\s+description|job\s+highlights|highlights|about\s+(?:the\s+)?(?:role|company)|summary|responsibilities|roles?\s*(?:&|and)\s*responsibilities|requirements|qualifications|key\s+skills|skills|job\s+details)/i;
    let topCandidate = '';
    for (let i = 0; i < Math.min(4, lines.length); i++) {
      const line = lines[i];
      if (stopHeaderRx.test(line)) break;
      if (METADATA_LABEL_RX.test(line)) continue;
      if (/^\d+\s*(?:-|to)\s*\d+\s*(?:years?|yrs?)/i.test(line)) continue;
      if (/^(?:full[\s-]?time|part[\s-]?time|contract|hybrid|remote|work\s+from\s+home)/i.test(line)) continue;
      if (/(?:pvt\.?\s*ltd|private\s+limited|solutions\s+pvt|technologies\s+(?:inc|llc|ltd)|inc\.|llc)\s*$/i.test(line)) continue;
      // Skip pure city lines like "Bengaluru, Hyderabad, Pune (Hybrid)"
      if (i > 0 && KNOWN_CITIES_RX.test(line) && !/\b(engineer|developer|architect|analyst|manager|consultant|specialist|lead|recruiter|designer|scientist|officer|administrator|tester|sdet)\b/i.test(line)) {
        continue;
      }
      const cleaned = line.replace(/^(?:job\s+description|jd|hiring\s+for)\s*[:\-]?\s*/i, '').trim();
      if (cleaned.length >= 4 && cleaned.length <= 100) {
        topCandidate = cleaned;
        break;
      }
    }

    // On Naukri/Foundit, the top line (e.g. "Senior Full Stack Developer - Java / React") is often more specific than footer "Role: Full Stack Developer"
    if (topCandidate && declaredRoleTitle) {
      const roleTokens = declaredRoleTitle.toLowerCase().split(/\s+/).filter((t) => t.length >= 3);
      const topLower = topCandidate.toLowerCase();
      if (
        sourcePortal !== 'generic' ||
        roleTokens.some((t) => topLower.includes(t)) ||
        topCandidate.length >= declaredRoleTitle.length
      ) {
        return topCandidate;
      }
    }

    return declaredRoleTitle || topCandidate;
  }

  private static extractPortalExperience(
    lines: string[],
    jsonLdExp?: string
  ): WrappedPortalJD['inferredExperience'] {
    const candidates = jsonLdExp ? [jsonLdExp, ...lines] : lines;

    for (const line of candidates) {
      if (/(?:lacs?\s+p\.?a\.?|lpa|₹|rs\.?|inr|\$|usd|a\s+year|per\s+annum|salary|ctc|pay\s*:)/i.test(line)) continue;
      if (/(?:posted|updated)\s*:/i.test(line) || /\b(?:days?|hours?|weeks?|months?)\s+ago\b/i.test(line)) continue;
      if (/15\s+years?\s+(?:full[\s-]time\s+)?education/i.test(line)) continue;

      // Range: "3 - 8 years", "0 - 2 Yrs", "4 to 9 Years"
      const rangeMatch = line.match(/(?:experience|exp)?\s*[:\-]?\s*(\d+)\s*(?:-|to)\s*(\d+)\s*(?:years?|yrs?)\b/i);
      if (rangeMatch) {
        const minY = parseInt(rangeMatch[1], 10);
        const maxY = parseInt(rangeMatch[2], 10);
        if (minY <= 40 && maxY <= 45 && maxY >= minY) {
          return {
            minYears: minY,
            maxYears: maxY,
            rawSnippet: rangeMatch[0].trim(),
          };
        }
      }
    }

    // Single minimum fallback (only when explicit experience label or standalone header line)
    for (const line of candidates) {
      if (/(?:lacs?\s+p\.?a\.?|lpa|₹|rs\.?|inr|\$|usd|a\s+year|per\s+annum|salary|ctc|pay\s*:)/i.test(line)) continue;
      if (/15\s+years?\s+(?:full[\s-]time\s+)?education/i.test(line)) continue;
      // Skip Indeed per-skill experience lines here so they don't overwrite overall exp range unless handled by JDIntelligenceService
      if (/^[-•*]?\s*[a-z0-9.+#\/\s&-]{2,40}\s*:\s*\d+\+?\s*(?:years?|yrs?)\s*\((?:required|preferred)\)/i.test(line)) {
        continue;
      }

      const singleMatch =
        line.match(/^(?:experience|exp)\s*[:\-]\s*(\d+)\+?\s*(?:years?|yrs?)\b/i) ||
        line.match(/\b(\d+)\+\s*(?:years?|yrs?)\s+(?:of\s+)?(?:relevant\s+|hands[\s-]on\s+|total\s+)?experience\b/i);
      if (singleMatch) {
        const minY = parseInt(singleMatch[1], 10);
        if (minY <= 40) {
          return {
            minYears: minY,
            maxYears: null,
            rawSnippet: line.trim(),
          };
        }
      }
    }

    return null;
  }

  private static extractPortalLocation(
    lines: string[],
    fullText: string,
    jsonLdLocation?: string
  ): { location: string; openToRemote: boolean } {
    const openToRemote = /\b(remote|hybrid|work\s+from\s+home|wfh)\b/i.test(fullText);

    // 1. Explicit Work Location / Location line
    for (const line of lines) {
      const m = line.match(/^(?:work\s+location|job\s+location|location|hiring\s+office\s+located\s+in)\s*[:\-]?\s*(.+)$/i);
      if (m && m[1]) {
        const cityMatch = m[1].match(KNOWN_CITIES_RX);
        if (cityMatch && cityMatch[0]) {
          return { location: cityMatch[0], openToRemote };
        }
        const cleaned = m[1].replace(/^(?:in|hybrid\s+remote\s+in|on-site\s+in)\s+/i, '').split(',')[0].trim();
        if (cleaned && cleaned.length <= 40 && !/^(remote|hybrid)$/i.test(cleaned)) {
          return { location: cleaned, openToRemote };
        }
      }
    }

    // 2. City mention in text or JSON-LD
    if (jsonLdLocation) {
      return { location: jsonLdLocation, openToRemote };
    }
    const cityMatch = fullText.match(KNOWN_CITIES_RX);
    const location = cityMatch ? cityMatch.find((c) => !/^remote$/i.test(c)) || '' : '';
    return { location, openToRemote };
  }

  private static extractEmploymentType(
    fullText: string,
    jsonLdType?: string
  ): 'full_time' | 'contract' | 'any' {
    const combined = `${jsonLdType || ''} ${fullText}`;
    if (/\b(?:contract|contractor|c2h|contract[\s-]to[\s-]hire|freelance|temporary)\b/i.test(combined)) {
      if (!/\bfull[\s-]?time\b/i.test(combined)) {
        return 'contract';
      }
      return 'any';
    }
    return 'full_time';
  }

  private static extractPortalSkillTags(
    lines: string[],
    _sourcePortal: JDSourcePortal,
    jsonLdSkills?: string[]
  ): PortalSkillTag[] {
    const tags: PortalSkillTag[] = [];
    const seen = new Set<string>();

    const addTag = (rawName: string, isMandatory: boolean, minYearsExperience: number | null, rawSnippet: string) => {
      const cleaned = rawName
        .replace(/^[-•*\d.)\s]+/, '')
        .replace(/\s*\((?:required|preferred|mandatory|optional|nice\s+to\s+have)\)\s*$/i, '')
        .replace(/[.,;:\-]+$/, '')
        .trim();
      if (!cleaned || cleaned.length < 2 || cleaned.length > 50) return;
      if (/^(?:na|n\/a|none|nil|any|etc|skills?)$/i.test(cleaned)) return;
      // Reject prose sentences or metadata headers
      if (METADATA_LABEL_RX.test(cleaned)) return;
      if (cleaned.split(/\s+/).length > 5) return;

      const compact = cleaned.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (compact.length < 2 || seen.has(compact)) return;
      seen.add(compact);

      tags.push({
        skillName: cleaned,
        isMandatory,
        minYearsExperience,
        rawSnippet,
        section: isMandatory ? 'requirements' : 'preferred',
      });
    };

    const splitAndAdd = (segment: string, isMandatory: boolean, minYears: number | null, rawSnippet: string) => {
      if (!segment || /^(?:na|n\/a|none|nil)$/i.test(segment.trim())) return;
      // Handle parenthetical options e.g. "Python (FastAPI, Django)"
      const parenContents: string[] = [];
      const stripped = segment.replace(/\(([^)]+)\)/g, (_m, inner) => {
        if (inner && !/^(?:required|preferred|mandatory|optional|ml|ai|dl|hr|qa|ca|it|eic|iga|iam|ars|sod)$/i.test(inner.trim())) {
          parenContents.push(inner);
        }
        return '';
      });

      const parts = stripped
        .split(/\s*(?:,|\||•|\bor\b|\band\b)\s*/i)
        .map((p) => p.trim())
        .filter(Boolean);

      for (const p of parts) {
        if (p.includes('/') && !/\b(ci\/cd|ai\s*\/\s*ml|b2b\/b2c|s\/4hana|bw\/4hana|ui\/ux|ux\/ui|pl\/sql|t\/sql|hl7\/fhir|as\/400)\b/i.test(p)) {
          p.split(/\s*\/\s*/).forEach((sub) => addTag(sub, isMandatory, minYears, rawSnippet));
        } else {
          addTag(p, isMandatory, minYears, rawSnippet);
        }
      }

      for (const inner of parenContents) {
        inner
          .split(/\s*(?:,|\/|\bor\b|\band\b)\s*/i)
          .forEach((sub) => addTag(sub, isMandatory, minYears, rawSnippet));
      }
    };

    if (jsonLdSkills && jsonLdSkills.length > 0) {
      for (const sk of jsonLdSkills) {
        splitAndAdd(sk, true, null, sk);
      }
    }

    // 1. Extract Indeed-style qualification lines: "- AWS: 3 years (Required)" or "Kubernetes: 2 years (Preferred)"
    for (const line of lines) {
      const indeedMatch = line.match(
        /^[-•*]?\s*([A-Za-z0-9.+#\/\s&-]{2,45}?)\s*:\s*(\d+)\+?\s*(?:years?|yrs?)\s*(?:\((required|preferred)\))?$/i
      );
      if (indeedMatch) {
        const rawSkillPart = indeedMatch[1].trim();
        const yrs = parseInt(indeedMatch[2], 10);
        const tier = (indeedMatch[3] || 'required').toLowerCase();
        const isMand = tier !== 'preferred';
        if (!/^(?:experience|total\s+work|work\s+experience)$/i.test(rawSkillPart)) {
          splitAndAdd(rawSkillPart, isMand, yrs, line);
        }
      }
    }

    // 2. Extract Naukri / Foundit / Indeed Key Skills & Skill Tag blocks (with or without colon, bulleted or newline-separated pills)
    let activeSkillBlockMode: 'mandatory' | 'optional' | null = null;
    const stopBlockRx = /^(?:about\s+company|company\s+info|job\s+details|job\s+description|roles?\s*(?:&|and)\s*responsibilities|responsibilities|education|educational\s+qualification|ug\s*:|pg\s*:|doctorate\s*:|role\s*:|role\s+category\s*:|industry\s*(?:type)?\s*:|department\s*:|functional\s+area\s*:|employment\s+type\s*:|job\s+type\s*:|benefits|perks|pay\s*:|salary\s*:|shift\s+and\s+schedule\s*:|work\s+location\s*:|additional\s+information|minimum\s+\d+)/i;

    for (const line of lines) {
      if (stopBlockRx.test(line)) {
        activeSkillBlockMode = null;
        continue;
      }

      const mandHeader = line.match(
        /^(?:must[\s-]+have(?:\s+skills?)?|mandatory\s+(?:core\s+)?skills?|required\s+skills?|core\s+skills?|primary\s+skills?)\s*(?::\s*(.*))?$/i
      );
      if (mandHeader) {
        activeSkillBlockMode = 'mandatory';
        if (mandHeader[1]) splitAndAdd(mandHeader[1], true, null, line);
        continue;
      }

      const optHeader = line.match(
        /^(?:good[\s-]+to[\s-]+have(?:\s+skills?)?|preferred\s+(?:key\s*)?skills?|nice[\s-]+to[\s-]+have(?:\s+skills?)?|desired\s+skills?|secondary\s+skills?)\s*(?::\s*(.*))?$/i
      );
      if (optHeader) {
        activeSkillBlockMode = 'optional';
        if (optHeader[1]) splitAndAdd(optHeader[1], false, null, line);
        continue;
      }

      const neutralHeader = line.match(
        /^(?:key\s+skills?|it\s+skills?|technical\s+skills?|skills?\s+required|technologies|tools?\s*(?:&|and)\s*technologies?|skills?)\s*(?::\s*(.*))?$/i
      );
      if (neutralHeader) {
        activeSkillBlockMode = 'mandatory';
        if (neutralHeader[1]) splitAndAdd(neutralHeader[1], true, null, line);
        continue;
      }

      if (activeSkillBlockMode) {
        const isMandatory = activeSkillBlockMode === 'mandatory';
        const isBullet = /^[-•*]/.test(line);
        const cleanPill = line.replace(/^[-•*]\s*/, '').trim();
        const wordCount = cleanPill.split(/\s+/).length;

        // Accept bulleted short items OR unbulleted Naukri/Foundit pill tags (1-5 words, no trailing period sentence)
        if ((isBullet && cleanPill.length <= 75) || (!isBullet && wordCount <= 5 && cleanPill.length <= 45 && !/[.!?]$/.test(cleanPill))) {
          splitAndAdd(cleanPill, isMandatory, null, line);
        } else if (cleanPill.length > 75 || wordCount > 8) {
          activeSkillBlockMode = null;
        }
      }
    }

    return tags;
  }

  private static extractPortalEducation(lines: string[]): string[] {
    const hints: string[] = [];
    for (const line of lines) {
      const m = line.match(/^(?:ug|pg|doctorate|education|educational\s+qualification)\s*:\s*(.+)$/i);
      if (m && m[1] && !/not\s+required/i.test(m[1])) {
        hints.push(m[1].trim());
      }
    }
    return hints;
  }
}
