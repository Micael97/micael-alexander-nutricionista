/**
 * Extração inteligente de texto para o Modo Leitura (Refluxo) e ancoragem de grifos.
 *
 * Responsabilidades:
 * 1. Converter `page.getTextContent()` do PDF.js em blocos limpos (títulos e parágrafos),
 *    unindo palavras hifenizadas na quebra de linha e respeitando ordem visual.
 * 2. Capturar `selectedText`, `contextBefore` e `contextAfter` a partir da seleção do usuário.
 * 3. Ancorar grifos salvos no texto (tanto no Modo Refluxo quanto na camada de texto do PDF)
 *    usando correspondência exata + desambiguação por contexto.
 */

function normalizeWhitespace(str = '') {
  return String(str).replace(/\s+/g, ' ').trim();
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Reconstrói parágrafos e títulos limpos a partir dos itens de texto de uma página do PDF.js.
 * @param {{ items: Array<any> }} textContent
 * @returns {{ blocks: Array<{ type: 'heading' | 'paragraph', text: string }>, fullText: string }}
 */
export function extractReflowBlocks(textContent) {
  const rawItems = (textContent?.items || []).filter(
    (item) => item && typeof item.str === 'string' && item.str.trim().length > 0
  );

  if (rawItems.length === 0) {
    return { blocks: [], fullText: '' };
  }

  // Extrai coordenadas visuais (x, y, fontHeight) de cada fragmento
  const positioned = rawItems.map((item) => {
    const t = item.transform || [1, 0, 0, 1, 0, 0];
    const fontHeight = Math.max(6, Math.hypot(t[2], t[3]) || Math.abs(t[0]) || 12);
    return {
      str: item.str,
      x: t[4] || 0,
      y: t[5] || 0,
      width: item.width || 0,
      fontHeight,
      hasEOL: Boolean(item.hasEOL),
    };
  });

  // Calcula altura mediana de fonte da página para diferenciar títulos do corpo de texto
  const sortedHeights = positioned.map((p) => p.fontHeight).sort((a, b) => a - b);
  const medianFontHeight = sortedHeights[Math.floor(sortedHeights.length * 0.5)] || 12;

  // Agrupa fragmentos em linhas visuais com tolerância de baseline
  const lines = [];
  for (const item of positioned) {
    const lastLine = lines[lines.length - 1];
    const baselineTolerance = Math.max(3, item.fontHeight * 0.42);

    if (lastLine && Math.abs(lastLine.y - item.y) <= baselineTolerance) {
      lastLine.items.push(item);
      lastLine.maxFontHeight = Math.max(lastLine.maxFontHeight, item.fontHeight);
    } else {
      lines.push({
        y: item.y,
        maxFontHeight: item.fontHeight,
        items: [item],
      });
    }
  }

  // Monta o texto de cada linha respeitando espaçamento horizontal entre colunas/palavras
  const formattedLines = lines
    .map((line) => {
      line.items.sort((a, b) => a.x - b.x);
      let lineText = '';
      for (let i = 0; i < line.items.length; i++) {
        const cur = line.items[i];
        const prev = line.items[i - 1];
        if (prev) {
          const prevEnd = prev.x + prev.width;
          const gap = cur.x - prevEnd;
          const needsSpace =
            (gap > cur.fontHeight * 0.11 || prev.hasEOL) &&
            !lineText.endsWith(' ') &&
            !cur.str.startsWith(' ');
          if (needsSpace) lineText += ' ';
        }
        lineText += cur.str;
      }
      return {
        y: line.y,
        fontHeight: line.maxFontHeight,
        text: normalizeWhitespace(lineText),
      };
    })
    .filter((l) => l.text.length > 0);

  // Agrupa linhas em parágrafos ou títulos com base na distância vertical e mudança de fonte
  const blocks = [];
  let currentBlock = null;

  for (let i = 0; i < formattedLines.length; i++) {
    const line = formattedLines[i];
    const prev = formattedLines[i - 1];
    const isHeading = line.fontHeight >= medianFontHeight * 1.24 && line.text.length <= 160;
    const verticalGap = prev ? Math.abs(prev.y - line.y) : 0;
    const expectedLineStep = prev ? Math.max(prev.fontHeight, line.fontHeight) * 1.55 : 0;

    const startsNewBlock =
      !currentBlock ||
      isHeading !== (currentBlock.type === 'heading') ||
      (prev && verticalGap > expectedLineStep) ||
      (prev && /^[•\-–—▪◦]\s|^\d+[.)]\s/.test(line.text));

    if (startsNewBlock) {
      if (currentBlock) blocks.push(currentBlock);
      currentBlock = {
        type: isHeading ? 'heading' : 'paragraph',
        text: line.text,
      };
    } else {
      // Une palavra hifenizada no fim da linha anterior
      if (/[a-zA-Záàâãéêíóôõúç]-$/.test(currentBlock.text) && /^[a-zA-Záàâãéêíóôõúç]/.test(line.text)) {
        currentBlock.text = currentBlock.text.slice(0, -1) + line.text;
      } else {
        currentBlock.text += ' ' + line.text;
      }
    }
  }

  if (currentBlock) blocks.push(currentBlock);

  const fullText = blocks.map((b) => b.text).join('\n\n');
  return { blocks, fullText };
}

