import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

export function openDatabase(filename) {
  const sqlite = new DatabaseSync(filename);
  sqlite.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;");
  sqlite.exec("CREATE TABLE IF NOT EXISTS applied_migrations (name TEXT PRIMARY KEY NOT NULL)");
  const journal = JSON.parse(readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url)));
  for (const entry of journal.entries) {
    sqlite.exec("BEGIN IMMEDIATE");
    try {
      if (!sqlite.prepare("SELECT 1 FROM applied_migrations WHERE name=?").get(entry.tag)) {
        sqlite.exec(readFileSync(new URL("../drizzle/"+entry.tag+".sql", import.meta.url),"utf8"));
        sqlite.prepare("INSERT INTO applied_migrations(name) VALUES(?)").run(entry.tag);
      }
      sqlite.exec("COMMIT");
    } catch (error) { sqlite.exec("ROLLBACK"); sqlite.close(); throw error; }
  }
  function prepare(sql, params=[]) {
    const statement = sqlite.prepare(sql);
    return {
      bind: (...values) => prepare(sql,values),
      first: () => statement.get(...params) || null,
      all: () => ({results:statement.all(...params)}),
      run: () => ({meta:{changes:Number(statement.run(...params).changes)}})
    };
  }
  return {
    prepare,
    batch(statements) {
      sqlite.exec("BEGIN IMMEDIATE");
      try { const result=statements.map(s=>s.run()); sqlite.exec("COMMIT"); return result; }
      catch(error){ sqlite.exec("ROLLBACK"); throw error; }
    },
    close: () => sqlite.close()
  };
}
