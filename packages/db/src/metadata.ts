import {integer, sqliteTable, text} from 'drizzle-orm/sqlite-core';

export const migrationHistory = sqliteTable('__drizzle_migrations', {
  id: integer().notNull(),
  name: text().notNull(),
});

export const sqliteMaster = sqliteTable('sqlite_master', {
  type: text().notNull(),
  name: text().notNull(),
  sql: text(),
});

// SQLite exposes each table-valued PRAGMA's input as a hidden arg column.
export const tableInfo = sqliteTable('pragma_table_info', {
  arg: text().notNull(),
  name: text().notNull(),
  type: text().notNull(),
  pk: integer().notNull(),
  notnull: integer().notNull(),
  dflt_value: text(),
});

export const indexList = sqliteTable('pragma_index_list', {
  arg: text().notNull(),
  name: text().notNull(),
  unique: integer().notNull(),
  partial: integer().notNull(),
});

export const indexInfo = sqliteTable('pragma_index_info', {
  arg: text().notNull(),
  name: text(),
});