/**
 * Reconstrói texto limpo de um Range dentro da camada de texto do PDF (evita palavras grudadas
 * e desfaz hifenização de fim de linha).
 */
function extractCleanRangeText(containerEl, range) {
  if (containerEl.classList?.contains('pdf-text-layer')) {
    const spans = Array.from(containerEl.querySelectorAll('.pdf-text-span'));
    const parts = [];
    let prev = null;

    for (const span of spans) {
      if (!range.intersectsNode(span)) continue;
      const spanRange = document.createRange();
      spanRange.selectNodeContents(span);

      if (range.compareBoundaryPoints(Range.START_TO_START, spanRange) > 0) {
        spanRange.setStart(range.startContainer, range.startOffset);
      }
      if (range.compareBoundaryPoints(Range.END_TO_END, spanRange) < 0) {
        spanRange.setEnd(range.endContainer, range.endOffset);
      }

      const chunk = spanRange.toString();
      if (!chunk) continue;

      const top = Number(span.dataset.top || 0);
      const left = Number(span.dataset.left || 0);
      const right = Number(span.dataset.right || 0);
      const fh = Number(span.dataset.fh || 12);
      const eol = span.dataset.eol === '1';

      if (prev) {
        const lineChanged = Math.abs(top - prev.top) > Math.max(3, fh * 0.42);
        const horizontalGap = left - prev.right;
        const hasWordGap = horizontalGap > fh * 0.12;
        const prevText = parts[parts.length - 1] || '';
        const prevEndsSpace = /\s$/.test(prevText);
        const curStartsSpace = /^\s/.test(chunk);
        const prevEndsHyphen = /[a-zA-Záàâãéêíóôõúç]-$/.test(prevText);

        if (lineChanged && prevEndsHyphen && /^[a-zA-Záàâãéêíóôõúç]/.test(chunk.trimStart())) {
          parts[parts.length - 1] = prevText.slice(0, -1);
        } else if (!prevEndsSpace && !curStartsSpace && (lineChanged || hasWordGap || prev.eol)) {
          parts.push(' ');
        }
      }

      parts.push(chunk);
      prev = { top, left, right, fh, eol };
    }

    if (parts.length > 0) {
      return normalizeWhitespace(parts.join(''));
    }
  }

  return normalizeWhitespace(range.toString());
}

/**
 * Extrai `selectedText`, `contextBefore` e `contextAfter` a partir de um Range dentro de um container.
 */
