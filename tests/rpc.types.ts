import type { InferRequestType, InferResponseType } from "hono/client";
import { api } from "../apps/web/src/lib/api.ts";

type InspectInput = InferRequestType<typeof api.api.repositories.inspect.$post>["json"];
type InspectResponse = InferResponseType<typeof api.api.repositories.inspect.$post, 200>;

// Compiled by typecheck, never called. These fail if the RPC contract becomes untyped.
export function checkContract(response: InspectResponse) {
  const valid: InspectInput = { owner: "honojs", name: "hono" };
  // @ts-expect-error name is required by the server's Zod schema
  const missing: InspectInput = { owner: "honojs" };
  // @ts-expect-error owner must be a string
  const wrongType: InspectInput = { owner: 42, name: "hono" };
  // @ts-expect-error the server returns repository.url, not downloadUrl
  const unknownField = response.repository.downloadUrl;
  return { valid, missing, wrongType, unknownField };
}
