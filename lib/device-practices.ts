import { getPracticeLedgerPage } from "./queries/wellness";

type Thing = { id: string; url: string };

// Habitat's entity list is the whole house; links change rarely, so one fetch
// serves every request for a minute. Failures are not cached.
export const HABITAT_THINGS_TTL_MS = 60_000;
let cached:
  | { key: string; at: number; things: Promise<Map<string, Thing> | null> }
  | undefined;

async function fetchThings(
  url: string,
  token: string
): Promise<Map<string, Thing> | null> {
  try {
    const response = await fetch(`${url.replace(/\/$/, "")}/v1/entities`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(3000),
      cache: "no-store",
    });
    if (!response.ok) return null;
    const entities: unknown = await response.json();
    if (!Array.isArray(entities)) return null;
    const things = new Map<string, Thing>();
    for (const entity of entities) {
      const id = entity?.attributes?.thing_id;
      if (
        typeof entity?.id === "string" &&
        typeof id === "string" &&
        /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)
      )
        things.set(entity.id, { id, url: `/things#${id}` });
    }
    return things;
  } catch {
    // Habitat is optional; its outage must not hide the practice ledger.
    return null;
  }
}

async function habitatThings(): Promise<Map<string, Thing>> {
  const { HABITAT_URL, HABITAT_TOKEN } = process.env;
  if (!HABITAT_URL || !HABITAT_TOKEN) return new Map();
  const key = `${HABITAT_URL}\n${HABITAT_TOKEN}`;
  if (
    !cached ||
    cached.key !== key ||
    Date.now() - cached.at >= HABITAT_THINGS_TTL_MS
  ) {
    const entry = {
      key,
      at: Date.now(),
      things: fetchThings(HABITAT_URL, HABITAT_TOKEN),
    };
    cached = entry;
    void entry.things.then((things) => {
      if (!things && cached === entry) cached = undefined;
    });
  }
  return (await cached.things) ?? new Map();
}

export async function devicePractices(profileId: number) {
  const { rows } = getPracticeLedgerPage(
    profileId,
    "0001-01-01",
    {},
    1,
    2147483647
  );
  const entityFor = (key: string) => /^habitat:([^:]+):.+$/.exec(key)?.[1];
  const things = rows.some(
    (row) => row.external_id && entityFor(row.external_id)
  )
    ? await habitatThings()
    : new Map<string, Thing>();
  return rows.map((row) => {
    const key = row.external_id ?? `practice:${row.id}`;
    const entity = entityFor(key);
    const thing = entity ? things.get(entity) : undefined;
    return {
      key,
      name: row.practice,
      logged: row.date,
      ...(thing ? { thing } : {}),
    };
  });
}
