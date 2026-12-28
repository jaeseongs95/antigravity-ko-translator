'use strict';

const {
  resolveLastHangulJongseong,
  selectKoreanParticleByJongseong,
} = require('../../core/text-tokenizer');

const INLINE_PROTECTED_DOM_SELECTOR = 'code, pre, kbd, a, span.font-mono';
const WHOLE_CODE_BLOCK_SELECTOR =
  'pre, code, .code-block, .shiki, .cm-editor, .monaco-editor, .xterm, [class*="language-"], [data-code-block], [data-diff-line]';
const CODE_PLACEHOLDER_RESTORE_REGEX = /[⟦[【]\s*C(\d+)\s*[⟧\]】]/gi;
const LEADING_PARTICLE_AFTER_CODE_REGEX =
  /^(\(으\)로|\(을\)를|\(이\)가|\(은\)는|\(과\)와|으로|로|와|과|를|을|가|이|는|은)(?=$|[\s.,;:!?)])/;

function isDirectProtectedCodeElement(el) {
  if (!el || el.nodeType !== 1) return false;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'PRE' || tag === 'CODE' || tag === 'STYLE' || tag === 'SCRIPT') return true;
  if (typeof el.matches === 'function') {
    try {
      if (el.matches(WHOLE_CODE_BLOCK_SELECTOR)) return true;
    } catch {
      // Malformed/unsupported CSS selector engine must fail safe to non-matching.
    }
  }
  return false;
}

function isWholeProtectedCodeBlock(rootEl) {
  let cur = rootEl;
  for (let depth = 0; depth < 16 && cur && cur.nodeType === 1; depth += 1) {
    const tag = String(cur.tagName || '').toUpperCase();
    if (tag === 'PRE' || tag === 'CODE' || tag === 'STYLE' || tag === 'SCRIPT') return true;
    if (typeof cur.matches === 'function') {
      try {
        if (cur.matches(WHOLE_CODE_BLOCK_SELECTOR)) return true;
      } catch {
        // Malformed/unsupported CSS selector engine must fail safe to non-matching.
      }
    }
    if (typeof cur.querySelector !== 'function') return false;
    try {
      // Wrapper div whose sole substantive element is a <pre> or code-viewer container
      const elChildren = cur.children || [];
      let soleChild = null;
      for (let i = 0; i < elChildren.length; i += 1) {
        const ch = elChildren[i];
        if (!ch || ch.tagName === 'STYLE' || ch.tagName === 'SCRIPT') continue;
        if (soleChild !== null) return false;
        soleChild = ch;
      }
      if (!soleChild || soleChild === cur) return false;
      const nodes = cur.childNodes || [];
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        if (n && n.nodeType === 3 && n.nodeValue && n.nodeValue.trim()) {
          return false;
        }
      }
      cur = soleChild;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Tokenizes a DOM block element into placeholder text (`⟦C#⟧`) and cloned protected inline DOM nodes.
 *
 * @param {Element} blockEl
 * @param {Document | null} [_targetDoc=null]
 * @returns {{ tokenizedText: string, savedNodes: Node[], skipTranslation: boolean }}
 */
function tokenizeBlockElement(blockEl, _targetDoc = null) {
  if (!blockEl || typeof blockEl.cloneNode !== 'function') {
    return { tokenizedText: '', savedNodes: [], skipTranslation: false };
  }
  if (isWholeProtectedCodeBlock(blockEl)) {
    return { tokenizedText: '', savedNodes: [], skipTranslation: true };
  }
  const savedNodes = [];
  const parts = [];
  const stack = [];
  const rootChildren = blockEl.childNodes || [];
  if (rootChildren.length === 0) {
    return {
      tokenizedText: String(blockEl.textContent || '').trim(),
      savedNodes: [],
      skipTranslation: false,
    };
  }
  for (let i = rootChildren.length - 1; i >= 0; i -= 1) {
    stack.push(rootChildren[i]);
  }
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) continue;
    if (cur.nodeType === 3) {
      parts.push('' + String(cur.nodeValue || ''));
      continue;
    }
    if (cur.nodeType === 1) {
      let isProtected = false;
      if (typeof cur.matches === 'function') {
        try {
          isProtected = Boolean(cur.matches(INLINE_PROTECTED_DOM_SELECTOR));
        } catch {
          isProtected = false;
        }
      }
      if (isProtected) {
        savedNodes.push(cur.cloneNode(true));
        parts.push(null);
        continue;
      }
      const ch = cur.childNodes || [];
      for (let i = ch.length - 1; i >= 0; i -= 1) {
        stack.push(ch[i]);
      }
    }
  }
  const tokenQueue = [];
  for (let i = savedNodes.length - 1; i >= 0; i -= 1) {
    tokenQueue.push(`⟦C${i}⟧`);
  }
  let outText = '';
  for (let i = 0; i < parts.length; i += 1) {
    const seg = parts[i];
    outText += seg === null ? tokenQueue.pop() || '' : seg;
  }
  return { tokenizedText: outText.trim(), savedNodes, skipTranslation: false };
}

