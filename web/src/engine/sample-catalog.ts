// Sample names, pack manifests and source URLs. The editor can list sounds without loading PCM.
import type { SampleCatalogEntry } from "../protocol.ts";
import type { SampleSpec } from "./score/names.ts";

/** Maximum manifest JSON fetch size (2 MiB). */
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const GH = "https://raw.githubusercontent.com/";
const DOUGH = `${GH}felixroos/dough-samples/main/`;
const DEFAULT_PACKS: readonly string[] = [
  `${GH}tidalcycles/Dirt-Samples/master/strudel.json`,
  `${DOUGH}tidal-drum-machines.json`,
  `${GH}tidalcycles/uzu-drumkit/main/strudel.json`,
  `${DOUGH}piano.json`,
  `${DOUGH}vcsl.json`,
];
export const decoder = new TextDecoder();

/** Rejects non-HTTPS, credentials, localhost, and raw IP literals. */
export function isAllowedSampleUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  return host.includes(".") && !/^(localhost|\d+(\.\d+){3})$|^\[|\.local(host)?$/.test(host);
}

export async function fetchCapped(url: string, maxBytes: number): Promise<Uint8Array> {
  const res = await fetch(url, {
    mode: "cors",
    credentials: "omit",
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  if (res.url && !isAllowedSampleUrl(res.url)) throw new Error("blocked URL");
  if (Number(res.headers.get("content-length")) > maxBytes) throw new Error("size limit");
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error("size limit");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  for (let o = 0, i = 0; i < chunks.length; o += chunks[i++].byteLength) out.set(chunks[i], o);
  return out;
}

/** Expands Strudel `github:owner/repo[/branch]` shorthands into raw GitHub HTTPS URLs. */
export function resolvePackShorthand(spec: string): string {
  if (!spec.startsWith("github:")) return spec;
  const [owner, repo, branch = "main", ...tail] = spec.slice(7).replace(/^\/+/, "").split("/");
  return owner && repo
    ? `${GH}${owner}/${repo}/${branch}/${tail.join("/") || "strudel.json"}`
    : spec;
}

function joinUrl(base: string, rel: string): string {
  if (rel.startsWith("https://") || !base) return rel;
  try {
    return new URL(rel, base.endsWith("/") ? base : `${base}/`).toString();
  } catch {
    return "";
  }
}

export function createSampleCatalog(notify?: (entries: [string, number][]) => void) {
  const catalog = new Map<string, string[]>();
  const noteKeys = new Map<string, string>();
  const gmFonts = new Map<string, string[]>();
  let gmBase = "";
  let gmFontsPromise: Promise<void> | null = null;
  const fetchedManifests = new Set<string>();
  let defaultsPromise: Promise<void> | null = null;
  const localNames = new Map<string, number>();

  const tagKey = (k: string): string => {
    const nk = noteKeys.get(k);
    return nk ? `${k}\0${nk}` : k;
  };

  const emitVariantsBatch = (entries: Iterable<[string, number]>): void => {
    const out: [string, number][] = [];
    for (const [k, n] of entries) out.push([tagKey(k), n]);
    if (out.length > 0) notify?.(out);
  };

  const fetchManifest = async (url: string): Promise<Record<string, unknown> | null> => {
    if (!isAllowedSampleUrl(url) || fetchedManifests.has(url)) return null;
    fetchedManifests.add(url);
    try {
      const json = JSON.parse(decoder.decode(await fetchCapped(url, MAX_MANIFEST_BYTES))) as Record<
        string,
        unknown
      >;
      if (!json || typeof json !== "object") throw 0;
      return json;
    } catch {
      fetchedManifests.delete(url);
      return null;
    }
  };

  const ingestMap = (
    map: Record<string, unknown>,
    fallbackBase: string,
    outBatch?: Map<string, number>,
  ): void => {
    const base = typeof map._base === "string" ? map._base : fallbackBase;
    const target = outBatch ?? new Map<string, number>();
    for (const [key, value] of Object.entries(map)) {
      if (key.startsWith("_")) continue;
      const list: string[] = [];
      const add = (item: unknown): boolean => {
        const u = typeof item === "string" ? joinUrl(base, item) : "";
        return Boolean(u && isAllowedSampleUrl(u) && list.push(u));
      };
      const ks: string[] = [];
      if (typeof value === "string") add(value);
      else if (Array.isArray(value)) for (const item of value) add(item);
      else if (value && typeof value === "object") {
        for (const [nk, item] of Object.entries(value as Record<string, unknown>)) {
          if (add(item)) ks.push(nk);
        }
      }
      if (list.length > 0) {
        catalog.set(key, list);
        if (ks.length > 0 && ks.length === list.length) noteKeys.set(key, ks.join(","));
        else noteKeys.delete(key);
        target.set(key, list.length);
      }
    }
    if (outBatch === undefined) emitVariantsBatch(target);
  };

  const ingestFetched = (
    url: string,
    json: Record<string, unknown> | null,
    outBatch?: Map<string, number>,
  ): void => {
    if (json !== null) ingestMap(json, url.slice(0, url.lastIndexOf("/") + 1), outBatch);
  };

  const ensureDefaults = (): Promise<void> =>
    (defaultsPromise ??= Promise.all(DEFAULT_PACKS.map(fetchManifest)).then((maps) => {
      const merged = new Map<string, number>();
      maps.forEach((m, i) => {
        ingestFetched(DEFAULT_PACKS[i], m, merged);
      });
      emitVariantsBatch(merged);
      if (fetchedManifests.size === 0) defaultsPromise = null;
    }));

  const ensureGmFonts = (): Promise<void> =>
    (gmFontsPromise ??= (async () => {
      try {
        const response = await fetch(new URL("gm-fonts.json", import.meta.url));
        if (!response.ok) throw 0;
        const json = (await response.json()) as {
          base?: string;
          fonts?: Record<string, string[]>;
        };
        if (typeof json.base !== "string" || !isAllowedSampleUrl(json.base)) throw 0;
        gmBase = json.base.replace(/\/+$/, "");
        const batch: [string, number][] = [];
        for (const [name, files] of Object.entries(json.fonts ?? {})) {
          if (Array.isArray(files) && files.length > 0) {
            gmFonts.set(name, files);
            batch.push([name, files.length]);
          }
        }
        emitVariantsBatch(batch);
      } catch {
        gmFontsPromise = null;
      }
    })());

  const wrap = (v: number, n: number): number => ((v % n) + n) % n;

  const resolveSource = async (
    sound: string,
    rawVariant: number,
  ): Promise<[boolean, number, string] | null> => {
    if (sound.startsWith("gm_") && !catalog.has(sound)) {
      await ensureGmFonts();
      const files = gmFonts.get(sound);
      if (files && files.length > 0) {
        const variant = wrap(rawVariant, files.length);
        return [true, variant, `${gmBase}/${files[variant]}.js`];
      }
    }
    let urls = catalog.get(sound);
    if (urls === undefined) {
      await ensureDefaults();
      urls = catalog.get(sound);
    }
    if (!urls || urls.length === 0) return null;
    const variant = wrap(rawVariant, urls.length);
    return [false, variant, urls[variant]];
  };

  const allVariants = (): [string, number][] => {
    const out: [string, number][] = [];
    for (const [k, u] of catalog) out.push([tagKey(k), u.length]);
    for (const [k, f] of gmFonts) out.push([tagKey(k), f.length]);
    for (const [k, n] of localNames) if (!catalog.has(k)) out.push([tagKey(k), n]);
    return out;
  };

  const registerSpecs = async (specs: readonly SampleSpec[]): Promise<void> => {
    for (const spec of specs) {
      if (typeof spec.source === "string") {
        const url = resolvePackShorthand(spec.source);
        ingestFetched(url, await fetchManifest(url));
      } else if (spec.source !== null && typeof spec.source === "object") {
        ingestMap(spec.source as Record<string, unknown>, spec.baseUrl ?? "");
      }
    }
  };

  const entries = async (): Promise<SampleCatalogEntry[]> => {
    await Promise.all([ensureDefaults(), ensureGmFonts()]);
    const entries: SampleCatalogEntry[] = [];
    const push = (name: string, count: number, kind: SampleCatalogEntry["kind"]) =>
      entries.push({ name, count, kind });
    for (const [name, count] of localNames) push(name, count, "local");
    for (const [name, urls] of catalog)
      if (!localNames.has(name)) push(name, urls.length, "sample");
    for (const [name, files] of gmFonts) push(name, files.length, "gm");
    return entries.sort((a, b) => +(a.name > b.name) - +(a.name < b.name));
  };

  return {
    entries,
    registerSpecs,
    resolveSource,
    variants: allVariants,
    get size() {
      return catalog.size + gmFonts.size;
    },
    registerLocal(sound: string, variant: number) {
      localNames.set(sound, Math.max(localNames.get(sound) ?? 0, variant + 1));
    },
    clearLocal() {
      localNames.clear();
    },
  };
}
