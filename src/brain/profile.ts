// CRM kaydından, mesajı kişiselleştirmek için modele verilebilecek bilgileri çıkarır.
//
// Sandbox'taki müşteri kaydında tipten ve bütçeden fazlası var: girişimi ve rolü, etkinlikten beklentisi,
// konuştuğu diller, kaydın kaynağı, bilinen çekinceleri. Alan adları sözleşmede yazmadığı için burada
// belirli adlara bağlanılmaz: kayıttaki bütün sade alanlar alınır, yalnızca kişisel iletişim bilgileri,
// kimlikler ve izinler dışarıda bırakılır (izinler kodda denetlenir, modele bırakılmaz).

/** Modele verilmeyen alanlar: iletişim bilgisi, kimlik, izin, teknik alanlar. */
const EXCLUDED = /phone|e-?mail|handle|whatsapp|token|secret|password|permission|^consent$|opt_?out|etag|version|(^|_)id$|_at$|^created|^updated|^run/i;
const MAX_FIELDS = 24;
const MAX_VALUE = 240;

function render(value: unknown): string | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  if (typeof value === "string") return value.slice(0, MAX_VALUE);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    const items = value.map((v) => (typeof v === "string" || typeof v === "number" ? String(v) : undefined)).filter(Boolean);
    return items.length > 0 ? items.join(", ").slice(0, MAX_VALUE) : undefined;
  }
  return undefined;
}

/**
 * Kayıttaki sade alanları "ad: değer" olarak döndürür. İç içe nesnelerin bir alt seviyesine inilir
 * ("startup.name" gibi); daha derini alınmaz.
 */
export function publicProfile(profile: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  const add = (key: string, value: unknown) => {
    if (Object.keys(out).length >= MAX_FIELDS || EXCLUDED.test(key.split(".").at(-1)!)) return;
    const text = render(value);
    if (text !== undefined) out[key] = text;
  };

  for (const [key, value] of Object.entries(profile ?? {})) {
    if (EXCLUDED.test(key)) continue;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [inner, innerValue] of Object.entries(value)) add(`${key}.${inner}`, innerValue);
    } else {
      add(key, value);
    }
  }
  return out;
}
