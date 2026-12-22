import { normalizeVenue } from "./libraryMeta.ts";

export type ScholarMetricKey =
  "ccf" | "sciUp" | "sci" | "jcr" | "sciif" | "ei" | "pku" | "cssci";

export const SCHOLAR_METRIC_OPTIONS: {
  key: ScholarMetricKey;
  label: string;
  hint: string;
}[] = [
  { key: "ccf", label: "CCF 分级", hint: "CCF A / B / C" },
  { key: "sciUp", label: "中科院升级版", hint: "中科院 1-4 区" },
  { key: "sci", label: "中科院基础版", hint: "中科院基础分区" },
  { key: "jcr", label: "JCR 分区", hint: "Q1 / Q2 / Q3 / Q4" },
  { key: "sciif", label: "影响因子 IF", hint: "SCI Impact Factor" },
  { key: "ei", label: "EI 收录", hint: "EI Compendex" },
  { key: "pku", label: "北大核心", hint: "中文核心期刊" },
  { key: "cssci", label: "CSSCI", hint: "南大核心" },
];

export const DEFAULT_SCHOLAR_METRICS: ScholarMetricKey[] = [
  "ccf",
  "sciUp",
  "jcr",
  "sciif",
];

export type ScholarConfig = {
  configured: boolean;
  enabled: boolean;
  metrics: ScholarMetricKey[];
  cachedCount: number;
};

export type ScholarRankRecord = {
  query: string;
  found: boolean;
  fetchedAt: number;
  official: Record<string, string>;
  custom?: string[];
};

export type ScholarBadge = {
  key: string;
  label: string;
  tone: "gold" | "emerald" | "blue" | "violet" | "slate";
};

export function scholarCacheKey(venue: string): string {
  const nv = normalizeVenue(venue);
  return nv ? nv.queryName.toLowerCase() : venue.trim().toLowerCase();
}

export function scholarQueryName(venue: string): string {
  const nv = normalizeVenue(venue);
  if (!nv || nv.isPreprint) return "";
  return nv.queryName;
}

export function formatScholarBadges(
  record: ScholarRankRecord | undefined,
  enabledMetrics: ScholarMetricKey[] = DEFAULT_SCHOLAR_METRICS,
): ScholarBadge[] {
  if (!record || !record.found) return [];
  const all = record.official ?? {};
  const badges: ScholarBadge[] = [];

  for (const metric of enabledMetrics) {
    if (metric === "ccf" && all.ccf) {
      const val = all.ccf.trim();
      const label = /^ccf/i.test(val) ? val.toUpperCase() : `CCF ${val}`;
      const isA = /\bA\b/i.test(label);
      badges.push({
        key: "ccf",
        label,
        tone: isA ? "gold" : "blue",
      });
    } else if (metric === "sciUp") {
      const raw = all.sciUp || all.sciUpSmall || "";
      if (raw) {
        const isTop = !!all.sciUpTop && all.sciUpTop !== "否";
        const compact = raw.replace(/^.*?(1区|2区|3区|4区)/, "中科院$1");
        badges.push({
          key: "sciUp",
          label: isTop && !compact.includes("Top") ? `${compact} Top` : compact,
          tone: /1区/.test(compact) ? "gold" : "emerald",
        });
      }
    } else if (metric === "sci" && all.sci) {
      const compact = all.sci.replace(/^.*?(1区|2区|3区|4区)/, "中科院基础$1");
      badges.push({
        key: "sci",
        label: compact,
        tone: /1区/.test(compact) ? "gold" : "emerald",
      });
    } else if (metric === "jcr" && all.jcr) {
      const val = all.jcr.trim().toUpperCase();
      badges.push({
        key: "jcr",
        label: val.startsWith("JCR") ? val : `JCR ${val}`,
        tone: val.includes("Q1") ? "emerald" : "blue",
      });
    } else if (metric === "sciif" && all.sciif) {
      const val = all.sciif.trim();
      if (val && val !== "0" && val !== "-") {
        badges.push({
          key: "sciif",
          label: `IF ${val}`,
          tone: "violet",
        });
      }
    } else if (metric === "ei" && all.ei) {
      badges.push({
        key: "ei",
        label: /ei/i.test(all.ei) ? all.ei : "EI",
        tone: "slate",
      });
    } else if (metric === "pku" && all.pku) {
      badges.push({
        key: "pku",
        label: "北大核心",
        tone: "slate",
      });
    } else if (metric === "cssci" && all.cssci) {
      badges.push({
        key: "cssci",
        label: "CSSCI",
        tone: "slate",
      });
    }
  }

  for (const c of record.custom ?? []) {
    if (c.trim()) {
      badges.push({
        key: `custom:${c}`,
        label: c.trim(),
        tone: "slate",
      });
    }
  }
  return badges;
}

/**
 * Numeric rank score for sorting by journal/conference tier in the library table.
 */
export function scholarSortScore(record?: ScholarRankRecord): number {
  if (!record || !record.found) return -1;
  const all = record.official ?? {};
  let score = 0;
  const ccf = (all.ccf || "").toUpperCase();
  if (ccf.includes("A")) score += 500;
  else if (ccf.includes("B")) score += 350;
  else if (ccf.includes("C")) score += 200;

  const sci = all.sciUp || all.sci || "";
  if (sci.includes("1区")) score += 450;
  else if (sci.includes("2区")) score += 300;
  else if (sci.includes("3区")) score += 180;
  else if (sci.includes("4区")) score += 80;

  const jcr = (all.jcr || "").toUpperCase();
  if (jcr.includes("Q1")) score += 120;
  else if (jcr.includes("Q2")) score += 80;
  else if (jcr.includes("Q3")) score += 40;

  const ifVal = Number.parseFloat(all.sciif || "");
  if (Number.isFinite(ifVal)) score += Math.min(200, ifVal * 4);
  return score;
}

export async function fetchScholarConfig(): Promise<ScholarConfig> {
  const res = await fetch("/api/library/easyscholar/config", {
    cache: "no-store",
  });
  if (!res.ok) throw new Error("无法读取 EasyScholar 配置");
  return (await res.json()) as ScholarConfig;
}

export async function saveScholarConfig(payload: {
  secretKey?: string;
  clearKey?: boolean;
  enabled?: boolean;
  metrics?: ScholarMetricKey[];
}): Promise<ScholarConfig> {
  const res = await fetch("/api/library/easyscholar/config", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Reader-Action": "1",
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as ScholarConfig & { error?: string };
  if (!res.ok) throw new Error(data.error || "保存 EasyScholar 配置失败");
  return data;
}

export async function lookupScholarVenues(
  venues: string[],
  options?: { force?: boolean; cacheOnly?: boolean },
): Promise<{
  items: Record<string, ScholarRankRecord>;
  errors: string[];
}> {
  const res = await fetch("/api/library/easyscholar/lookup", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Reader-Action": "1",
    },
    body: JSON.stringify({
      venues,
      force: options?.force ?? false,
      cacheOnly: options?.cacheOnly ?? false,
    }),
  });
  const data = (await res.json()) as {
    items?: Record<string, ScholarRankRecord>;
    errors?: string[];
    error?: string;
  };
  if (!res.ok) throw new Error(data.error || "查询 EasyScholar 指标失败");
  return {
    items: data.items ?? {},
    errors: data.errors ?? [],
  };
}
