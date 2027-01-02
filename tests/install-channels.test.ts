import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildInstallCommand,
  buildInstallPackScript,
  extractReadmeCandidates,
  isSafePackageId,
  metadataMatchesSoftware,
  verifySoftwareInstallChannels,
} from "../packages/server-core/src/install-channels.ts";
import { parseCatalogSearchParams, serializeCatalogFilters } from "../packages/shared/src/software.ts";
import { workerIngestInput } from "../packages/shared/src/worker.ts";

describe("SoftRack install channel pre-verification", () => {
  it("matches canonical GitHub repo or official host and rejects unrelated repos", () => {
    assert.equal(
      metadataMatchesSoftware(
        "https://github.com/localsend/localsend",
        "https://localsend.org",
        ["https://github.com/localsend/localsend/releases/download/v1.15.0/LocalSend.exe"],
      ),
      true,
    );
    assert.equal(
      metadataMatchesSoftware(
        "https://github.com/localsend/localsend",
        "https://localsend.org",
        ["https://localsend.org/download"],
      ),
      true,
    );
    assert.equal(
      metadataMatchesSoftware(
        "https://github.com/localsend/localsend",
        "https://github.com/localsend/localsend",
        ["https://github.com/fake-org/localsend"],
      ),
      false,
    );
  });

  it("rejects shell injection in package IDs and skips unsafe entries in pack scripts", () => {
    assert.equal(isSafePackageId("LocalSend.LocalSend"), true);
    assert.equal(isSafePackageId("foo; rm -rf /"), false);
    assert.equal(isSafePackageId("foo$(whoami)"), false);
    assert.throws(() => buildInstallCommand("winget", "foo && calc"));

    const generated = buildInstallPackScript("winget", [
      {
        slug: "localsend",
        name: "LocalSend",
        manager: "winget",
        packageId: "LocalSend.LocalSend",
        bucketOrTap: "",
        command: "winget install -e --id LocalSend.LocalSend",
        evidenceUrl: "https://winget.run/pkg/LocalSend/LocalSend",
        verifiedAt: "2027-01-02T00:00:00Z",
      },
      {
        slug: "bad",
        name: "Bad",
        manager: "winget",
        packageId: "bad;evil",
        bucketOrTap: "",
        command: "",
        evidenceUrl: "",
        verifiedAt: null,
      },
    ]);
    assert.ok(generated.oneLiner.includes("LocalSend.LocalSend"));
    assert.ok(!generated.oneLiner.includes("evil"));
    assert.ok(generated.script.includes("'LocalSend.LocalSend'"));
  });

  it("extracts winget, scoop, and docker candidates from README", () => {
    const readme = `
      Install on Windows:
      \`winget install --id LocalSend.LocalSend\`
      \`scoop install extras/localsend\`
      Docker: \`docker pull ghcr.io/localsend/localsend:latest\`
    `;
    const cands = extractReadmeCandidates(readme);
    assert.deepEqual(cands.wingetIds, ["LocalSend.LocalSend"]);
    assert.deepEqual(cands.scoopApps, [{ bucket: "extras", name: "localsend" }]);
    assert.deepEqual(cands.dockerImages, ["ghcr.io/localsend/localsend"]);
  });

  it("parses and serializes catalog manager filter", () => {
    const parsed = parseCatalogSearchParams("manager=winget");
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.value.manager, "winget");
      assert.equal(serializeCatalogFilters(parsed.value).get("manager"), "winget");
    }
    const bad = parseCatalogSearchParams("manager=apt");
    assert.equal(bad.ok, false);
  });

  it("validates worker install-channels ingest payloads and Homebrew index lookup", async () => {
    const parsed = workerIngestInput.safeParse({
      action: "install-channels",
      slug: "localsend",
      channels: [
        {
          manager: "winget",
          packageId: "LocalSend.LocalSend",
          bucketOrTap: "",
          evidenceUrl: "https://winget.run/pkg/LocalSend/LocalSend",
        },
      ],
    });
    assert.equal(parsed.success, true);

    const channels = await verifySoftwareInstallChannels(
      {
        repositoryUrl: "https://github.com/localsend/localsend",
        officialUrl: "https://localsend.org",
        readme: "",
      },
      {
        brewIndexes: {
          cask: new Map([
            [
              "localsend/localsend",
              { id: "localsend", evidenceUrl: "https://formulae.brew.sh/cask/localsend" },
            ],
          ]),
          formula: new Map(),
        },
        skipRemoteProbes: true,
      },
    );
    assert.equal(channels.length, 1);
    assert.equal(channels[0]?.manager, "brew_cask");
    assert.equal(channels[0]?.packageId, "localsend");
  });
});
