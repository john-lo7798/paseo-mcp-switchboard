export function isComposioUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.endsWith(".composio.dev")
      && !url.username && !url.password && !value.includes("#");
  } catch {
    return false;
  }
}
