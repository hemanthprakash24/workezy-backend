export type BooleanAstNode =
  | { type: 'TERM'; value: string; quoted: boolean }
  | { type: 'NOT'; operand: BooleanAstNode }
  | { type: 'AND'; left: BooleanAstNode; right: BooleanAstNode }
  | { type: 'OR'; left: BooleanAstNode; right: BooleanAstNode };

export interface BooleanToken {
  type: 'TERM' | 'AND' | 'OR' | 'NOT' | 'LPAREN' | 'RPAREN';
  value: string;
  quoted?: boolean;
}

export class BooleanQuerySyntaxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BooleanQuerySyntaxError';
  }
}

const MAX_QUERY_LENGTH = 2000;
const MAX_TERMS = 50;

/**
 * Tokenize a recruiter keyword or Boolean search expression while preserving:
 * - Double and single quoted phrases (with escaped quotes)
 * - Parentheses and Boolean operators (AND, OR, NOT)
 * - Multi-word unquoted skill phrases between operators (e.g. Blue Prism OR UiPath)
 * - Punctuation-sensitive technologies (C++, C#, .NET, Node.js, CI/CD)
 */
export function tokenizeBooleanQuery(rawInput: string): BooleanToken[] {
  const input = String(rawInput || '').trim();
  if (!input) return [];
  if (input.length > MAX_QUERY_LENGTH) {
    throw new BooleanQuerySyntaxError(`Search query exceeds maximum length of ${MAX_QUERY_LENGTH} characters.`);
  }

  const tokens: BooleanToken[] = [];
  let i = 0;
  let buffer = '';

  const flushBuffer = () => {
    const trimmed = buffer.trim();
    buffer = '';
    if (!trimmed) return;
    // Split on commas, semicolons, newlines if present inside unquoted buffer
    const parts = trimmed
      .split(/[,;\n\r]+/)
      .map((p) => p.trim())
      .filter(Boolean);
    for (let idx = 0; idx < parts.length; idx++) {
      if (idx > 0) {
        // Comma/semicolon acts as explicit separator; caller decides list vs AND
      }
      tokens.push({ type: 'TERM', value: parts[idx], quoted: false });
    }
  };

  while (i < input.length) {
    const ch = input[i];

    // Quoted phrase ("..." or '...')
    if (ch === '"' || ch === "'") {
      flushBuffer();
      const quoteChar = ch;
      i++;
      let phrase = '';
      let closed = false;
      while (i < input.length) {
        const cur = input[i];
        if (cur === '\\' && i + 1 < input.length) {
          phrase += input[i + 1];
          i += 2;
          continue;
        }
        if (cur === quoteChar) {
          closed = true;
          i++;
          break;
        }
        phrase += cur;
        i++;
      }
      if (!closed) {
        throw new BooleanQuerySyntaxError(`Unclosed ${quoteChar === '"' ? 'double' : 'single'} quote in search expression.`);
      }
      const cleanPhrase = phrase.trim();
      if (!cleanPhrase) {
        throw new BooleanQuerySyntaxError('Empty quoted phrase is not allowed.');
      }
      tokens.push({ type: 'TERM', value: cleanPhrase, quoted: true });
      continue;
    }

    if (ch === '(') {
      flushBuffer();
      tokens.push({ type: 'LPAREN', value: '(' });
      i++;
      continue;
    }

    if (ch === ')') {
      flushBuffer();
      tokens.push({ type: 'RPAREN', value: ')' });
      i++;
      continue;
    }

    // Check for standalone Boolean operators: AND, OR, NOT (word-bounded)
    if (/\s/.test(ch) || buffer.length === 0) {
      const rest = input.slice(i);
      const opMatch = rest.match(/^\s*(AND|OR|NOT)(?=\s|\(|"|'|$)/i);
      if (opMatch && (buffer.length === 0 || /\s$/.test(buffer) || /\s/.test(ch))) {
        flushBuffer();
        const op = opMatch[1].toUpperCase() as 'AND' | 'OR' | 'NOT';
        tokens.push({ type: op, value: op });
        i += opMatch[0].length;
        continue;
      }
    }

    buffer += ch;
    i++;
  }

  flushBuffer();

  const termCount = tokens.filter((t) => t.type === 'TERM').length;
  if (termCount > MAX_TERMS) {
    throw new BooleanQuerySyntaxError(`Search query contains too many terms (${termCount}; max ${MAX_TERMS}).`);
  }

  return tokens;
}

/**
 * Parse a Boolean search expression into a safe AST.
 * Precedence: NOT > AND > OR.
 */
export function parseBooleanQuery(rawInput: string): BooleanAstNode | null {
  const tokens = tokenizeBooleanQuery(rawInput);
  if (tokens.length === 0) return null;

  let pos = 0;

  const peek = (): BooleanToken | undefined => tokens[pos];
  const consume = (): BooleanToken => tokens[pos++];

  const parseOr = (): BooleanAstNode => {
    let left = parseAnd();
    while (peek()?.type === 'OR') {
      consume();
      const right = parseAnd();
      left = { type: 'OR', left, right };
    }
    return left;
  };

  const parseAnd = (): BooleanAstNode => {
    let left = parseNot();
    while (peek()?.type === 'AND' || peek()?.type === 'NOT') {
      if (peek()?.type === 'AND') consume();
      const right = parseNot();
      left = { type: 'AND', left, right };
    }
    return left;
  };

  const parseNot = (): BooleanAstNode => {
    if (peek()?.type === 'NOT') {
      consume();
      const operand = parseNot();
      return { type: 'NOT', operand };
    }
    return parsePrimary();
  };

  const parsePrimary = (): BooleanAstNode => {
    const tok = peek();
    if (!tok) {
      throw new BooleanQuerySyntaxError('Unexpected end of Boolean expression.');
    }
    if (tok.type === 'LPAREN') {
      consume();
      if (peek()?.type === 'RPAREN') {
        throw new BooleanQuerySyntaxError('Empty parentheses "()" are not allowed.');
      }
      const expr = parseOr();
      if (peek()?.type !== 'RPAREN') {
        throw new BooleanQuerySyntaxError('Missing closing parenthesis ")".');
      }
      consume();
      return expr;
    }
    if (tok.type === 'TERM') {
      consume();
      return { type: 'TERM', value: tok.value, quoted: Boolean(tok.quoted) };
    }
    throw new BooleanQuerySyntaxError(`Unexpected token "${tok.value}" in Boolean expression.`);
  };

  const ast = parseOr();
  if (pos < tokens.length) {
    throw new BooleanQuerySyntaxError(`Unexpected token "${tokens[pos].value}" in Boolean expression.`);
  }
  return ast;
}

/**
 * Extract flat list of skill terms from a comma/semicolon/Boolean input,
 * preserving quoted phrases and ignoring Boolean operators.
 */
export function extractTermsFromQuery(rawInput: string): Array<{ term: string; quoted: boolean }> {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return [];

  // If input has no explicit Boolean operators or parens, support comma/semicolon lists directly
  const hasBooleanSyntax = /\b(AND|OR|NOT)\b|[()]/i.test(trimmed);
  if (hasBooleanSyntax) {
    const ast = parseBooleanQuery(trimmed);
    const terms: Array<{ term: string; quoted: boolean }> = [];
    const walk = (node: BooleanAstNode | null) => {
      if (!node) return;
      if (node.type === 'TERM') {
        terms.push({ term: node.value, quoted: node.quoted });
      } else if (node.type === 'NOT') {
        walk(node.operand);
      } else {
        walk(node.left);
        walk(node.right);
      }
    };
    walk(ast);
    return terms;
  }

  const tokens = tokenizeBooleanQuery(trimmed);
  return tokens
    .filter((t) => t.type === 'TERM')
    .map((t) => ({ term: t.value, quoted: Boolean(t.quoted) }));
}

/**
 * Evaluate a parsed Boolean AST against a deterministic term matcher.
 */
export function evaluateBooleanAst(
  node: BooleanAstNode | null,
  matchTerm: (term: string, quoted: boolean) => boolean
): boolean {
  if (!node) return true;
  switch (node.type) {
    case 'TERM':
      return matchTerm(node.value, node.quoted);
    case 'NOT':
      return !evaluateBooleanAst(node.operand, matchTerm);
    case 'AND':
      return evaluateBooleanAst(node.left, matchTerm) && evaluateBooleanAst(node.right, matchTerm);
    case 'OR':
      return evaluateBooleanAst(node.left, matchTerm) || evaluateBooleanAst(node.right, matchTerm);
  }
}
