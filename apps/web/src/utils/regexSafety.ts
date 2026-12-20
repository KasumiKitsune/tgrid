export const MAX_REGEX_PATTERN_LENGTH = 512;

function parseBraceRepeat(
  pattern: string,
  braceStart: number
): { endIdx: number; min: number; max: number } | null {
  if (pattern[braceStart] !== '{') return null;
  const closeIdx = pattern.indexOf('}', braceStart + 1);
  if (closeIdx < 0) return null;
  const inner = pattern.slice(braceStart + 1, closeIdx);
  const m = /^(\d+)(?:,(\d*))?$/.exec(inner);
  if (!m) return null;
  const min = parseInt(m[1], 10);
  const max =
    m[2] === undefined ? min : m[2] === '' ? Number.POSITIVE_INFINITY : parseInt(m[2], 10);
  if (Number.isNaN(min) || Number.isNaN(max) || max < min) return null;
  let endIdx = closeIdx;
  if (pattern[endIdx + 1] === '?') endIdx += 1;
  return { endIdx, min, max };
}

function readTrailingQuantifier(
  pattern: string,
  idxAfterAtom: number
): { nextIdx: number; min: number; max: number } | null {
  const ch = pattern[idxAfterAtom];
  if (ch === '+') {
    const lazy = pattern[idxAfterAtom + 1] === '?' ? 1 : 0;
    return { nextIdx: idxAfterAtom + 1 + lazy, min: 1, max: Number.POSITIVE_INFINITY };
  }
  if (ch === '*') {
    const lazy = pattern[idxAfterAtom + 1] === '?' ? 1 : 0;
    return { nextIdx: idxAfterAtom + 1 + lazy, min: 0, max: Number.POSITIVE_INFINITY };
  }
  if (ch === '?') {
    const lazy = pattern[idxAfterAtom + 1] === '?' ? 1 : 0;
    return { nextIdx: idxAfterAtom + 1 + lazy, min: 0, max: 1 };
  }
  if (ch === '{') {
    const br = parseBraceRepeat(pattern, idxAfterAtom);
    if (br) {
      return { nextIdx: br.endIdx + 1, min: br.min, max: br.max };
    }
  }
  return null;
}

function skipEscape(pattern: string, idx: number): number {
  const next = pattern[idx + 1];
  if (!next) return pattern.length;
  if ((next === 'u' || next === 'p' || next === 'P') && pattern[idx + 2] === '{') {
    const closeIdx = pattern.indexOf('}', idx + 3);
    if (closeIdx >= 0) return closeIdx + 1;
  }
  if (next === 'k' && pattern[idx + 2] === '<') {
    const closeIdx = pattern.indexOf('>', idx + 3);
    if (closeIdx >= 0) return closeIdx + 1;
  }
  return idx + 2;
}

/**
 * Intercepts nested quantifiers (e.g. `(x+)+`, `([a-z]+)*`, `(a?)+`, `(a|a)+`)
 * that trigger exponential backtracking on non-matching input.
 */
