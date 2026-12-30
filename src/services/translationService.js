/**
 * Serviço de Tradução Contextual via API gratuita MyMemory + fallback Google Tradutor.
 *
 * - 100% client-side, sem chave de API nem backend.
 * - Detecta heuristicamente idioma de origem (artigos em inglês/espanhol → pt-BR, ou pt-BR → en).
 * - Trata limite diário / textos técnicos longos (>500 chars) oferecendo sempre fallback direto
 *   para o Google Tradutor.
 */

const MYMEMORY_ENDPOINT = 'https://api.mymemory.translated.net/get';
const MYMEMORY_MAX_QUERY_CHARS = 480;
const REQUEST_TIMEOUT_MS = 10_000;

export const LANG_PAIRS = [
  { id: 'en|pt-BR', label: 'EN → PT', targetGoogle: 'pt' },
  { id: 'es|pt-BR', label: 'ES → PT', targetGoogle: 'pt' },
  { id: 'pt-BR|en', label: 'PT → EN', targetGoogle: 'en' },
];

/**
 * Heurística leve para sugerir o par de idiomas mais provável ao selecionar um trecho.
 */
export function guessLangPair(text = '') {
  const sample = String(text).trim();
  if (!sample) return 'en|pt-BR';

  // Caracteres típicos de português
  if (/[ãõç]/i.test(sample) || /\b(não|para|com|dos|das|pela|pelo|nutrição|proteína|saúde|pacientes)\b/i.test(sample)) {
    return 'pt-BR|en';
  }

  // Caracteres ou termos típicos de espanhol
  if (/[ñ¿¡]/i.test(sample) || /\b(según|también|nutrición|proteínas|ingesta|pacientes\s+con)\b/i.test(sample)) {
    return 'es|pt-BR';
  }

  // Padrão para artigos científicos de Nutrição (PubMed / guidelines)
  return 'en|pt-BR';
}

/**
 * Gera o link direto de fallback para o Google Tradutor com o trecho completo.
 */
export function buildGoogleTranslateUrl(text = '', langPair = 'en|pt-BR') {
  const pairMeta = LANG_PAIRS.find((p) => p.id === langPair) || LANG_PAIRS[0];
  const params = new URLSearchParams({
    sl: 'auto',
    tl: pairMeta.targetGoogle,
    text: String(text || '').slice(0, 4000),
    op: 'translate',
  });
  return `https://translate.google.com/?${params.toString()}`;
}

/**
 * Traduz um trecho via MyMemory API (gratuita, leve, CORS liberado).
 * @param {string} rawText
 * @param {string} [langPair]
 * @returns {Promise<{
 *   translatedText: string,
 *   langPair: string,
 *   truncated: boolean,
 *   limitReached: boolean,
 *   warning?: string,
 *   googleTranslateUrl: string,
 * }>}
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

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(url, { method: 'GET', signal: controller.signal });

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
        ? 'Trecho longo: exibindo os primeiros 480 caracteres. Para traduzir tudo, abra no Google Tradutor.'
        : '',
      googleTranslateUrl,
    };
  } catch (err) {
    if (err?.name === 'AbortError') {
      return {
        translatedText: '',
        langPair: effectivePair,
        truncated,
        limitReached: false,
        warning: 'Tempo limite excedido ao consultar o MyMemory. Você pode abrir o trecho direto no Google Tradutor.',
        googleTranslateUrl,
      };
    }
    return {
      translatedText: '',
      langPair: effectivePair,
      truncated,
      limitReached: false,
      warning: 'Não foi possível conectar à API MyMemory no momento. Use o botão de fallback para o Google Tradutor.',
      googleTranslateUrl,
    };
  } finally {
    window.clearTimeout(timer);
  }
}
