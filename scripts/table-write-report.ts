// Usage: node --import tsx scripts/table-write-report.ts /path/to/allos.db
// Per owned table: surviving rows written in the last 30 days (recentRows) and all
// rows (rows). A row counts once, by the first basis the table has: its record or
// bookkeeping instants, else its other instants (event, window, lifecycle), else
// its days, else a recent parent row through a foreign key. Deletes and unstamped
// updates are invisible. recentRows is null when no basis exists; both counts are
// null when the table is absent from the DB.
import Database from "better-sqlite3";
import { pathToFileURL } from "node:url";
import { OWNED_TABLES } from "../lib/owned-tables";
import { ownedChildTables } from "../lib/profile-delete";
import { TIME_COLUMNS, type TimeColumn } from "../lib/time-columns";

const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const timestampRegistry: Record<string, readonly TimeColumn[]> = TIME_COLUMNS;

interface Window {
  sql: string;
  basis: string;
}

function identifier(name: string): string {
  return '"' + name.replaceAll('"', '""') + '"';
}

const instantIn = (column: string) =>
  `julianday(${identifier(column)}) BETWEEN julianday(@since) AND julianday(@until)`;
const dayIn = (column: string) =>
  `substr(${identifier(column)}, 1, 10) BETWEEN date(@since) AND date(@until)`;

export function tableWriteReport(db: Database.Database, now = new Date()) {
  const since = new Date(now.getTime() - WINDOW_MS).toISOString();
  const until = now.toISOString();
  const tableColumns = db.prepare<[string], { name: string }>(
    "SELECT name FROM pragma_table_info(?)"
  );
  const foreignKeys = db.prepare<
    [string],
    { from: string; table: string; to: string | null }
  >('SELECT "from", "table", "to" FROM pragma_foreign_key_list(?)');

  const windows = new Map<string, Window | null>();
  const windowOf = (table: string): Window | null => {
    if (windows.has(table)) return windows.get(table)!;
    windows.set(table, null); // a foreign-key cycle ends here
    const columns = new Set(tableColumns.all(table).map(({ name }) => name));
    const registered = (timestampRegistry[table] ?? []).filter(
      ({ column, semantic }) => columns.has(column) && semantic !== "planned"
    );
    const tiers: [string, (c: TimeColumn) => boolean, (c: string) => string][] =
      [
        [
          "record",
          (c) =>
            c.grain === "instant" &&
            (c.semantic === "record" || c.semantic === "bookkeeping"),
          instantIn,
        ],
        ["event", (c) => c.grain === "instant", instantIn],
        [
          "day",
          (c) => c.grain === "day" || c.grain === "local-datetime",
          dayIn,
        ],
      ];
    let window: Window | null = null;
    for (const [kind, pick, test] of tiers) {
      const chosen = registered.filter(pick).map(({ column }) => column);
      if (chosen.length === 0) continue;
      window = {
        sql: chosen.map(test).join(" OR "),
        basis: `${kind}: ${chosen.join(", ")}`,
      };
      break;
    }
    if (!window) {
      const parents = foreignKeys
        .all(table)
        .filter((fk) => fk.table !== "profiles" && fk.table !== table)
        .flatMap((fk) => {
          const parent = windowOf(fk.table);
          if (!parent) return [];
          const key = identifier(fk.to ?? "id");
          return [
            {
              parent: fk.table,
              sql: `${identifier(fk.from)} IN (SELECT ${key} FROM ${identifier(fk.table)} WHERE ${parent.sql})`,
            },
          ];
        });
      if (parents.length > 0) {
        window = {
          sql: parents.map(({ sql }) => sql).join(" OR "),
          basis: `parent: ${parents.map(({ parent }) => parent).join(", ")}`,
        };
      }
    }
    windows.set(table, window);
    return window;
  };

  const tables = db.transaction(() => {
    const owned = [...OWNED_TABLES, ...ownedChildTables(db).keys()];
    return owned.map((table) => {
      if (tableColumns.all(table).length === 0) {
        return { table, recentRows: null, rows: null, basis: null };
      }
      const { rows } = db
        .prepare<[], { rows: number }>(
          `SELECT COUNT(*) AS rows FROM ${identifier(table)}`
        )
        .get()!;
      const window = windowOf(table);
      if (!window) return { table, recentRows: null, rows, basis: null };
      const { count } = db
        .prepare<{ since: string; until: string }, { count: number }>(
          `SELECT COUNT(*) AS count FROM ${identifier(table)} WHERE ${window.sql}`
        )
        .get({ since, until })!;
      return { table, recentRows: count, rows, basis: window.basis };
    });
  })();

  tables.sort(
    (a, b) =>
      (b.recentRows ?? -1) - (a.recentRows ?? -1) ||
      a.table.localeCompare(b.table, "en")
  );

  return { metric: "recent_rows", since, until, tables };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [filename] = process.argv.slice(2);
  if (!filename || process.argv.length !== 3) {
    console.error(
      "Usage: node --import tsx scripts/table-write-report.ts /path/to/allos.db"
    );
    process.exit(2);
  }
  const db = new Database(filename, { readonly: true, fileMustExist: true });
  try {
    console.log(JSON.stringify(tableWriteReport(db), null, 2));
  } finally {
    db.close();
  }
}
