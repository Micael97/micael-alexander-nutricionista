/**
 * Serviço de Dicionário (Português + Inglês-Português) e Tradução (Trecho + Página Inteira).
 *
 * Recursos:
 * 1. Dicionário Português: definição via Wikcionário PT / Dicionário Aberto + fallback Priberam/Dicio.
 * 2. Dicionário Inglês → Português: tradução EN→PT (MyMemory) + fonética/classe/definição (Free Dictionary API)
 *    + fallback Linguee EN-PT e Google Tradutor.
 * 3. Traduzir Trecho & Traduzir Página Inteira (para artigos e estudos clínicos em inglês/espanhol):
 *    traduz os blocos da página atual em lotes leves via MyMemory + fallback direto para Google Tradutor.
 */

const MYMEMORY_ENDPOINT = 'https://api.mymemory.translated.net/get';
const WIKTIONARY_PT_ENDPOINT = 'https://pt.wiktionary.org/w/api.php';
const FREE_DICT_EN_ENDPOINT = 'https://api.dictionaryapi.dev/api/v2/entries/en';
const MYMEMORY_MAX_QUERY_CHARS = 460;
const REQUEST_TIMEOUT_MS = 10_000;

export const LANG_PAIRS = [
  { id: 'en|pt-BR', label: 'EN → PT', targetGoogle: 'pt' },
  { id: 'es|pt-BR', label: 'ES → PT', targetGoogle: 'pt' },
  { id: 'pt-BR|en', label: 'PT → EN', targetGoogle: 'en' },
];

export function guessLangPair(text = '') {
  const sample = String(text).trim();
  if (!sample) return 'en|pt-BR';

  if (/[ãõç]/i.test(sample) || /\b(não|para|com|dos|das|pela|pelo|nutrição|proteína|saúde|pacientes)\b/i.test(sample)) {
    return 'pt-BR|en';
  }

  if (/[ñ¿¡]/i.test(sample) || /\b(según|también|nutrición|proteínas|ingesta|pacientes\s+con)\b/i.test(sample)) {
    return 'es|pt-BR';
  }

  return 'en|pt-BR';
}

export function buildGoogleTranslateUrl(text = '', langPair = 'en|pt-BR') {
  const pairMeta = LANG_PAIRS.find((p) => p.id === langPair) || LANG_PAIRS[0];
  const params = new URLSearchParams({
    sl: 'auto',
    tl: pairMeta.targetGoogle,
    text: String(text || '').slice(0, 4500),
    op: 'translate',
  });
  return `https://translate.google.com/?${params.toString()}`;
}

export function buildPriberamUrl(term = '') {
  const clean = encodeURIComponent(String(term || '').trim().split(/\s+/)[0] || '');
  return `https://dicionario.priberam.org/${clean}`;
}

export function buildLingueeUrl(term = '') {
  const params = new URLSearchParams({ source: 'auto', query: String(term || '').trim().slice(0, 200) });
  return `https://www.linguee.com.br/ingles-portugues/search?${params.toString()}`;
}

