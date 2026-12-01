import { readFileSync, writeFileSync } from "node:fs";
import { $ } from "bun";

const repo = "nimarb/daily-browser-obsidian";

async function createRelease() {
  const pkgText = readFileSync("package.json", "utf8");
  const pkg = JSON.parse(pkgText);
  const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
  const version: string = manifest.version;
  if (
    typeof version !== "string" ||
    !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) ||
    version !== pkg.version
  )
    throw new Error(
      "manifest.json and package.json must have the same major.minor.patch version.",
    );

  const [major, minor, patch] = version.split(".").map(BigInt) as [
    bigint,
    bigint,
    bigint,
  ];
  const bumps = {
    patch: `${major}.${minor}.${patch + 1n}`,
    minor: `${major}.${minor + 1n}.0`,
    major: `${major + 1n}.0.0`,
  };
  console.log(
    `Current version ${version}. Bump before release?\n  patch  ${bumps.patch}\n  minor  ${bumps.minor}\n  major  ${bumps.major}\n  keep   Release ${version} from main`,
  );
  const answer = prompt("Choose patch, minor, major, keep, or cancel [cancel]")
    ?.trim()
    .toLowerCase();
  if (!answer || answer === "cancel") return;

  if (answer === "patch" || answer === "minor" || answer === "major") {
    const next = bumps[answer];
    writeFileSync(
      "package.json",
      JSON.stringify({ ...pkg, version: next }, null, 2) + "\n",
    );
    try {
      writeFileSync(
        "manifest.json",
        JSON.stringify({ ...manifest, version: next }, null, 2) + "\n",
      );
    } catch (error) {
      writeFileSync("package.json", pkgText);
      throw error;
    }
    console.log(
      `Updated both version files to ${next}. Merge them into main, then run bun run create-release and choose keep.`,
    );
    return;
  }
  if (answer !== "keep")
    throw new Error(
      "Unknown choice. Run again and select one of the listed options.",
    );

  const tag = `refs/tags/${version}`;
  const refs =
    await $`git ls-remote --refs https://github.com/${repo}.git ${tag}`.text();
  if (refs.trim())
    throw new Error(
      `Tag ${version} already exists. Run again and choose a version bump.`,
    );

  const manifestEndpoint = `repos/${repo}/contents/manifest.json?ref=main`;
  const remote: { version: string } =
    await $`gh api -H 'Accept: application/vnd.github.raw+json' ${manifestEndpoint}`.json();
  if (remote.version !== version)
    throw new Error(
      `main has ${remote.version}. Merge the ${version} version files before releasing.`,
    );
  await $`gh workflow run release.yml --repo ${repo} --ref main -f expected_version=${version}`;
}

try {
  await createRelease();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
