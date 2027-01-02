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

function percentile(sortedNums, p) {
  if (!sortedNums || sortedNums.length === 0) return 0;
  const idx = Math.min(sortedNums.length - 1, Math.max(0, Math.floor(sortedNums.length * p)));
  return sortedNums[idx];
}

function buildVisualLines(items) {
  if (!items || items.length === 0) return [];

  // Ordena de cima para baixo (y decrescente no sistema de coordenadas do PDF) e esquerda para direita
  const ordered = [...items].sort((a, b) => {
    const tol = Math.max(2.5, Math.min(a.fontHeight, b.fontHeight) * 0.42);
    if (Math.abs(a.y - b.y) <= tol) {
      return a.x - b.x;
    }
    return b.y - a.y;
  });

  const lines = [];
  for (const item of ordered) {
    const lastLine = lines[lines.length - 1];
    const baselineTolerance = Math.max(2.5, Math.min(lastLine?.maxFontHeight || item.fontHeight, item.fontHeight) * 0.45);

    if (lastLine && Math.abs(lastLine.y - item.y) <= baselineTolerance) {
      lastLine.items.push(item);
      lastLine.maxFontHeight = Math.max(lastLine.maxFontHeight, item.fontHeight);
      lastLine.y = (lastLine.y * (lastLine.items.length - 1) + item.y) / lastLine.items.length;
    } else {
      lines.push({
        y: item.y,
        maxFontHeight: item.fontHeight,
        items: [item],
      });
    }
  }

  return lines
    .map((line) => {
      line.items.sort((a, b) => a.x - b.x);
      let lineText = '';
      let xStart = Infinity;
      let xEnd = -Infinity;

      for (let i = 0; i < line.items.length; i++) {
        const cur = line.items[i];
        const prev = line.items[i - 1];
        if (cur.x < xStart) xStart = cur.x;
        if (cur.right > xEnd) xEnd = cur.right;

        if (prev) {
          const gap = cur.x - prev.right;
          const endsSpace = /\s$/.test(lineText);
          const startsSpace = /^\s/.test(cur.str);
          const punctBoundary = /[.,;:!?)]$/.test(lineText) && /^[A-Za-zÀ-ÿ0-9(]/.test(cur.str) && gap > 0.4;
          const needsSpace =
            !endsSpace &&
            !startsSpace &&
            (gap > Math.max(1.1, cur.fontHeight * 0.1) || prev.hasEOL || punctBoundary);
          if (needsSpace) lineText += ' ';
        }
        lineText += cur.str;
      }

      const cleanText = normalizeWhitespace(lineText.replace(/\u00AD/g, ''));
      return {
        y: line.y,
        xStart: Number.isFinite(xStart) ? xStart : 0,
        xEnd: Number.isFinite(xEnd) ? xEnd : 0,
        width: Number.isFinite(xStart) && Number.isFinite(xEnd) ? Math.max(0, xEnd - xStart) : 0,
        fontHeight: line.maxFontHeight,
        text: cleanText,
      };
    })
    .filter((l) => l.text.length > 0);
}