async function fetchWithTimeout(url, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { method: 'GET', signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * 1. Dicionário Português (significado da palavra/termo em PT-BR).
 */
export async function lookupPortugueseDictionary(rawTerm) {
  const clean = String(rawTerm || '').replace(/[.,;:!?()"'“”\[\]]+/g, '').trim();
  const primaryWord = clean.split(/\s+/)[0]?.toLowerCase() || '';
  const priberamUrl = buildPriberamUrl(primaryWord || clean);

  if (!primaryWord) {
    return {
      word: '',
      definitions: [],
      source: '',
      warning: 'Selecione uma palavra para consultar o Dicionário Português.',
      externalUrl: priberamUrl,
      externalLabel: 'Priberam ↗',
    };
  }

  // Tentativa 1: Wikcionário PT (excelente cobertura de termos médicos e de Nutrição, CORS nativo)
  try {
    const params = new URLSearchParams({
      action: 'query',
      prop: 'extracts',
      explaintext: '1',
      redirects: '1',
      titles: primaryWord,
      format: 'json',
      origin: '*',
    });
    const res = await fetchWithTimeout(`${WIKTIONARY_PT_ENDPOINT}?${params.toString()}`);
    if (res.ok) {
      const data = await res.json();
      const pages = data?.query?.pages || {};
      const pageObj = Object.values(pages)[0];
      const extract = String(pageObj?.extract || '').trim();

      if (extract && !pageObj?.missing) {
        // Extrai seção de Português quando existir
        const ptSectionMatch = extract.match(/(?:^|\n)==\s*Português\s*==([\s\S]*?)(?=\n==\s*[^=]|$)/i);
        const targetText = (ptSectionMatch ? ptSectionMatch[1] : extract).trim();

        const lines = targetText
          .split('\n')
          .map((l) => l.trim())
          .filter(
            (l) =>
              l.length > 6 &&
              !l.startsWith('=') &&
              !/^(Etimologia|Pronúncia|Sinônimos|Antônimos|Tradução|Ver também|Referências|Ligações)/i.test(l)
          )
          .slice(0, 5);

        if (lines.length > 0) {
          return {
            word: pageObj.title || primaryWord,
            definitions: lines,
            source: 'Wikcionário PT',
            warning: '',
            externalUrl: priberamUrl,
            externalLabel: 'Priberam ↗',
          };
        }
      }
    }
  } catch {
    // tenta fallback Dicionário Aberto
  }

  // Tentativa 2: Dicionário Aberto (API pública PT)
  try {
    const res = await fetchWithTimeout(`https://api.dicionario-aberto.net/word/${encodeURIComponent(primaryWord)}`);
    if (res.ok) {
      const arr = await res.json();
      if (Array.isArray(arr) && arr.length > 0 && arr[0]?.xml) {
        const xml = String(arr[0].xml);
        const defs = Array.from(xml.matchAll(/<def>([\s\S]*?)<\/def>/gi))
          .map((m) => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
          .filter(Boolean)
          .slice(0, 4);

        if (defs.length > 0) {
          return {
            word: arr[0].word || primaryWord,
            definitions: defs,
            source: 'Dicionário Aberto',
            warning: '',
            externalUrl: priberamUrl,
            externalLabel: 'Priberam ↗',
          };
        }
      }
    }
  } catch {
    // fallback externo
  }

  return {
    word: primaryWord,
    definitions: [],
    source: '',
    warning: `Definição não encontrada automaticamente para "${primaryWord}". Consulte direto no Dicionário Priberam.`,
    externalUrl: priberamUrl,
    externalLabel: 'Priberam ↗',
  };
}

/**
 * 2. Dicionário Inglês → Português (tradução EN→PT + fonética/definição em inglês para artigos clínicos).
 */
export async function lookupEnglishToPortugueseDictionary(rawTerm) {
  const clean = String(rawTerm || '').replace(/[“”"'()[\]]+/g, '').trim();
  const singleWord = clean.split(/\s+/)[0]?.replace(/[.,;:!?]+$/g, '').toLowerCase() || '';
  const lingueeUrl = buildLingueeUrl(clean || singleWord);
  const googleUrl = buildGoogleTranslateUrl(clean || singleWord, 'en|pt-BR');

  const [translationRes, enDictRes] = await Promise.all([
    translateWithMyMemory(clean || singleWord, 'en|pt-BR'),
    singleWord && clean.split(/\s+/).length <= 2
      ? fetchWithTimeout(`${FREE_DICT_EN_ENDPOINT}/${encodeURIComponent(singleWord)}`, 6000)
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null)
      : Promise.resolve(null),
  ]);

  let phonetic = '';
  const enDefinitions = [];

  if (Array.isArray(enDictRes) && enDictRes[0]) {
    const entry = enDictRes[0];
    phonetic = entry.phonetic || entry.phonetics?.find((p) => p.text)?.text || '';
    for (const meaning of (entry.meanings || []).slice(0, 2)) {
      const pos = meaning.partOfSpeech ? `(${meaning.partOfSpeech}) ` : '';
      const def = meaning.definitions?.[0]?.definition;
      if (def) enDefinitions.push(`${pos}${def}`);
    }
  }

  return {
    word: clean || singleWord,
    phonetic,
    ptTranslation: translationRes.translatedText || '',
    enDefinitions,
    warning: translationRes.warning || '',
    googleTranslateUrl: googleUrl,
    lingueeUrl,
  };
}

/**
 * 3. Traduz um trecho via MyMemory API (gratuita, leve, CORS liberado).
 */
export async function translateWithMyMemory(rawText, langPair = '') {
  const cleanText = String(rawText || '').replace(/\s+/g, ' ').trim();
  const effectivePair = LANG_PAIRS.some((p) => p.id === langPair) ? langPair : guessLangPair(cleanText);
  const googleTranslateUrl = buildGoogleTranslateUrl(cleanText, effectivePair);

  if (!cleanText) {
    throw new Error('Selecione um trecho de texto para traduzir.');
  }

  const truncated = cleanText.length > MYMEMORY_MAX_QUERY_CHARS;
  const queryText = truncated ? cleanText.slice(0, MYMEMORY_MAX_QUERY_CHARS) : cleanText;

  const url = `${MYMEMORY_ENDPOINT}?q=${encodeURIComponent(queryText)}&langpair=${encodeURIComponent(effectivePair)}`;

  try {
    const res = await fetchWithTimeout(url);

    if (res.status === 429) {
      return {
        translatedText: '',
        langPair: effectivePair,
        truncated,
        limitReached: true,
        warning: 'Limite diário gratuito da API MyMemory atingido. Use o botão abaixo para abrir no Google Tradutor.',
        googleTranslateUrl,
      };
    }

    if (!res.ok) {
      throw new Error(`Falha na tradução (HTTP ${res.status}).`);
    }

    const data = await res.json();
    const translated = String(data?.responseData?.translatedText || '').trim();
    const statusNum = Number(data?.responseStatus || 200);

    const isQuotaWarning =
      statusNum === 429 ||
      translated.toUpperCase().includes('MYMEMORY WARNING') ||
      translated.toUpperCase().includes('QUERY LENGTH LIMIT EXCEEDED');

    if (isQuotaWarning) {
      return {
        translatedText: '',
        langPair: effectivePair,
        truncated,
        limitReached: true,
        warning: 'A API gratuita MyMemory atingiu o limite ou o trecho excedeu o tamanho suportado. Abra diretamente no Google Tradutor.',
        googleTranslateUrl,
      };
    }

    return {
      translatedText: translated || 'Não foi possível obter tradução automática para este trecho.',
      langPair: effectivePair,
      truncated,
      limitReached: false,
      warning: truncated
        ? 'Trecho longo: exibindo os primeiros 460 caracteres. Para traduzir tudo, abra no Google Tradutor.'
        : '',
      googleTranslateUrl,
    };
  } catch (err) {
    return {
      translatedText: '',
      langPair: effectivePair,
      truncated,
      limitReached: false,
      warning:
        err?.name === 'AbortError'
          ? 'Tempo limite excedido ao consultar o MyMemory. Abra o trecho direto no Google Tradutor.'
          : 'Não foi possível conectar à API MyMemory no momento. Use o botão de fallback para o Google Tradutor.',
      googleTranslateUrl,
    };
  }
}

/**
 * 4. Traduz uma página inteira (blocos extraídos do PDF) em lotes leves para estudos clínicos em inglês/espanhol.
 * @param {Array<{ type: 'heading' | 'paragraph', text: string }>} blocks
 * @param {string} langPair
 * @param {{ signal?: AbortSignal, onProgress?: (info: { done: number, total: number }) => void }} [options]
 */
export async function translatePageBlocks(blocks, langPair = 'en|pt-BR', { signal, onProgress } = {}) {
  const fullOriginal = (blocks || []).map((b) => b.text).join('\n\n');
  const googleTranslateUrl = buildGoogleTranslateUrl(fullOriginal, langPair);

  // Quebra blocos longos em segmentos <= 440 chars respeitando frases
  const segments = [];
  for (const block of blocks || []) {
    const text = String(block.text || '').trim();
    if (!text) continue;
    if (text.length <= 440) {
      segments.push({ type: block.type, original: text });
    } else {
      const sentences = text.match(/[^.!?]+[.!?]*\s*/g) || [text];
      let chunk = '';
      for (const s of sentences) {
        if ((chunk + s).length > 440 && chunk.trim()) {
          segments.push({ type: block.type, original: chunk.trim() });
          chunk = s;
        } else {
          chunk += s;
        }
      }
      if (chunk.trim()) {
        segments.push({ type: block.type, original: chunk.trim() });
      }
    }
  }

  const translatedSegments = [];
  let limitReached = false;
  let warning = '';

  for (let i = 0; i < segments.length; i++) {
    if (signal?.aborted) break;
    onProgress?.({ done: i, total: segments.length });

    const seg = segments[i];
    const res = await translateWithMyMemory(seg.original, langPair);

    if (res.limitReached || !res.translatedText) {
      limitReached = res.limitReached;
      warning = res.warning || 'Tradução interrompida. Abra a página completa no Google Tradutor.';
      // Inclui os segmentos restantes sem perder o texto original
      for (let j = i; j < segments.length; j++) {
        translatedSegments.push({
          type: segments[j].type,
          original: segments[j].original,
          translated: '',
        });
      }
      break;
    }

    translatedSegments.push({
      type: seg.type,
      original: seg.original,
      translated: res.translatedText,
    });
  }

  onProgress?.({ done: segments.length, total: segments.length });

  return {
    segments: translatedSegments,
    fullOriginal,
    langPair,
    limitReached,
    warning,
    googleTranslateUrl,
  };
}
