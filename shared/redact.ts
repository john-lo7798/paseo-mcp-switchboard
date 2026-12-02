export function redactionPattern(values: readonly string[]): RegExp | undefined {
  const literals = [...new Set(values.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!literals.length) return;
  return new RegExp(literals.map((value) => value.replace(/[.*+?^{}$()|[\]\\]/g, "\\$&")).join("|"), "g");
}

export function redactValues(values: readonly string[]): (text: string) => string {
  const pattern = redactionPattern(values);
  return pattern ? (text) => text.replace(pattern, "[redacted]") : (text) => text;
}
