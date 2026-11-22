export function hasSolidityFiles(tree: unknown[]): boolean {
  if (!Array.isArray(tree)) return false;
  return tree.some((entry: any) =>
    entry?.type === "blob" && /\.sol$/i.test(String(entry.path || ""))
  );
}
