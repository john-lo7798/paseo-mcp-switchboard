const secretFieldName = /token|key|secret|password|auth|^(?:set-)?cookie$/i;
const secretParameterName = /(?:^|[^a-z0-9])(?:api-?key|access-?token|token|key|secret|password|auth|authorization|credentials?)(?:$|[^a-z0-9])/i;
const secretQueryName = /(?:^|[^a-z0-9])(?:sig|signature)(?:$|[^a-z0-9])/i;

function parameterMatches(name: string, pattern: RegExp) {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([A-Z])([A-Z][a-z])/g, "$1-$2");
  return pattern.test(name) || pattern.test(words);
}

function credentialParts(value: string): string[] {
  const trimmed = value.trim();
  const token = /^(?:Bearer|Basic)\s+(\S+)$/i.exec(trimmed)?.[1];
  return token ? [value, trimmed, token] : [value, trimmed];
}

export function redactableFields(fields: Readonly<Record<string, string | undefined>>): string[] {
  return Object.entries(fields).flatMap(([name, value]) => {
    if (!value) return [];
    const parts = credentialParts(value);
    const key = name.toLowerCase();
    if (key === "cookie" || key === "set-cookie") {
      for (const cookie of value.split(";", key === "set-cookie" ? 1 : undefined)) {
        const separator = cookie.indexOf("=");
        if (separator >= 0) parts.push(cookie.slice(separator + 1).trim());
      }
    }
    const minimum = secretFieldName.test(name) ? 1 : 8;
    return parts.filter((part) => part.length >= minimum);
  });
}

function decodePart(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function rawUrlSecrets(url: string): string[] {
  const parts = /^https?:\/\/([^/?#\s\\]+)[^?#]*(?:\?([^#]*))?/i.exec(url);
  if (!parts) return [];
  const [, authority, query = ""] = parts;
  const secrets: string[] = [];
  const at = authority.lastIndexOf("@");
  if (at >= 0) {
    const userInfo = authority.slice(0, at);
    const colon = userInfo.indexOf(":");
    const fields = colon < 0 ? [userInfo] : [userInfo.slice(0, colon), userInfo.slice(colon + 1)];
    for (const value of fields) if (value) secrets.push(value, decodePart(value));
  }
  for (const parameter of query.split("&")) {
    const separator = parameter.indexOf("=");
    if (separator < 0 || separator === parameter.length - 1) continue;
    const value = parameter.slice(separator + 1);
    const [[name, decoded]] = new URLSearchParams("?" + parameter);
    if (decoded.length >= 8 || name.toLowerCase() === "code"
      || parameterMatches(name, secretParameterName) || parameterMatches(name, secretQueryName)) {
      secrets.push(value, decoded);
    }
  }
  return secrets;
}

export function secretUrlValues(input: string): string[] {
  const url = input.trim();
  if (!/^https?:\/\//i.test(url)) return [];
  const secrets = rawUrlSecrets(url);
  try {
    const normalized = new URL(url).href;
    return normalized === url ? secrets : [...secrets, ...rawUrlSecrets(normalized)];
  } catch {
    return secrets;
  }
}

export function secretArgumentValues(args: readonly string[]): string[] {
  return args.flatMap((arg, index) => {
    const flag = /^--([^=\s]+)(?:=(.*))?$/s.exec(arg);
    const value = flag && parameterMatches(flag[1], secretParameterName) ? flag[2] ?? args[index + 1] : undefined;
    const urlSecrets = secretUrlValues(flag?.[2] ?? arg);
    return value ? [...credentialParts(value), ...urlSecrets] : urlSecrets;
  });
}

export function redactionPattern(values: readonly string[]): RegExp | undefined {
  const literals = [...new Set(values.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!literals.length) return;
  return new RegExp(literals.map((value) => value.replace(/[.*+?^{}$()|[\]\\]/g, "\\$&")).join("|"), "g");
}

export function redactValues(values: readonly string[]): (text: string) => string {
  const pattern = redactionPattern(values);
  return pattern ? (text) => text.replace(pattern, "[redacted]") : (text) => text;
}
