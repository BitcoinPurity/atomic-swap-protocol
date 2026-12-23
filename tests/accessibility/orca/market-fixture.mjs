import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { canonicalJson } from "../../../web/dist/canonical.js";
import { fundingReviewFixture } from "../../helpers/funding-review.mjs";

if (process.argv.length !== 3) {
  throw new Error("Usage: node tests/accessibility/orca/market-fixture.mjs OUTPUT");
}

const fixture = fundingReviewFixture("SELL", "maker", 1, Math.floor(Date.now() / 1000));
const profiles = Object.fromEntries(
  Object.values(fixture.legs).map(({ profile }) => [profile.chain, profile]),
);
const tag = createHash("sha256").update("Purity/ChainProfile/v1").digest();
const profileIds = Object.fromEntries(
  Object.entries(profiles).map(([asset, profile]) => [
    asset,
    createHash("sha256").update(tag).update(tag).update(canonicalJson(profile)).digest("hex"),
  ]),
);
writeFileSync(process.argv[2], JSON.stringify({
  profiles,
  profile_ids: profileIds,
  limits: fixture.context.asset_limits,
}) + "\n", { flag: "wx" });