export function extractSelectionWithContext(containerEl, range, contextWindow = 80) {
  if (!containerEl || !range) return null;

  const selectedText = extractCleanRangeText(containerEl, range);
  if (!selectedText) return null;

  let contextBefore = '';
  let contextAfter = '';

  try {
    const beforeRange = document.createRange();
    beforeRange.selectNodeContents(containerEl);
    beforeRange.setEnd(range.startContainer, range.startOffset);
    const beforeNorm = extractCleanRangeText(containerEl, beforeRange);
    contextBefore = beforeNorm.slice(-contextWindow);

    const afterRange = document.createRange();
    afterRange.selectNodeContents(containerEl);
    afterRange.setStart(range.endContainer, range.endOffset);
    const afterNorm = extractCleanRangeText(containerEl, afterRange);
    contextAfter = afterNorm.slice(0, contextWindow);
  } catch {
    // fallback silencioso se o range tocar nós externos
  }

  return {
    selectedText: selectedText.slice(0, 5000),
    contextBefore: contextBefore.slice(0, 500),
    contextAfter: contextAfter.slice(0, 500),
  };
}

function buildCompactIndexMap(str) {
  let compact = '';
  const map = [];
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (/\s|\u00AD/.test(ch)) continue;
    // Ignora hífen seguido de espaço (quebra de linha hifenizada)
    if (ch === '-' && /\s/.test(str[i + 1] || '')) continue;
    compact += ch.toLowerCase();
    map.push(i);
  }
  return { compact, map };
}

/**
 * Encontra a melhor posição [start, end) de um grifo em `text`, usando `contextBefore`/`contextAfter`
 * para desambiguar ocorrências repetidas na mesma página, com fallback tolerante a espaços/hifens do PDF.
 */
export function findHighlightSpan(text, highlight) {
  const needle = normalizeWhitespace(highlight?.selectedText || '');
  if (!text || !needle) return null;

  const hayLower = text.toLowerCase();
  const needleLower = needle.toLowerCase();

  let matches = [];
  let searchFrom = 0;
  while (searchFrom < hayLower.length) {
    const idx = hayLower.indexOf(needleLower, searchFrom);
    if (idx === -1) break;
    matches.push({ start: idx, end: idx + needleLower.length });
    searchFrom = idx + 1;
  }

  // Fallback tolerante quando o PDF dividiu palavras em múltiplos spans ou hifenizou linhas
  if (matches.length === 0) {
    const hayCompact = buildCompactIndexMap(text);
    const needleCompact = buildCompactIndexMap(needle).compact;
    if (needleCompact.length >= 2) {
      let from = 0;
      while (from < hayCompact.compact.length) {
        const cIdx = hayCompact.compact.indexOf(needleCompact, from);
        if (cIdx === -1) break;
        const origStart = hayCompact.map[cIdx];
        const origEnd = hayCompact.map[cIdx + needleCompact.length - 1] + 1;
        matches.push({ start: origStart, end: origEnd });
        from = cIdx + 1;
      }
    }
  }

  if (matches.length === 0) return null;
  if (matches.length === 1) return matches[0];

  // Desambigua usando contextBefore e contextAfter
  const ctxBefore = normalizeWhitespace(highlight.contextBefore || '').toLowerCase().slice(-32);
  const ctxAfter = normalizeWhitespace(highlight.contextAfter || '').toLowerCase().slice(0, 32);

  let best = matches[0];
  let bestScore = -1;

  for (const m of matches) {
    let score = 0;
    if (ctxBefore) {
      const actualBefore = hayLower.slice(Math.max(0, m.start - 48), m.start);
      if (actualBefore.includes(ctxBefore.slice(-16))) score += 2;
      if (actualBefore.endsWith(ctxBefore.slice(-8))) score += 2;
    }
    if (ctxAfter) {
      const actualAfter = hayLower.slice(m.end, Math.min(hayLower.length, m.end + 48));
      if (actualAfter.includes(ctxAfter.slice(0, 16))) score += 2;
      if (actualAfter.startsWith(ctxAfter.slice(0, 8))) score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = m;
    }
  }

  return best;
}

