import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { buildMigrationBundle, migrationStatements } from './migration-bundle.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bundle = buildMigrationBundle(root);

test('Wrangler SQL parsing preserves trigger bodies, comments and quoted semicolons', () => {
    const statements = migrationStatements(`-- CREATE TRIGGER is only a comment.
        BEGIN TRANSACTION;
        CREATE TABLE items (id TEXT, value TEXT);
        CREATE TRIGGER items_insert AFTER INSERT ON items BEGIN
            UPDATE items SET value = CASE WHEN NEW.value = 'a;b' THEN 'BEGIN;END' ELSE NEW.value END WHERE id = NEW.id;
            SELECT 1;
        END;
        COMMIT;`);
    assert.equal(statements.length, 2);
    const db = new DatabaseSync(':memory:');
    try {
        for (const sql of statements) db.exec(sql);
        db.prepare('INSERT INTO items VALUES (?, ?)').run('one', 'a;b');
        assert.equal(db.prepare('SELECT value FROM items').get().value, 'BEGIN;END');
    } finally { db.close(); }
    assert.throws(() => migrationStatements('BEGIN; CREATE TABLE x(id);'), /unbalanced/);
    assert.throws(() => migrationStatements('CREATE TABLE x(id); SAVEPOINT nested;'), /unsupported/);
    assert.throws(() => migrationStatements('INSERT INTO x VALUES (?);'), /unbound parameters/);
});

test('the baseline can be installed from the exact batches shipped in a release', () => {
    assert.deepEqual(buildMigrationBundle(root), bundle);
    const db = new DatabaseSync(':memory:');
    try {
        db.exec('PRAGMA foreign_keys=ON');
        for (const { statements } of bundle.migrations) {
            db.exec('BEGIN');
            for (const statement of statements) db.exec(statement);
            db.exec('COMMIT');
        }
        const objects = db.prepare("SELECT name, type, sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
        assert.deepEqual(objects, bundle.objects);
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
        assert.equal(db.prepare('SELECT name FROM siteBranding WHERE id = 1').get().name, 'Loginflare');
        assert.equal(db.prepare('SELECT count(*) AS n FROM oauthResource WHERE id = ?').get('loginflare-management').n, 1);
        assert.equal(db.prepare('SELECT count(*) AS n FROM user').get().n, 0);
    } finally { db.close(); }
});

test('the migration package rejects a statement above the D1 size limit', () => {
    assert.throws(() => migrationStatements(`INSERT INTO x VALUES ('${'x'.repeat(100_001)}');`, 'oversized.sql'), /100 KB/);
});
