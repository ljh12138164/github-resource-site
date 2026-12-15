import { closeDb } from "@openpick/server-core/db";
import { flushPhoenixTraces } from "@openpick/server-core/phoenix-trace";
import { generateWikiScenario, isLlmConfigured } from "@openpick/server-core/summarize";
import { pendingWiki, saveWiki } from "@openpick/server-core/wiki";

if (!isLlmConfigured()) throw new Error("请配置 worker 使用的 LLM_URL 和模型凭据");
try {
  let updated = 0;
  while (true) {
    const batch = await pendingWiki(20);
    if (!batch.length) break;
    for (const item of batch) {
      const scenario = await generateWikiScenario(item.source);
      if (await saveWiki(item.slug, item.revision, scenario)) updated++;
    }
    console.log(`已生成 ${updated} 张 Wiki 卡`);
  }
} finally {
  await flushPhoenixTraces();
  await closeDb();
}
