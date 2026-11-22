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
      const key = text.normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim();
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
