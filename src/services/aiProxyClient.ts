import { getFirebaseIdToken } from './firebaseClient';

export interface AiGenerateRequest {
  prompt: string;
  systemInstruction?: string;
  model?: string;
  appId?: string;
  temperature?: number;
}

interface AiGenerateBudget {
  month: string;
  appId: string;
  totalCad: number;
  capCadGlobal: number;
  appSpendCad: number;
  appCapCad: number;
}

export interface AiGenerateResult {
  ok: boolean;
  status: number;
  text: string | null;
  model?: string;
  budget?: AiGenerateBudget;
  error?: string;
}

function extractGeminiText(response: unknown): string | null {
  if (!response || typeof response !== 'object') return null;
  const candidates = (response as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> }).candidates;
  const text = candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  return text.trim() || null;
}

/**
 * Browser client for `POST /api/ai/generate` (Cloud Run proxy + aiSpendGuard).
 * Never calls the upstream Gemini API directly from the browser.
 */
export async function generateAiViaProxy(
  req: AiGenerateRequest,
  opts: {
    fetchImpl?: typeof fetch;
    getToken?: () => Promise<string | null>;
    endpoint?: string;
  } = {},
): Promise<AiGenerateResult> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const getToken = opts.getToken ?? getFirebaseIdToken;
  const endpoint = opts.endpoint ?? '/api/ai/generate';

  const token = await getToken();
  if (!token) {
    return { ok: false, status: 401, text: null, error: 'Authentification requise.' };
  }

  const body = {
    model: req.model ?? 'gemini-2.5-flash',
    ...(req.appId ? { appId: req.appId } : {}),
    contents: [{ role: 'user', parts: [{ text: req.prompt }] }],
    ...(req.systemInstruction
      ? { systemInstruction: { parts: [{ text: req.systemInstruction }] } }
      : {}),
    ...(req.temperature !== undefined
      ? { generationConfig: { temperature: req.temperature } }
      : {}),
  };

  const response = await fetchFn(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });

  const data = await response.json().catch(() => ({})) as {
    ok?: boolean;
    model?: string;
    response?: unknown;
    budget?: AiGenerateBudget;
    error?: { type?: string; message?: string };
  };

  if (response.status === 429) {
    return {
      ok: false,
      status: 429,
      text: null,
      budget: data.budget,
      error: data.error?.message ?? 'Plafond mensuel IA atteint.',
    };
  }

  if (!response.ok || !data.ok) {
    return {
      ok: false,
      status: response.status,
      text: null,
      error: data.error?.message ?? `Erreur proxy IA (${response.status}).`,
    };
  }

  return {
    ok: true,
    status: response.status,
    text: extractGeminiText(data.response),
    model: data.model,
    budget: data.budget,
  };
}