export function detectCatastrophicRegex(pattern: string): string | null {
  if (pattern.length > MAX_REGEX_PATTERN_LENGTH) {
    return `正则表达式过长（超过 ${MAX_REGEX_PATTERN_LENGTH} 字符），请精简后再试`;
  }

  interface GroupFrame {
    isLookaround: boolean;
    hasMultiRepeatInside: boolean;
    hasNullableBranch: boolean;
    curBranchRequiredAtoms: number;
    branchTexts: string[];
    branchStartIdx: number;
  }

  const stack: GroupFrame[] = [];
  let inCharClass = false;

  for (let i = 0; i < pattern.length; ) {
    const ch = pattern[i];

    if (ch === '\\') {
      i = skipEscape(pattern, i);
      if (!inCharClass && stack.length > 0) {
        const q = readTrailingQuantifier(pattern, i);
        if (q) {
          const top = stack[stack.length - 1];
          if (q.max > 1) top.hasMultiRepeatInside = true;
          if (q.min > 0) top.curBranchRequiredAtoms += 1;
          i = q.nextIdx;
        } else {
          stack[stack.length - 1].curBranchRequiredAtoms += 1;
        }
      }
      continue;
    }

    if (inCharClass) {
      if (ch === ']') {
        inCharClass = false;
        i += 1;
        if (stack.length > 0) {
          const q = readTrailingQuantifier(pattern, i);
          if (q) {
            const top = stack[stack.length - 1];
            if (q.max > 1) top.hasMultiRepeatInside = true;
            if (q.min > 0) top.curBranchRequiredAtoms += 1;
            i = q.nextIdx;
          } else {
            stack[stack.length - 1].curBranchRequiredAtoms += 1;
          }
        }
      } else {
        i += 1;
      }
      continue;
    }

    if (ch === '[') {
      inCharClass = true;
      i += 1;
      continue;
    }

    if (ch === '(') {
      let headerLen = 1;
      let isLookaround = false;
      if (pattern[i + 1] === '?') {
        if (pattern[i + 2] === ':' || pattern[i + 2] === '=' || pattern[i + 2] === '!') {
          isLookaround = pattern[i + 2] === '=' || pattern[i + 2] === '!';
          headerLen = 3;
        } else if (
          pattern[i + 2] === '<' &&
          (pattern[i + 3] === '=' || pattern[i + 3] === '!')
        ) {
          isLookaround = true;
          headerLen = 4;
        } else if (pattern[i + 2] === '<') {
          const gt = pattern.indexOf('>', i + 3);
          if (gt > i + 3) {
            headerLen = gt - i + 1;
          }
        }
      }
      const contentStart = i + headerLen;
      stack.push({
        isLookaround,
        hasMultiRepeatInside: false,
        hasNullableBranch: false,
        curBranchRequiredAtoms: 0,
        branchTexts: [],
        branchStartIdx: contentStart
      });
      i = contentStart;
      continue;
    }

    if (ch === '|' && stack.length > 0) {
      const top = stack[stack.length - 1];
      top.branchTexts.push(pattern.slice(top.branchStartIdx, i));
      if (top.curBranchRequiredAtoms === 0) {
        top.hasNullableBranch = true;
      }
      top.curBranchRequiredAtoms = 0;
      top.branchStartIdx = i + 1;
      i += 1;
      continue;
    }

    if (ch === ')') {
      const closeParenIdx = i;
      const closed = stack.pop();
      i += 1;
      const q = readTrailingQuantifier(pattern, i);
      if (q) {
        i = q.nextIdx;
      }

      if (closed) {
        closed.branchTexts.push(pattern.slice(closed.branchStartIdx, closeParenIdx));
        const groupNullable = closed.hasNullableBranch || closed.curBranchRequiredAtoms === 0;
        const isGroupRepeated = Boolean(q && q.max > 1);

        if (!closed.isLookaround && isGroupRepeated) {
          if (closed.hasMultiRepeatInside) {
            return '检测到嵌套量词（如 (x+)+），易引发回溯卡死，请简化表达式';
          }
          if (groupNullable) {
            return '检测到可匹配空串的重复分组（如 (a?)+），易引发回溯卡死，请简化表达式';
          }
          const normalizedBranches = closed.branchTexts
            .map((b) => b.trim())
            .filter((b) => b.length > 0);
          if (new Set(normalizedBranches).size < normalizedBranches.length) {
            return '检测到重复分支量词（如 (a|a)+），易引发回溯卡死，请合并重复分支';
          }
        }

        if (stack.length > 0 && !closed.isLookaround) {
          const parent = stack[stack.length - 1];
          if (closed.hasMultiRepeatInside || isGroupRepeated) {
            parent.hasMultiRepeatInside = true;
          }
          const minRepeat = q ? q.min : 1;
          if (!groupNullable && minRepeat > 0) {
            parent.curBranchRequiredAtoms += 1;
          }
        }
      }
      continue;
    }

    if (ch === '^' || ch === '$') {
      i += 1;
      continue;
    }

    // Ordinary character or `.` atom
    i += 1;
    const q = readTrailingQuantifier(pattern, i);
    if (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (q) {
        if (q.max > 1) top.hasMultiRepeatInside = true;
        if (q.min > 0) top.curBranchRequiredAtoms += 1;
      } else {
        top.curBranchRequiredAtoms += 1;
      }
    }
    if (q) {
      i = q.nextIdx;
    }
  }

  return null;
}
