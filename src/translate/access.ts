import type { DocumentPort } from "../document/DocumentPort";
import { translationKeySlot, type TranslationSettings } from "./types";

export const TRANSLATION_KEY_MISSING_MESSAGE = "请先在设置中配置翻译 API";

const isLoopbackEndpoint = (endpoint: string): boolean => {
  try {
    const url = new URL(endpoint.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
};

/** Only check the credential store after an explicit translation request. */
export async function hasTranslationAccess(port: DocumentPort, settings: TranslationSettings) {
  return isLoopbackEndpoint(settings.endpoint) ||
    port.hasTranslationKey(translationKeySlot(settings)).catch(() => false);
}
