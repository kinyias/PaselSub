import { useEffect, useState } from 'react';

export interface SubtitleFontItem {
  family: string;
  file: string;
  category: string;
  bytes?: number;
}

const FALLBACK_FONTS: SubtitleFontItem[] = [
  { family: 'Manrope', file: 'manrope.ttf', category: 'Sans' },
  { family: 'Inter', file: 'inter.ttf', category: 'Sans' },
  { family: 'Be Vietnam Pro', file: 'be-vietnam-pro.ttf', category: 'Sans' },
  { family: 'Roboto', file: 'roboto.ttf', category: 'Sans' },
  { family: 'Montserrat', file: 'montserrat.ttf', category: 'Sans' },
];

let cachedFonts: SubtitleFontItem[] | null = null;
let loadPromise: Promise<SubtitleFontItem[]> | null = null;
const loadedFamilies = new Set<string>();

export function fetchSubtitleFonts(): Promise<SubtitleFontItem[]> {
  if (cachedFonts) return Promise.resolve(cachedFonts);
  if (loadPromise) return loadPromise;

  loadPromise = fetch('./fonts/catalog.json')
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      const list = Array.isArray(data?.fonts) && data.fonts.length > 0 ? data.fonts : FALLBACK_FONTS;
      cachedFonts = list;
      return list;
    })
    .catch(() => {
      cachedFonts = FALLBACK_FONTS;
      return FALLBACK_FONTS;
    });
  return loadPromise;
}

export async function ensureSubtitleFontLoaded(family?: string | null): Promise<void> {
  if (!family) return;
  if (loadedFamilies.has(family)) return;
  const fonts = await fetchSubtitleFonts();
  const hit = fonts.find((f) => f.family.toLowerCase() === family.toLowerCase());
  if (!hit) return;
  loadedFamilies.add(family);
  try {
    const face = new FontFace(hit.family, `url("./fonts/${hit.file}") format("truetype")`);
    const loaded = await face.load();
    document.fonts.add(loaded);
  } catch {
    loadedFamilies.delete(family);
  }
}

export function useSubtitleFonts(): SubtitleFontItem[] {
  const [fonts, setFonts] = useState<SubtitleFontItem[]>(cachedFonts || FALLBACK_FONTS);
  useEffect(() => {
    let mounted = true;
    fetchSubtitleFonts().then((list) => {
      if (mounted) setFonts(list);
    });
    return () => {
      mounted = false;
    };
  }, []);
  return fonts;
}
