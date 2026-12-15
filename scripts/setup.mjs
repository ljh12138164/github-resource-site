import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";

try {
  const password = randomBytes(24).toString("hex");
  const token = randomBytes(32).toString("hex");
  await writeFile(".env", [
    `POSTGRES_PASSWORD=${password}`,
    `DATABASE_URL=postgres://resource:${password}@127.0.0.1:55432/resource_site`,
    `ADMIN_TOKEN=${token}`,
    `WORKER_TOKEN=${randomBytes(32).toString("hex")}`,
    "",
  ].join("\n"), { flag: "wx", mode: 0o600 });
  console.log("Created ignored .env with local database settings and admin and worker tokens.");
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  console.log("Existing .env preserved.");
}
