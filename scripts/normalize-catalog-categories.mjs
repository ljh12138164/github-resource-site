import { closeDb, pgClient } from "@openpick/server-core/db";
import { findCatalogCategory } from "@openpick/shared/software";

const genericCategories = new Set(["开源软件", "桌面应用", "桌面客户端", "第三方应用"]);

// These projects are exceptions to their old category's usual meaning.
const overrides = new Map([
  ["edgetx", ["开源软件", "系统工具"]],
  ["pixeval", ["第三方应用", "图片工具"]],
  ["quick-picture-viewer", ["桌面应用", "图片工具"]],
  ["antigravity-agent", ["桌面应用", "AI 工具"]],
  ["steamtools", ["工具箱", "游戏工具"]],
  ["urocissa", ["个人云", "图片工具"]],
]);

const [mode = "--dry-run", ...extra] = process.argv.slice(2);
if (extra.length || !["--dry-run", "--apply", "--rollback"].includes(mode)) {
  throw new Error("用法：node --env-file=.env scripts/normalize-catalog-categories.mjs [--dry-run|--apply|--rollback]");
}

const client = pgClient();
try {
  await client.begin(async (tx) => {
    if (mode === "--rollback") {
      const restored = await tx`
        UPDATE software AS s SET category = b.old_category
        FROM catalog_category_migration_backup AS b
        WHERE s.id = b.software_id AND s.category = b.new_category
        RETURNING s.id
      `;
      console.log(JSON.stringify({ mode, restored: restored.length }));
      return;
    }

    const rows = mode === "--apply"
      ? await tx`SELECT id, slug, category, tags, published FROM software ORDER BY id FOR UPDATE`
      : await tx`SELECT id, slug, category, tags, published FROM software ORDER BY id`;
    const counts = new Map();
    const changes = [];
    const unresolved = [];
    for (const row of rows) {
      const override = overrides.get(row.slug);
      const target = override?.[0] === row.category
        ? override[1]
        : findCatalogCategory(row.category) ??
          (genericCategories.has(row.category) ? (row.tags ?? []).map(findCatalogCategory).find(Boolean) : undefined);
      if (!target) {
        unresolved.push({ slug: row.slug, category: row.category, published: row.published });
        continue;
      }
      if (row.published) counts.set(target, (counts.get(target) ?? 0) + 1);
      if (target !== row.category) {
        changes.push({ software_id: row.id, old_category: row.category, new_category: target });
      }
    }
    console.log(JSON.stringify({
      mode,
      total: rows.length,
      changed: changes.length,
      unresolved,
      categories: Object.fromEntries([...counts].sort((a, b) => b[1] - a[1])),
    }, null, 2));
    if (unresolved.length) throw new Error("发现未映射的软件。补齐映射后重新预演。");
    if (mode !== "--apply" || !changes.length) return;

    await tx`
      CREATE TABLE IF NOT EXISTS catalog_category_migration_backup (
        software_id integer PRIMARY KEY,
        old_category text NOT NULL,
        new_category text NOT NULL
      )
    `;
    const saved = await tx`
      INSERT INTO catalog_category_migration_backup ${tx(changes, "software_id", "old_category", "new_category")}
      ON CONFLICT (software_id) DO UPDATE
        SET new_category = excluded.new_category
        WHERE catalog_category_migration_backup.old_category = excluded.old_category
      RETURNING software_id
    `;
    if (saved.length !== changes.length) throw new Error("分类已在此前迁移后改动。事务已取消，保留原始备份。");
    const updated = await tx`
      UPDATE software AS s SET category = b.new_category
      FROM catalog_category_migration_backup AS b
      WHERE s.id = b.software_id AND s.category = b.old_category
        AND s.id IN ${tx(changes.map(({ software_id }) => software_id))}
      RETURNING s.id
    `;
    if (updated.length !== changes.length) throw new Error("分类更新数与预演不一致。事务已取消。");
    console.log(JSON.stringify({ applied: updated.length }));
  });
} finally {
  await closeDb();
}
