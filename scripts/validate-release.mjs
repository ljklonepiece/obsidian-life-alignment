import { access, readFile } from "node:fs/promises";

const manifest = JSON.parse(await readFile("manifest.json", "utf8"));
const pkg = JSON.parse(await readFile("package.json", "utf8"));
const versions = JSON.parse(await readFile("versions.json", "utf8"));

if (manifest.version !== pkg.version) {
  throw new Error(`manifest version ${manifest.version} does not match package version ${pkg.version}`);
}
if (versions[manifest.version] !== manifest.minAppVersion) {
  throw new Error(`versions.json is missing ${manifest.version} -> ${manifest.minAppVersion}`);
}
if (!/^[a-z0-9-]+$/.test(manifest.id) || manifest.id.includes("obsidian")) {
  throw new Error(`invalid community plugin id: ${manifest.id}`);
}

await Promise.all(["main.js", "manifest.json", "styles.css"].map((file) => access(file)));
process.stdout.write(`Release ${manifest.version} is valid.\n`);