function splitIntoReadingZones(positioned, medianFontHeight, pageMinX, pageMaxX) {
  const pageWidth = Math.max(1, pageMaxX - pageMinX);
  const bodyItems = positioned.filter((it) => it.fontHeight <= medianFontHeight * 1.28);

  if (bodyItems.length < 18 || pageWidth < 260) {
    return [positioned];
  }

  // Procura um canal vertical limpo (gutter) no centro da página indicando texto em 2 colunas
  let bestGutter = null;
  let bestScore = -1;

  for (let frac = 0.4; frac <= 0.6; frac += 0.02) {
    const gx = pageMinX + pageWidth * frac;
    let leftCount = 0;
    let rightCount = 0;
    let crossCount = 0;

    for (const it of bodyItems) {
      if (it.right <= gx + 4) {
        leftCount += 1;
      } else if (it.x >= gx - 4) {
        rightCount += 1;
      } else {
        crossCount += 1;
      }
    }

    const minSide = Math.min(leftCount, rightCount);
    const crossRatio = crossCount / Math.max(1, bodyItems.length);
    if (minSide >= 8 && crossRatio <= 0.06 && crossCount <= 5) {
      const balanceScore = minSide - crossCount * 6;
      if (balanceScore > bestScore) {
        bestScore = balanceScore;
        bestGutter = gx;
      }
    }
  }

  if (bestGutter === null) {
    return [positioned];
  }

  // Determina a faixa vertical onde as duas colunas coexistem
  const leftItems = [];
  const rightItems = [];
  const crossingItems = [];

  for (const it of positioned) {
    if (it.right <= bestGutter + 6) {
      leftItems.push(it);
    } else if (it.x >= bestGutter - 6) {
      rightItems.push(it);
    } else {
      crossingItems.push(it);
    }
  }

  const colYs = [...leftItems, ...rightItems].map((i) => i.y);
  const colMaxY = Math.max(...colYs);
  const colMinY = Math.min(...colYs);
  const colMidY = (colMaxY + colMinY) / 2;

  const topSpan = [];
  const bottomSpan = [];
  for (const it of crossingItems) {
    if (it.y >= colMidY) {
      topSpan.push(it);
    } else {
      bottomSpan.push(it);
    }
  }

  // Se houver título largo acima das colunas, separa também itens acima do topSpan
  const zones = [];
  if (topSpan.length > 0) {
    const topThresholdY = Math.min(...topSpan.map((i) => i.y)) - medianFontHeight * 0.4;
    const headerGroup = [
      ...topSpan,
      ...leftItems.filter((i) => i.y > topThresholdY),
      ...rightItems.filter((i) => i.y > topThresholdY),
    ];
    const remainingLeft = leftItems.filter((i) => i.y <= topThresholdY);
    const remainingRight = rightItems.filter((i) => i.y <= topThresholdY);
    zones.push(headerGroup);
    if (remainingLeft.length > 0) zones.push(remainingLeft);
    if (remainingRight.length > 0) zones.push(remainingRight);
  } else {
    if (leftItems.length > 0) zones.push(leftItems);
    if (rightItems.length > 0) zones.push(rightItems);
  }

  if (bottomSpan.length > 0) {
    zones.push(bottomSpan);
  }

  return zones;
}

function isStandalonePageNumber(line, pageMinY, pageMaxY) {
  const pageHeight = Math.max(1, pageMaxY - pageMinY);
  const nearTop = pageMaxY - line.y <= pageHeight * 0.075;
  const nearBottom = line.y - pageMinY <= pageHeight * 0.075;
  if (!nearTop && !nearBottom) return false;
  return /^[-–—•·\s]*(?:p[aá]g\.?\s*)?\d{1,4}[-–—•·\s]*$/i.test(line.text);
}

function linesToBookBlocks(formattedLines, medianFontHeight, pageMinY, pageMaxY) {
  const cleanLines = formattedLines.filter((l) => !isStandalonePageNumber(l, pageMinY, pageMaxY));
  if (cleanLines.length === 0) return [];

  // Calcula margens da coluna e espaçamento mediano entre linhas do corpo do texto
  const bodyLines = cleanLines.filter((l) => l.fontHeight <= medianFontHeight * 1.2 && l.text.length >= 12);
  const refLines = bodyLines.length >= 3 ? bodyLines : cleanLines;

  const sortedLefts = refLines.map((l) => l.xStart).sort((a, b) => a - b);
  const sortedRights = refLines.map((l) => l.xEnd).sort((a, b) => a - b);
  const colLeftMargin = percentile(sortedLefts, 0.2);
  const colRightMargin = percentile(sortedRights, 0.85);
  const colWidth = Math.max(100, colRightMargin - colLeftMargin);

  const lineSteps = [];
  for (let i = 1; i < cleanLines.length; i++) {
    const gap = Math.abs(cleanLines[i - 1].y - cleanLines[i].y);
    if (gap >= medianFontHeight * 0.85 && gap <= medianFontHeight * 2.8) {
      lineSteps.push(gap);
    }
  }
  lineSteps.sort((a, b) => a - b);
  const medianLineStep = lineSteps.length > 0 ? percentile(lineSteps, 0.5) : medianFontHeight * 1.35;

  const blocks = [];
  let currentBlock = null;

  for (let i = 0; i < cleanLines.length; i++) {
    const line = cleanLines[i];
    const prev = cleanLines[i - 1];
    const verticalGap = prev ? Math.abs(prev.y - line.y) : 0;

    const isAllCapsHeading =
      line.text.length >= 4 &&
      line.text.length <= 85 &&
      line.text === line.text.toUpperCase() &&
      /[A-ZÁÀÂÃÉÊÍÓÔÕÚÇ]/.test(line.text) &&
      !/^\d+[\s\d.,/%-]*$/.test(line.text) &&
      (!prev || verticalGap >= medianLineStep * 1.15);

    const isHeading =
      (line.fontHeight >= medianFontHeight * 1.2 && line.text.length <= 180) || isAllCapsHeading;

    const isListItem =
      !isHeading && /^(?:[•●▪◦‣–—-]\s+|\d{1,3}[.)]\s+|[a-zA-Z][.)]\s+)/.test(line.text);

    const blockType = isHeading ? 'heading' : isListItem ? 'list-item' : 'paragraph';

    const hasParagraphGap = Boolean(prev && verticalGap > medianLineStep * 1.34);
    const hasBookIndent =
      !isHeading &&
      !isListItem &&
      line.xStart - colLeftMargin >= Math.max(8, line.fontHeight * 0.85) &&
      line.xStart - colLeftMargin <= colWidth * 0.28;
    const prevEndedParagraph =
      Boolean(prev) &&
      prev.xEnd < colRightMargin - colWidth * 0.14 &&
      /[.!?:»”"…]$/.test(prev.text) &&
      /^[A-ZÁÀÂÃÉÊÍÓÔÕÚÇ0-9“"«(]/.test(line.text);

    const startsNewBlock =
      !currentBlock ||
      isListItem ||
      blockType !== currentBlock.type ||
      hasParagraphGap ||
      hasBookIndent ||
      prevEndedParagraph;

    if (startsNewBlock) {
      if (currentBlock) blocks.push(currentBlock);
      currentBlock = {
        type: blockType,
        text: line.text,
      };
    } else {
      // Une palavra hifenizada no fim da linha anterior
      if (
        /[a-zA-Záàâãéêíóôõúç]-$/.test(currentBlock.text) &&
        /^[a-zàâãéêíóôõúç]/.test(line.text)
      ) {
        currentBlock.text = currentBlock.text.slice(0, -1) + line.text;
      } else {
        currentBlock.text += ' ' + line.text;
      }
    }
  }

  if (currentBlock) blocks.push(currentBlock);
  return blocks;
}