function adjustTrailingParticle(segText, prevRestoredNodeText) {
  if (!prevRestoredNodeText) return segText;
  const jong = resolveLastHangulJongseong(prevRestoredNodeText);
  return segText.replace(LEADING_PARTICLE_AFTER_CODE_REGEX, (m) =>
    selectKoreanParticleByJongseong(jong, m)
  );
}

/**
 * Rebuilds a translated read-only overlay element restoring cloned inline protected nodes without using `innerHTML`.
 *
 * @param {Element} origEl
 * @param {Node[]} savedNodes
 * @param {string} translatedText
 * @param {Document | null} [_targetDoc=null]
 * @returns {Element}
 */
function buildTranslatedBlockElement(origEl, savedNodes, translatedText, _targetDoc = null) {
  const out = origEl.cloneNode(false);
  const text = '' + (translatedText || '');
  const nodes = Array.isArray(savedNodes) ? savedNodes : [];
  if (nodes.length === 0 || typeof out.append !== 'function') {
    out.textContent = text;
    return out;
  }

  const CODE_PLACEHOLDER_RESTORE_RE = /[⟦[【]\s*C(\d+)\s*[⟧\]】]/gi;
  let lastIndex = 0;
  let prevRestoredNodeText = null;

  const savedNodeMap = new Map();
  for (const [idx, savedNodeItem] of nodes.entries()) {
    savedNodeMap.set(String(idx), savedNodeItem);
  }

  let match;
  while ((match = CODE_PLACEHOLDER_RESTORE_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      const segText = text.slice(lastIndex, match.index);
      if (segText) {
        out.append(adjustTrailingParticle(segText, prevRestoredNodeText));
        prevRestoredNodeText = null;
      }
    } else {
      prevRestoredNodeText = null;
    }
    const idxKey = String(Number.parseInt(match[1], 10));
    const savedNode = savedNodeMap.get(idxKey);
    if (savedNode) {
      const nodeClone = savedNode.cloneNode(true);
      out.append(nodeClone);
      prevRestoredNodeText = '' + (nodeClone.textContent || '');
    } else {
      out.append(match[0]);
      prevRestoredNodeText = null;
    }
    lastIndex = CODE_PLACEHOLDER_RESTORE_RE.lastIndex;
  }
  if (lastIndex < text.length) {
    const tailText = text.slice(lastIndex);
    if (tailText) {
      out.append(adjustTrailingParticle(tailText, prevRestoredNodeText));
    }
  }

  return out;
}

module.exports = {
  INLINE_PROTECTED_DOM_SELECTOR,
  WHOLE_CODE_BLOCK_SELECTOR,
  isWholeProtectedCodeBlock,
  tokenizeBlockElement,
  buildTranslatedBlockElement,
};
