export interface VaultDirectoryListing {
  files: string[];
  folders: string[];
}

/**
 * The subset of Obsidian's DataAdapter used by Life Alignment.
 * Keeping this interface narrow makes the persistence layer mobile-safe and
 * straightforward to exercise without an Obsidian runtime.
 */
export interface VaultAdapterLike {
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<string>;
  write(path: string, data: string): Promise<void>;
  append(path: string, data: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  list(path: string): Promise<VaultDirectoryListing>;
}

export function normalizeVaultPath(path: string): string {
  const normalized = path
    .replace(/\\/gu, "/")
    .split("/")
    .filter((part) => part.length > 0 && part !== ".")
    .join("/");

  if (normalized.split("/").some((part) => part === "..")) {
    throw new Error(`Vault paths cannot traverse parent folders: ${path}`);
  }

  return normalized;
}

export function parentVaultPath(path: string): string {
  const normalized = normalizeVaultPath(path);
  const separatorIndex = normalized.lastIndexOf("/");
  return separatorIndex === -1 ? "" : normalized.slice(0, separatorIndex);
}

export async function ensureVaultFolder(
  adapter: VaultAdapterLike,
  folderPath: string
): Promise<void> {
  const normalized = normalizeVaultPath(folderPath);
  if (normalized.length === 0) {
    return;
  }

  let current = "";
  for (const segment of normalized.split("/")) {
    current = current.length === 0 ? segment : `${current}/${segment}`;
    if (await adapter.exists(current)) {
      continue;
    }

    try {
      await adapter.mkdir(current);
    } catch (error: unknown) {
      // A synced device or another queued writer may have created it between
      // exists() and mkdir(). Only suppress that specific race.
      if (!(await adapter.exists(current))) {
        throw error;
      }
    }
  }
}

export async function writeVaultFile(
  adapter: VaultAdapterLike,
  path: string,
  data: string
): Promise<"created" | "updated"> {
  const normalized = normalizeVaultPath(path);
  await ensureVaultFolder(adapter, parentVaultPath(normalized));

  if (await adapter.exists(normalized)) {
    await adapter.write(normalized, data);
    return "updated";
  }

  await adapter.write(normalized, data);
  return "created";
}
