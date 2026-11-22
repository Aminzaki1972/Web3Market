type ChunkResult = { summary?: unknown } | null | undefined;

export function synthesizeChunkSummaries(results: ChunkResult[], chunkCount: number): string {
  const seen = new Set<string>();
  const uniqueSentences: string[] = [];

  for (const result of Array.isArray(results) ? results : []) {
    const summary = String(result?.summary || "")
      .replace(/\s+\|\s+/g, ". ")
      .replace(/\s+/g, " ")
      .trim();
    if (!summary) continue;

    const sentences = summary.match(/[^.!?]+[.!?]?/g) || [summary];
    for (const sentence of sentences) {
      const text = sentence.trim();
      const normalized = text.normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim();
      // Chunk-level LLM summaries often restate the same "no AI / AI Fit = 0"
      // caveat with slightly different wording. Collapse those variants once.
      const repeatsNoAiFit = /\bai[\s_-]*fit\b/i.test(text) &&
        /(?:\b0(?:\.0+)?\b|\bzero\b|no evidence|absence|no ai|not present|without ai)/i.test(text);
      const repeatsNoAiComponents = /\bno\s+(?:ai|artificial intelligence|machine learning|ai\/ml)\s+(?:components|integration|features)\b/i.test(text);
      const key = (repeatsNoAiFit || repeatsNoAiComponents)
        ? "__no_ai_evidence_or_fit__" : normalized;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      uniqueSentences.push(text);
    }
  }

  const prefix = "Multi-pass analysis across " + Math.max(0, Math.floor(Number(chunkCount) || 0)) + " evidence chunks.";
  return (prefix + (uniqueSentences.length ? " " + uniqueSentences.join(" ") : "")).slice(0, 12000);
}

const AI_EVIDENCE_PATTERNS = [
  /\b(?:openai|anthropic|gemini|cohere|mistral|hugging\s*face|huggingface|ollama|replicate|langchain|llamaindex|tensorflow|pytorch|torch|transformers|onnxruntime|vertex\s*ai|azure\s*openai|bedrock)\b/i,
  /@(?:ai-sdk|google\/generative-ai|google\/genai)\//i,
  /\b(?:large language model|machine learning|deep learning|neural network|llm inference)\b/i,
  /\b(?:artificial intelligence|ai[- ]?(?:powered|application|assistant|agent|model|feature|integration|workflow|tool))\b/i,
];

export function hasAiEvidence(files: Array<{ path?: string; content?: string }>, description = ""): boolean {
  const evidence = [
    String(description || ""),
    ...(Array.isArray(files) ? files.map((file) =>
      String(file?.path || "") + "\n" + String(file?.content || "")
    ) : []),
  ].join("\n");
  return AI_EVIDENCE_PATTERNS.some((pattern) => pattern.test(evidence));
}

export function accumulateAiEvidence(
  previouslyDetected: boolean,
  files: Array<{ path?: string; content?: string }>,
  description = "",
): boolean {
  return previouslyDetected === true || hasAiEvidence(files, description);
}