/**
 * Reconstrói parágrafos, títulos e listas em formato limpo de livro a partir dos itens de texto do PDF.js.
 * Suporta páginas de 1 ou 2 colunas, detecta recuo de parágrafo, filtra números de página isolados
 * e une palavras hifenizadas nas quebras de linha.
 * @param {{ items: Array<any> }} textContent
 * @returns {{ blocks: Array<{ type: 'heading' | 'paragraph' | 'list-item', text: string }>, fullText: string }}
 */
export function extractReflowBlocks(textContent) {
  const rawItems = (textContent?.items || []).filter(
    (item) => item && typeof item.str === 'string' && item.str.trim().length > 0
  );

  if (rawItems.length === 0) {
    return { blocks: [], fullText: '' };
  }

  // Extrai coordenadas visuais (x, y, width, fontHeight) de cada fragmento
  const positioned = rawItems.map((item) => {
    const t = item.transform || [1, 0, 0, 1, 0, 0];
    const fontHeight = Math.max(6, Math.hypot(t[2], t[3]) || Math.abs(t[0]) || 12);
    const x = t[4] || 0;
    const y = t[5] || 0;
    const width = item.width > 0 ? item.width : item.str.length * fontHeight * 0.52;
    return {
      str: item.str,
      x,
      y,
      width,
      right: x + width,
      fontHeight,
      hasEOL: Boolean(item.hasEOL),
    };
  });

  // Altura mediana de fonte ponderada pelo volume de texto para identificar o corpo do livro
  const weightedHeights = [];
  let pageMinX = Infinity;
  let pageMaxX = -Infinity;
  let pageMinY = Infinity;
  let pageMaxY = -Infinity;

  for (const p of positioned) {
    if (p.x < pageMinX) pageMinX = p.x;
    if (p.right > pageMaxX) pageMaxX = p.right;
    if (p.y < pageMinY) pageMinY = p.y;
    if (p.y > pageMaxY) pageMaxY = p.y;
    const weight = Math.max(1, Math.min(8, Math.ceil(p.str.trim().length / 8)));
    for (let k = 0; k < weight; k++) weightedHeights.push(p.fontHeight);
  }
  weightedHeights.sort((a, b) => a - b);
  const medianFontHeight = percentile(weightedHeights, 0.5) || 12;

  const zones = splitIntoReadingZones(positioned, medianFontHeight, pageMinX, pageMaxX);
  const blocks = [];

  for (const zoneItems of zones) {
    const lines = buildVisualLines(zoneItems);
    const zoneBlocks = linesToBookBlocks(lines, medianFontHeight, pageMinY, pageMaxY);
    blocks.push(...zoneBlocks);
  }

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