function buildAccentInsensitiveNormalizedMap(str = '') {
  let norm = '';
  const map = [];
  let lastWasSpace = true;

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (/\s|\u00A0/.test(ch)) {
      if (!lastWasSpace) {
        norm += ' ';
        map.push(i);
        lastWasSpace = true;
      }
      continue;
    }
    const stripped = ch
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    for (let k = 0; k < stripped.length; k++) {
      norm += stripped[k];
      map.push(i);
    }
    lastWasSpace = false;
  }

  return { norm, map };
}

/**
 * Localiza todas as ocorrências [start, end) de uma palavra ou frase em `text`,
 * ignorando acentos, maiúsculas/minúsculas e espaços duplicados.
 */
export function findAllSearchMatches(text = '', query = '') {
  const cleanQuery = String(query || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!text || cleanQuery.length < 2) return [];

  const { norm, map } = buildAccentInsensitiveNormalizedMap(text);
  if (!norm || norm.length < cleanQuery.length) return [];

  const ranges = [];
  let from = 0;
  while (from <= norm.length - cleanQuery.length) {
    const idx = norm.indexOf(cleanQuery, from);
    if (idx === -1) break;
    const origStart = map[idx];
    const origEnd = map[idx + cleanQuery.length - 1] + 1;
    if (origStart !== undefined && origEnd !== undefined && origEnd > origStart) {
      ranges.push({ start: origStart, end: origEnd });
    }
    from = idx + Math.max(1, cleanQuery.length);
  }
  return ranges;
}

/**
 * Converte texto de um parágrafo em HTML seguro com `<mark>` nos trechos grifados e na busca ativa do leitor.
 */
export function renderHighlightedBlockHtml(blockText, pageHighlights = [], searchQuery = '') {
  if (!blockText) return '';
  const hasHls = Array.isArray(pageHighlights) && pageHighlights.length > 0;
  const hasQuery = String(searchQuery || '').trim().length >= 2;
  if (!hasHls && !hasQuery) {
    return escapeHtml(blockText);
  }

  const ranges = [];
  if (hasHls) {
    for (const hl of pageHighlights) {
      const found = findHighlightSpan(blockText, hl);
      if (found) {
        ranges.push({
          start: found.start,
          end: found.end,
          kind: 'highlight',
          id: hl.id,
          color: hl.color || 'yellow',
          hasNote: Boolean(hl.note && hl.note.trim()),
        });
      }
    }
  }

  if (hasQuery) {
    const searchHits = findAllSearchMatches(blockText, searchQuery);
    for (const hit of searchHits) {
      ranges.push({
        start: hit.start,
        end: hit.end,
        kind: 'search',
      });
    }
  }

  if (ranges.length === 0) {
    return escapeHtml(blockText);
  }

  // Ordena por início (prioriza busca quando coincide exatamente no início para destaque imediato)
  ranges.sort((a, b) => a.start - b.start || (a.kind === 'search' ? -1 : 1) || b.end - a.end);
  const nonOverlapping = [];
  let cursor = 0;
  for (const r of ranges) {
    if (r.start >= cursor) {
      nonOverlapping.push(r);
      cursor = r.end;
    }
  }

  let html = '';
  let pos = 0;
  for (const r of nonOverlapping) {
    if (r.start > pos) {
      html += escapeHtml(blockText.slice(pos, r.start));
    }
    if (r.kind === 'search') {
      html += `<mark class="pdf-search-mark">${escapeHtml(blockText.slice(r.start, r.end))}</mark>`;
    } else {
      const noteClass = r.hasNote ? ' hl-mark--has-note' : '';
      html += `<mark class="hl-mark hl-mark--${escapeHtml(r.color)}${noteClass}" data-highlight-id="${escapeHtml(r.id)}" tabindex="0" title="${r.hasNote ? 'Clique para ver/editar nota vinculada' : 'Clique para editar grifo'}">${escapeHtml(blockText.slice(r.start, r.end))}</mark>`;
    }
    pos = r.end;
  }

  if (pos < blockText.length) {
    html += escapeHtml(blockText.slice(pos));
  }

  return html;
}
